import { createHash, randomUUID } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, readlink, realpath, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import type { ChangedFile, UndoChangesResult } from './changes.ts'
import type { DiffLine } from './doc.ts'
import { describeChange, diffTexts } from './docDiff.ts'
import { isInside } from './folders.ts'
import { MAX_FILE_BYTES, type FileMode } from './gitSnapshot.ts'
import { ID_PATTERN, isNotFound, writeJson, writeText } from './storage.ts'

/**
 * 一个会话里每一轮的改动怎么存、怎么读、怎么撤销。放在会话的文件夹里：<会话>/changes/，里面有
 * <改动的 id>.json（改了哪些文件）和 contents/（改之前和改之后的内容，用内容的哈希作名字，一样的只存一份）。
 *
 * 内容自己存一份，不靠用户的 git：以后提交、换分支、git 清理了旧的内容，以前的每一轮照样能看。
 */

/** 文件在某一刻的样子。没有 hash 就是没有留下内容 */
export type FileState = { mode: FileMode; hash?: string }

/** 改了的一个文件。before 没有就是新建的，after 没有就是删掉的 */
export type StoredFile = {
    /** 从 root 算起，用 / 分隔 */
    path: string
    /** 改名之前的路径，before 是那时的样子 */
    from?: string
    before?: FileState
    after?: FileState
}

/** 一轮里一个仓库的改动 */
export type StoredChanges = {
    /** 仓库的文件夹，真实路径 */
    root: string
    /** 撤销时，变空了的文件夹会跟着删掉，但是这些要留着：项目的文件夹 */
    keep: string[]
    /** 和聊天记录里的 files 一一对应 */
    files: StoredFile[]
}

/** 比这个长的不逐行显示，界面会卡住。一行特别长的通常是压缩过的代码，也没法看 */
const MAX_SHOWN_CHARS = 1_000_000
const MAX_LINE_CHARS = 10_000

const zip = promisify(gzip)
const unzip = promisify(gunzip)

const contentsFolder = (folder: string): string => path.join(folder, 'contents')

/**
 * 存下一份内容，返回它的哈希。
 * @param folder 会话放改动的文件夹，见 SessionStore.changesFolder
 */
export async function keepContent(folder: string, data: Uint8Array): Promise<string> {
    const hash = createHash('sha256').update(data).digest('hex')
    const file = path.join(contentsFolder(folder), hash)
    // 内容一样，名字就一样，已经有了不用再写
    if (await lstat(file).then(() => true, () => false)) return hash
    await writeText(file, await zip(data))
    return hash
}

async function readContent(folder: string, hash: string): Promise<Buffer> {
    return unzip(await readFile(path.join(contentsFolder(folder), hash)))
}

/** 准备好放改动的文件夹。会话的文件夹不在时抛出错误：会话刚被删掉，不能又建出来 */
export async function openChangesFolder(folder: string): Promise<void> {
    for (const item of [folder, contentsFolder(folder)]) {
        await mkdir(item, { mode: 0o700 }).catch((error: unknown) => {
            if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
        })
    }
}

export async function saveChanges(folder: string, id: string, changes: StoredChanges): Promise<void> {
    await writeJson(path.join(folder, `${id}.json`), changes)
}

/** 读出一轮的改动，读不出来或者内容不对时抛出错误 */
export async function readChanges(folder: string, id: string): Promise<StoredChanges> {
    // id 来自网页，会用作文件名
    if (!ID_PATTERN.test(id)) throw new Error('Invalid changes')
    const data: unknown = JSON.parse(await readFile(path.join(folder, `${id}.json`), 'utf8'))
    if (!isStoredChanges(data)) throw new Error(`The changes ${id} have unexpected content`)
    return data
}

/** 从硬盘上读一个文件，没有的话是 undefined。符号链接读的是它指向哪里，不是指向的内容 */
export async function readState(file: string): Promise<{ link: boolean; data: Buffer; size: number; permissions: number } | undefined> {
    try {
        const info = await lstat(file)
        if (info.isDirectory()) return undefined
        const link = info.isSymbolicLink()
        return { link, data: link ? Buffer.from(await readlink(file)) : await readFile(file), size: info.size, permissions: info.mode & 0o777 }
    } catch (error) {
        // ENOTDIR：上一层的文件夹变成了一个文件
        if (isNotFound(error) || (error instanceof Error && 'code' in error && error.code === 'ENOTDIR')) return undefined
        throw error
    }
}

/** 一个文件加减了几行，看不了内容的话是为什么。没有 before 或 after 的是空的 */
export function describeFile(before: Uint8Array | undefined, after: Uint8Array | undefined): Pick<ChangedFile, 'lines' | 'look'> {
    if ([before, after].some((data) => data && isBinary(data))) return { look: 'binary' }
    const [old, now] = toTexts(before, after)
    if (isTooLong(old) || isTooLong(now)) return { look: 'large' }
    const { lines } = describeChange(old, now)
    return { lines }
}

/** 一个文件具体改了什么，没改的行也在里面。内容读不出来，或者看不了时抛出错误 */
export async function diffFile(folder: string, { before, after }: StoredFile): Promise<DiffLine[]> {
    const [old, now] = await Promise.all([before, after].map((state) => (state?.hash === undefined ? undefined : readContent(folder, state.hash))))
    if ((before && !old) || (after && !now)) throw new Error('The contents of this file were not kept')
    return diffTexts(...toTexts(old, now))
}

/** 和 git 的判断一样：开头有 0 的不是文字 */
const isBinary = (data: Uint8Array): boolean => data.subarray(0, 8000).includes(0)

const isTooLong = (text: string): boolean => text.length > MAX_SHOWN_CHARS || text.split('\n').some((line) => line.length > MAX_LINE_CHARS)

/** 变成可以逐行比较的文字。不是 UTF-8 的字会显示成问号，但是英文的代码仍然看得懂 */
function toTexts(before: Uint8Array | undefined, after: Uint8Array | undefined): [string, string] {
    const old = Buffer.from(before ?? []).toString('utf8')
    const now = Buffer.from(after ?? []).toString('utf8')
    // Windows 上 agent 常常把 \r\n 写成 \n，不管的话每一行都算改了。只改了换行的就照原样比，不能说什么都没变
    const [unixOld, unixNow] = [old, now].map((text) => text.replaceAll('\r\n', '\n')) as [string, string]
    const pair: [string, string] = unixOld === unixNow ? [old, now] : [unixOld, unixNow]
    // 文件最后的换行不算一行，和 git 的数法一样。只有一边有的话要留着，那也是改动
    return pair.every((text) => text === '' || text.endsWith('\n')) ? [pair[0].slice(0, -1), pair[1].slice(0, -1)] : pair
}

/** 要把一个文件从 from 变成 to。undefined 是没有这个文件 */
type Step = { path: string; from?: FileState; to?: FileState }

/**
 * 把一轮的改动撤销，或者再改回来。只动改动里列出的文件，不碰 git 的提交、分支和暂存区。
 * 有一个文件做不了，就一个都不动；做到一半出错的话，已经动过的再变回去。
 * @param redo 是再改回来
 */
export async function applyChanges(folder: string, { root, keep, files }: StoredChanges, redo: boolean): Promise<UndoChangesResult> {
    const steps = files.flatMap(({ path: file, from, before, after }): Step[] => {
        // 改名就是删掉一个、新建一个
        const pairs: { path: string; before?: FileState; after?: FileState }[] = from === undefined ? [{ path: file, before, after }] : [{ path: from, before }, { path: file, after }]
        return pairs.map((pair) => (redo ? { path: pair.path, from: pair.before, to: pair.after } : { path: pair.path, from: pair.after, to: pair.before }))
    })
    try {
        if ((await realpath(root)) !== root) return { ok: false, problem: 'failed' }
        const todo: (Step & { data?: Buffer; permissions?: number })[] = []
        for (const step of steps) {
            const { from, to } = step
            if ((from && from.hash === undefined) || (to && to.hash === undefined)) return { ok: false, problem: 'notKept', path: step.path }
            const full = await resolveInside(root, step.path)
            if (full === undefined) return { ok: false, problem: 'changed', path: step.path }
            const now = await currentState(full)
            // 用户已经自己把它变回去了的，不用再动
            if (isSame(now, to) && (process.platform === 'win32' || isExec(now) === (to?.mode === 'exec'))) continue
            // 要写文件的地方现在是一个文件夹：里面的文件也要在这次删掉的话，没有问题。删完还有别的，写的时候会失败，再变回去
            const makesRoom = now === 'folder' && !from && steps.some((other) => !other.to && other.path.startsWith(`${step.path}/`))
            if (!isSame(now, from) && !makesRoom) return { ok: false, problem: 'changed', path: step.path }
            // 先把内容都读出来，读不出来的话一个文件都还没有动
            todo.push({ ...step, data: to?.hash === undefined ? undefined : await readContent(folder, to.hash), permissions: typeof now === 'object' ? now.permissions : undefined })
        }
        // 先删再写：删掉一个文件夹里的全部文件以后，才能在那里写一个同名的文件
        todo.sort((a, b) => Number(a.to !== undefined) - Number(b.to !== undefined))
        const done: typeof todo = []
        try {
            for (const step of todo) {
                done.push(step)
                await writeState(root, keep, step.path, step.to, step.data, step.permissions)
            }
        } catch (error) {
            console.error('[changes] applying the changes failed, putting the files back:', error)
            await putBack(folder, root, keep, done)
            return { ok: false, problem: 'failed' }
        }
        return { ok: true }
    } catch (error) {
        console.error('[changes] applying the changes failed:', error)
        return { ok: false, problem: 'failed' }
    }
}

/** 做到一半出错了，把动过的变回去。倒着来，和做的时候顺序相反 */
async function putBack(folder: string, root: string, keep: string[], done: (Step & { permissions?: number })[]): Promise<void> {
    for (const { path: file, from, permissions } of [...done].reverse()) {
        try {
            await writeState(root, keep, file, from, from?.hash === undefined ? undefined : await readContent(folder, from.hash), permissions)
        } catch (error) {
            console.error(`[changes] ${file} could not be put back:`, error)
        }
    }
}

/** 文件的完整路径。它的文件夹现在指到仓库外面去了的话是 undefined，不能顺着写到别处 */
async function resolveInside(root: string, file: string): Promise<string | undefined> {
    const full = path.join(root, file)
    if (!isInside(full, root)) return undefined
    // 上一层的文件夹可能还没有，往上找到第一个有的
    for (let parent = path.dirname(full); ; parent = path.dirname(parent)) {
        const real = await realpath(parent).catch(() => undefined)
        if (real !== undefined) return real === root || isInside(real, root) ? full : undefined
        if (parent === root) return undefined
    }
}

type CurrentState = { link: boolean; hash: string; permissions: number }

async function currentState(file: string): Promise<CurrentState | 'folder' | undefined> {
    const info = await lstat(file).catch(() => undefined)
    if (info?.isDirectory()) return 'folder'
    // 留下来的都没有这么大，不用读就知道变过了
    if (info && info.size > MAX_FILE_BYTES) return { link: false, hash: '', permissions: 0 }
    const state = await readState(file)
    return state && { link: state.link, hash: createHash('sha256').update(state.data).digest('hex'), permissions: state.permissions }
}

/** 不看能不能运行：只改了这个的话，照样能撤销 */
function isSame(now: CurrentState | 'folder' | undefined, expected: FileState | undefined): boolean {
    if (!expected || now === undefined || now === 'folder') return now === undefined && !expected
    // Windows 上的 git 默认把符号链接存成普通的文件
    return now.hash === expected.hash && (process.platform === 'win32' || now.link === (expected.mode === 'link'))
}

const isExec = (now: CurrentState | 'folder' | undefined): boolean => typeof now === 'object' && !now.link && (now.permissions & 0o100) !== 0

/** 把一个文件变成 to 的样子，没有 to 就是删掉。permissions 是它现在的权限，没有就是现在没有这个文件 */
async function writeState(root: string, keep: string[], file: string, to: FileState | undefined, data: Buffer | undefined, permissions: number | undefined): Promise<void> {
    const full = path.join(root, file)
    if (!to) {
        await rm(full, { force: true })
        await removeEmptyFolders(path.dirname(full), [root, ...keep])
        return
    }
    if (data === undefined) throw new Error(`There is no content for ${file}`)
    await mkdir(path.dirname(full), { recursive: true })
    // 先写到旁边再改名，原因见 writeText
    const temporary = path.join(path.dirname(full), `.${randomUUID()}.tmp`)
    try {
        if (to.mode === 'link' && process.platform !== 'win32') await symlink(data.toString(), temporary)
        else {
            const exec = to.mode === 'exec'
            await writeFile(temporary, data, { mode: exec ? 0o777 : 0o666 })
            // 原来就有的文件，除了能不能运行，别的权限不变
            if (permissions !== undefined) await chmod(temporary, exec ? permissions | ((permissions & 0o444) >> 2) : permissions & ~0o111)
        }
        await rename(temporary, full)
    } catch (error) {
        await rm(temporary, { force: true }).catch(() => {})
        throw error
    }
}

/** 文件删掉以后，空了的文件夹也删掉，和 git 换分支时一样。keep 里的留着 */
async function removeEmptyFolders(folder: string, keep: string[]): Promise<void> {
    for (let current = folder; !keep.includes(current) && keep.some((item) => isInside(current, item)); current = path.dirname(current)) {
        // 里面还有东西时会失败，正好不用再往上了
        if (!(await rmdir(current).then(() => true, () => false))) return
    }
}

function isStoredChanges(data: unknown): data is StoredChanges {
    if (typeof data !== 'object' || data === null) return false
    const { root, keep, files } = data as Record<string, unknown>
    const isFolder = (value: unknown): boolean => typeof value === 'string' && path.isAbsolute(value)
    return isFolder(root) && Array.isArray(keep) && keep.every(isFolder) && Array.isArray(files) && files.every(isStoredFile)
}

function isStoredFile(data: unknown): data is StoredFile {
    if (typeof data !== 'object' || data === null) return false
    const { path: file, from, before, after } = data as Record<string, unknown>
    return typeof file === 'string' && (from === undefined || typeof from === 'string') && [before, after].every((state) => state === undefined || isFileState(state))
}

function isFileState(data: unknown): data is FileState {
    if (typeof data !== 'object' || data === null) return false
    const { mode, hash } = data as Record<string, unknown>
    // 哈希会用作文件名
    return (mode === 'file' || mode === 'exec' || mode === 'link') && (hash === undefined || (typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)))
}
