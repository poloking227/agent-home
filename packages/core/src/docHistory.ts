import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { DocVersion } from './doc.ts'
import { describeChange } from './docDiff.ts'
import { CONTROL_CHARACTERS, isSameContent, nameOf, toText } from './docFile.ts'
import { ID_PATTERN, isNotFound, writeJson, writeText } from './storage.ts'

/**
 * 文档的历史怎么存、怎么读。每篇一个文件夹：<项目的文件夹>/doc-history/<历史的 id>/，里面有
 * history.json（有哪些版本，整个重写）和 1.md、2.md……（每一版的内容，和当时的文件一个字节都不差）。
 * 只给 DocStore 用：什么时候记、什么时候读由它决定，也由它排队。
 */

/** 一份历史 */
export type StoredHistory = {
    id: string
    /** 旧的在前，至少有一个 */
    versions: DocVersion[]
    /**
     * 没有就是文档还在。数字是在 App 里删掉的时间，毫秒。
     * null 是已经不算这一篇了，但不知道是什么时候删的：它在 App 外面删掉以后，标题又给了别的文档
     */
    deletedAt?: number | null
    /**
     * 是团队的一篇的话，它在哪个主文件夹里，真实路径。没有就是自己的。
     * 要记下来：项目换了主文件夹以后，旧仓库的文档不能放回到新的里
     */
    sharedIn?: string
}

/** 要记的一个版本，其余几项由 addVersion 算出来 */
export type NewVersion = Pick<DocVersion, 'savedAt' | 'by' | 'bot' | 'note' | 'title' | 'restored'> & { data: Uint8Array }

const FOLDER = 'doc-history'
const FILE = 'history.json'

const folderOf = (projectFolder: string, id: string): string => path.join(projectFolder, FOLDER, id)

/** 历史现在的标题，也就是最后一版的 */
export const titleOf = ({ versions }: StoredHistory): string => versions.at(-1)?.title ?? ''

/** 项目里全部的历史，没有排序。某一份读不出来就跳过并记日志，不能让别的文档也用不了；整个文件夹读不出来时抛出错误，不能当成没有 */
export async function listHistories(projectFolder: string): Promise<StoredHistory[]> {
    const names = await readdir(path.join(projectFolder, FOLDER)).catch((error: unknown) => {
        // 不存在是正常的：这个项目还没有记过
        if (isNotFound(error)) return []
        throw error
    })
    const found = await Promise.all(
        names.map((id) =>
            getHistory(projectFolder, id).catch((error: unknown) => {
                console.warn(`[doc-history] could not read ${id}, skipped:`, error)
                return undefined
            }),
        ),
    )
    return found.filter((history) => history !== undefined)
}

/** 一份历史。不存在时返回 undefined，读不出来或者内容不对时抛出错误 */
export async function getHistory(projectFolder: string, id: string): Promise<StoredHistory | undefined> {
    // id 可能是网页传来的，也可能是文件夹里别的东西的名字
    if (!ID_PATTERN.test(id)) return undefined
    const text = await readFile(path.join(folderOf(projectFolder, id), FILE), 'utf8').catch(ignoreNotFound)
    if (text === undefined) return undefined
    const data: unknown = JSON.parse(text)
    if (!isStoredHistory(data)) throw new Error(`${FILE} has unexpected content.`)
    return { id, versions: data.versions, deletedAt: data.deletedAt, sharedIn: data.sharedIn }
}

/** 某一版的内容。没有这一版，或者它的文件没有了，返回 undefined */
export async function readVersion(projectFolder: string, { id, versions }: StoredHistory, number: number): Promise<Uint8Array | undefined> {
    if (!versions.some((version) => version.number === number)) return undefined
    return readFile(path.join(folderOf(projectFolder, id), `${number}.md`)).catch(ignoreNotFound)
}

/**
 * 记一个版本，返回记好以后的历史。标题和内容都和最新的一版一样时不多记一版。写不进去时抛出错误，原来的历史不变。
 * @param history 还没有历史的文档不给，这时新建一份。是标成删掉的，或者是另一个主文件夹的，记好以后就接到了这一篇上，见 findHistory
 * @param sharedIn 这一篇在哪一边，见 StoredHistory.sharedIn
 * @param merge 最新的一版是第 merge 版的话，不新加一版，把它换掉：bot 一轮对话里改几次只算一版，中间的样子不留
 */
export async function addVersion(
    projectFolder: string,
    history: StoredHistory | undefined,
    sharedIn: string | undefined,
    { data, savedAt, by, bot, note, title, restored }: NewVersion,
    merge?: number,
): Promise<StoredHistory> {
    const { id, versions } = history ?? { id: randomUUID(), versions: [] }
    const readContent = async (version: DocVersion | undefined): Promise<Uint8Array | undefined> =>
        history &&
        version &&
        readVersion(projectFolder, history, version.number).catch((error: unknown) => {
            // 上一版读不出来，不能连新的也不让存。当成不一样的，多记一个版本没有坏处
            console.warn(`[doc-history] could not read version ${version.number} of ${id}:`, error)
            return undefined
        })
    const last = versions.at(-1)
    const latest = await readContent(last)
    if (history && last?.title === title && latest && isSameContent(latest, data)) {
        if (history.deletedAt === undefined && history.sharedIn === sharedIn) return history
        const connected: StoredHistory = { id, versions, sharedIn }
        await writeHistory(projectFolder, connected)
        return connected
    }

    const merged = last !== undefined && last.number === merge ? last : undefined
    const earlier = merged ? versions.slice(0, -1) : versions
    const base = earlier.at(-1)
    const previous = merged ? await readContent(base) : latest
    // 第一版和空白比。有一版不是文字，或者上一版读不出来的，比不了
    const before = base ? previous && toText(previous) : ''
    const after = toText(data)
    const notes = [...(merged?.note?.split('; ') ?? []), note].filter((item) => item)
    const version: DocVersion = {
        number: earlier.length + 1,
        savedAt,
        by,
        ...(bot !== undefined && { bot }),
        ...(notes.length > 0 && { note: [...new Set(notes)].join('; ') }),
        title,
        ...(before !== undefined && after !== undefined && describeChange(before, after)),
        ...(restored !== undefined && { restored }),
    }
    const updated: StoredHistory = { id, versions: [...earlier, version], sharedIn }
    const folder = folderOf(projectFolder, id)
    try {
        await mkdir(folder, { recursive: true, mode: 0o700 })
        // 先写内容再写 history.json：中途退出的话，最多留下一个没人用的文件，下次记的时候盖掉。反过来会有一个打不开的版本
        await writeText(path.join(folder, `${version.number}.md`), data)
        await writeHistory(projectFolder, updated)
    } catch (error) {
        // 新建的那份用不上了，下次会用新的 id。不清理的话，每重试一次就多一个文件夹
        if (!history) await rm(folder, { recursive: true, force: true }).catch(() => {})
        throw error
    }
    return updated
}

/** 整个重写 history.json */
export async function writeHistory(projectFolder: string, { id, versions, deletedAt, sharedIn }: StoredHistory): Promise<void> {
    await writeJson(path.join(folderOf(projectFolder, id), FILE), { sharedIn, deletedAt, versions })
}

/**
 * 彻底删掉一份历史。每一版的内容先删，history.json 最后删：中途失败的话它还在列表里，可以再删一次；
 * 反过来的话，剩下的内容就再也找不到，也删不掉了
 */
export async function removeHistory(projectFolder: string, id: string): Promise<void> {
    const folder = folderOf(projectFolder, id)
    for (const name of await readdir(folder)) {
        if (name !== FILE) await rm(path.join(folder, name), { recursive: true, force: true })
    }
    await rm(folder, { recursive: true, force: true })
}

function ignoreNotFound(error: unknown): undefined {
    if (!isNotFound(error)) throw error
}

/** history.json 可能被手动改过，或者来自更新的版本，读出来先检查 */
function isStoredHistory(data: unknown): data is Omit<StoredHistory, 'id'> {
    if (typeof data !== 'object' || data === null) return false
    const { versions, deletedAt, sharedIn } = data as Record<string, unknown>
    return (
        Array.isArray(versions) &&
        versions.length > 0 &&
        versions.every(isVersion) &&
        (deletedAt === undefined || deletedAt === null || isTime(deletedAt)) &&
        (sharedIn === undefined || typeof sharedIn === 'string')
    )
}

function isVersion(data: unknown, index: number): data is DocVersion {
    if (typeof data !== 'object' || data === null) return false
    const { number, savedAt, by, bot, note, title, lines, summary, restored } = data as Record<string, unknown>
    return (
        number === index + 1 &&
        isTime(savedAt) &&
        (by === 'bot' ? typeof bot === 'string' : by === 'user' || by === 'outside') &&
        (note === undefined || typeof note === 'string') &&
        isTitle(title) &&
        (lines === undefined || isLineCount(lines)) &&
        (summary === undefined || typeof summary === 'string') &&
        // 只能是更早的版本，界面要用它找到那一版
        (restored === undefined || (isCount(restored) && restored >= 1 && restored <= index))
    )
}

/** 找回删掉的文档时，标题会直接拼成路径，所以要是单独一个文件名，不能跑到 docs 外面去。点开头和带控制字符的不会是文档，见 docFolder.ts 的 readTitles */
function isTitle(value: unknown): boolean {
    if (typeof value !== 'string') return false
    const name = nameOf(value)
    return path.basename(name) === name && !name.startsWith('.') && !CONTROL_CHARACTERS.test(name)
}

/** 毫秒。太大的数字换算不成日期，界面显示时会出错 */
function isTime(value: unknown): boolean {
    return typeof value === 'number' && !Number.isNaN(new Date(value).getTime())
}

/** 加减了几行。聊天记录里也存着它，sessionStore.ts 读的时候也用这个检查 */
export function isLineCount(data: unknown): boolean {
    if (typeof data !== 'object' || data === null) return false
    const { added, removed } = data as Record<string, unknown>
    return isCount(added) && isCount(removed)
}

function isCount(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 0
}
