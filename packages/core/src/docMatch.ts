import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isSameContent, nameOf } from './docFile.ts'
import type { DocSide } from './docFolder.ts'
import { addVersion, listHistories, readVersion, titleOf, writeHistory, type NewVersion, type StoredHistory } from './docHistory.ts'
import { exists } from './teamFolder.ts'

/** 哪一份历史是哪一篇文档的。文件里没有记着历史的 id，要靠标题和在哪一边来认，只给 DocStore 用 */

/** 这一边没有标成删掉、标题完全相同的历史。它的文档可能还在，也可能在 App 外面删掉了，或者切到了别的分支，我们不知道 */
function findNamed(histories: StoredHistory[], side: DocSide, title: string): StoredHistory[] {
    return histories.filter((history) => history.deletedAt === undefined && history.sharedIn === side.sharedIn && titleOf(history) === title)
}

/**
 * 按标题找到一篇文档的历史。正常最多一份。history.json 坏过，期间另外建了一份，后来又修好了的话会有两份，
 * 这时用版本多的，另一份由 keep 标成删掉，在 Deleted docs 里还看得到
 */
export function findByTitle(histories: StoredHistory[], side: DocSide, title: string): StoredHistory | undefined {
    return findNamed(histories, side, title).sort((a, b) => b.versions.length - a.versions.length)[0]
}

/**
 * 一份团队的历史算不算在 side 这个主文件夹里。它原来的文件夹已经不在了的也算，多半是改了名：不算的话，删掉的那些再也看不到，也彻底删不掉。
 * 原来的还在的话不算，它可能是同一个仓库的另一份，也可能是别的仓库，历史要留给它：项目以后可能换回去
 */
export async function belongsTo(side: DocSide, { sharedIn }: StoredHistory): Promise<boolean> {
    if (sharedIn === side.sharedIn) return true
    // 说不准还在不在的，当作还在
    return sharedIn !== undefined && side.sharedIn !== undefined && !(await exists(sharedIn).catch(() => true))
}

/** 一篇文档的历史，data 是文件里现在的内容。团队的文件不只是 App 在动，所以按标题找不到时，再找一份以前的接着用，见 findEarlier */
export async function findHistory(projectFolder: string, histories: StoredHistory[], side: DocSide, title: string, data: Uint8Array): Promise<StoredHistory | undefined> {
    return findByTitle(histories, side, title) ?? (await findEarlier(projectFolder, histories, side, title, data))
}

/**
 * 以前是这一篇的团队的历史：标题相同，内容也和其中一版相同。有两种：在 App 里删掉过，但是别的分支上还有，切换过去文件就又出现了；
 * 或者主文件夹改了名、换了地方，见 belongsTo
 */
async function findEarlier(projectFolder: string, histories: StoredHistory[], side: DocSide, title: string, data: Uint8Array): Promise<StoredHistory | undefined> {
    const { sharedIn } = side
    if (sharedIn === undefined) return undefined
    const lastSaved = ({ versions }: StoredHistory): number => versions.at(-1)?.savedAt ?? 0
    const named = histories.filter((history) => history.sharedIn !== undefined && titleOf(history) === title)
    // 这个文件夹的优先，然后是最近的
    for (const history of named.sort((a, b) => Number(b.sharedIn === sharedIn) - Number(a.sharedIn === sharedIn) || lastSaved(b) - lastSaved(a))) {
        try {
            if (!(await belongsTo(side, history))) continue
            // 先比最近的。删之前改过、没有提交的话，git 找回来的是更早的一版
            for (const { number } of [...history.versions].reverse()) {
                const version = await readVersion(projectFolder, history, number)
                if (version && isSameContent(version, data)) return history
            }
        } catch (error) {
            console.warn('[doc-store] could not compare a doc with an earlier history:', error)
        }
    }
    return undefined
}

/** 一份历史的文档现在还在不在这一边。titles 是这一边有哪些文档；histories 是全部的历史，只有团队的才用得到 */
export async function isThere(projectFolder: string, histories: StoredHistory[], side: DocSide, history: StoredHistory, titles: string[]): Promise<boolean> {
    const title = titleOf(history)
    if (!titles.includes(title)) return false
    if (history.deletedAt === undefined && history.sharedIn === side.sharedIn) return true
    if (history.sharedIn === undefined || side.sharedIn === undefined) return false
    // 团队的，标成了删掉或者是另一个文件夹的，但是可能又是它的了，见 findEarlier
    const data = await readFile(path.join(side.folder, nameOf(title))).catch(() => undefined)
    return data !== undefined && (await findHistory(projectFolder, histories, side, title, data))?.id === history.id
}

/**
 * 把文件现在的样子记进它的历史，返回记好以后的。盖掉、删掉、改名或者挪动之前都要先调用，抛出错误的话就不能动那个文件
 * @param known 已经知道是哪一份的话给它
 */
export async function keep(projectFolder: string, histories: StoredHistory[], side: DocSide, current: NewVersion, known?: StoredHistory): Promise<StoredHistory> {
    const history = known ?? (await findHistory(projectFolder, histories, side, current.title, current.data))
    const kept = await addVersion(projectFolder, history, side.sharedIn, current)
    await releaseTitle(projectFolder, histories, side, current.title, kept.id)
    return kept
}

/**
 * 标题归 own 这一份了，把这一边叫这个名字的别的历史标成已经删掉，不然分不清哪份才是它的。
 * 一般是改名、找回或者挪过来时遇到的：以前有一篇也叫这个名字，在 App 外面删掉了
 */
export async function releaseTitle(projectFolder: string, histories: StoredHistory[], side: DocSide, title: string, own: string): Promise<void> {
    for (const history of findNamed(histories, side, title)) {
        if (history.id !== own) await writeHistory(projectFolder, { ...history, deletedAt: null })
    }
}

/**
 * 把刚写好的文档记进历史，返回记好以后的。记不进去只记日志，返回 undefined：文档已经存好了，不能说没存成，下次读到时会补记
 * @param merge 见 BotAuthor.merge
 */
export async function record(projectFolder: string, side: DocSide, known: StoredHistory | undefined, version: NewVersion, merge?: ReadonlyMap<string, { number: number }>): Promise<StoredHistory | undefined> {
    try {
        // 新建的也可能有历史：同名的在 App 外面删掉过，算同一篇，接着用。在 App 里删掉过的不算，内容一样也不算，所以不用 findHistory
        const history = known ?? findByTitle(await listHistories(projectFolder), side, version.title)
        return await addVersion(projectFolder, history, side.sharedIn, version, history && merge?.get(history.id)?.number)
    } catch (error) {
        console.warn('[doc-store] could not add a saved doc to its history:', error)
        return undefined
    }
}
