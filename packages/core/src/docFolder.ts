import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CONTROL_CHARACTERS, isDocName, nameOf } from './docFile.ts'
import { isNotFound } from './storage.ts'

/** 放文档的文件夹：里面有哪些，怎么找到和换掉其中一个。自己的和团队的都用，能不能动、先做哪一步由 docStore.ts 决定 */

/** 文档分两边放，这是其中一边 */
export type DocSide = {
    folder: string
    /** 团队的才有：主文件夹的真实路径。它们的历史里记着同一个，见 StoredHistory.sharedIn */
    sharedIn?: string
}

/**
 * 新的标题是不是已经被占用了，own 是这篇自己原来的标题。
 * 和文件夹里所有的东西比，不只是文档：没有列出来的（比如符号链接）一样会被盖掉
 */
export async function isTaken(folder: string, title: string, own?: string): Promise<boolean> {
    const ownName = own === undefined ? undefined : nameOf(own)
    return (await readEntries(folder)).some(({ name }) => name !== ownName && toComparable(name) === toComparable(nameOf(title)))
}

/**
 * 比较文件名时用，不分大小写：只有大小写不同的，在 macOS 和 Windows 上是同一个文件。
 * 只转小写不够：macOS 认为 ß 和 ss、µ（Option+M）和希腊字母 μ 也一样，没查出来的话，新建的会盖掉原来的那篇
 */
export function toComparable(name: string): string {
    return name.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC')
}

/** 文件夹里的所有东西。还没有写过文档时文件夹不存在，是正常的 */
function readEntries(folder: string): Promise<Dirent[]> {
    return readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
        if (isNotFound(error)) return []
        throw error
    })
}

/** 有哪些文档。只认直接放在里面的普通文件：子文件夹和符号链接不算 */
export async function readTitles(folder: string): Promise<string[]> {
    const titles: string[] = []
    for (const entry of await readEntries(folder)) {
        if (!entry.isFile() || !isDocName(entry.name)) continue
        if (CONTROL_CHARACTERS.test(entry.name)) console.warn('[doc-store] skipped a file with control characters in its name:', JSON.stringify(entry.name))
        else titles.push(entry.name.slice(0, -'.md'.length))
    }
    return titles
}

/** 按标题找到文件。标题来自网页，直接拼成路径的话，'../..' 会让我们读写或删除别处的文件，所以在文件夹里找名字完全相同的 */
export async function findFile(folder: string, title: string): Promise<string | undefined> {
    const found = (await readTitles(folder)).find((item) => item === title)
    return found === undefined ? undefined : path.join(folder, nameOf(found))
}

/** 文件的修改时间，毫秒 */
export async function readTime(file: string): Promise<number> {
    return Math.floor((await stat(file)).mtimeMs)
}

/** 和上面一样。列出以后刚好被删掉的，返回 undefined */
export function readTimeIfThere(file: string): Promise<number | undefined> {
    return readTime(file).catch((error: unknown) => {
        if (isNotFound(error)) return undefined
        throw error
    })
}

/** 正要动一个文件，发现它又变了，见 retryIfChanged */
export class FileChangedError extends Error {
    override message = 'This doc is being changed by another program.'
}

/** 从头再来几次还在变，就不动它了 */
const MAX_ATTEMPTS = 3

/**
 * 从读到文件现在的样子，到真正盖掉或者删掉它，中间要读写历史，有好几毫秒。别的程序正好在这时候写了它的话，写的还没有存进历史。
 * 所以动文件之前要再看一次，变了就抛出 FileChangedError，在这里从头再来：保存会发现在别处改过，删除和恢复会先把新的内容存进历史。
 */
export async function retryIfChanged<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await work()
        } catch (error) {
            if (!(error instanceof FileChangedError) || attempt === MAX_ATTEMPTS) throw error
        }
    }
}

/** 文件是不是和刚才读到的不一样了，包括已经没有了 */
export async function isChangedSince(file: string, { data }: { data: Uint8Array }): Promise<boolean> {
    const latest = await readFile(file).catch((error: unknown) => {
        if (isNotFound(error)) return undefined
        throw error
    })
    return latest === undefined || Buffer.compare(latest, data) !== 0
}

type ReplaceOptions = {
    /** 都准备好了、动文件之前再看一次，返回 false 就不动，抛出 FileChangedError。越晚看，别的程序能插进来的时间越短 */
    isReady: () => Promise<boolean>
    /** 写在用户的代码仓库里：权限用系统默认的，和别的代码一样 */
    inRepository: boolean
    /** 把文件的修改时间设成它，毫秒。挪动时用，没有就是现在 */
    updatedAt?: number
}

/**
 * 写一篇文档，返回写完以后文件的修改时间。source 是它现在的文件，新建时和 target 一样。和 writeText 一样先写完临时文件再盖上去，不同的是：
 * - 临时文件的名字不带标题：80 个汉字再加上后缀，会超过 Linux 上文件名 255 字节的限制
 * - 标题变了时先给旧文件改名。不能写好新的再删旧的：只改大小写时，在 macOS 上它们是同一个文件，会把刚写好的删掉
 */
export async function replaceFile(source: string, target: string, data: Uint8Array, { isReady, inRepository, updatedAt }: ReplaceOptions): Promise<number> {
    const folder = path.dirname(target)
    const temporary = path.join(folder, `.${randomUUID()}.tmp`)
    let renamed = false
    await mkdir(folder, { recursive: true, ...(!inRepository && { mode: 0o700 }) })
    try {
        await writeFile(temporary, data, inRepository ? {} : { mode: 0o600 })
        if (updatedAt !== undefined) await setTime(temporary, updatedAt)
        // 改名不会改变修改时间，所以先读好。换上去以后再读的话，读不出来就会说没存成，其实已经存好了
        const writtenAt = await readTime(temporary)
        if (!(await isReady())) throw new FileChangedError()
        if (source !== target) {
            await rename(source, target)
            renamed = true
        }
        await rename(temporary, target)
        return writtenAt
    } catch (error) {
        await rm(temporary, { force: true }).catch(() => {})
        // 名字改了、内容没换上，要改回去。否则用户再保存一次，会说标题已经有了
        if (renamed) await rename(target, source).catch(() => {})
        throw error
    }
}

/** 有的磁盘（比如网络上的）不让改时间，这时就用现在的，不能因此就挪不动 */
async function setTime(file: string, updatedAt: number): Promise<void> {
    // 多半毫秒：换算成秒以后有误差，正好的话读出来可能少一毫秒
    const time = (updatedAt + 0.5) / 1000
    await utimes(file, time, time).catch((error: unknown) => console.warn('[doc-store] could not keep the time of a doc:', error))
}
