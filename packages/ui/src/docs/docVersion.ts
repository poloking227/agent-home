import type { DeletedDoc, DiffLine, DocVersion } from '@agent-home/core'
import { formatDate, formatDateTime } from '../memory/memoryEdit.ts'
import { isChanged } from './diffRows.ts'

/** 一个版本的时间。同一分钟里还存过别的版本时带上秒，否则分不清是哪一个，比如连着按了几次 ⌘S。versions 是这一篇的全部版本 */
export function formatVersionTime({ number, savedAt }: DocVersion, versions: DocVersion[]): string {
    const minuteOf = (ms: number): number => Math.floor(ms / 60_000)
    const isCrowded = versions.some((other) => other.number !== number && minuteOf(other.savedAt) === minuteOf(savedAt))
    return formatDateTime(savedAt, isCrowded)
}

/** 历史里的一行，前面写是谁改的 */
export function describeAuthor({ by, bot }: DocVersion): string {
    if (by === 'bot') return bot ?? 'Bot'
    return by === 'user' ? 'You' : 'Outside Agent Home'
}

/** 历史里的一行，在名字后面写这次改了什么，bot 改的是它自己写的说明。没什么可写的是空字符串，比如只加减了空行。versions 是这一篇的全部版本 */
export function describeVersion({ number, title, restored, note, summary }: DocVersion, versions: DocVersion[]): string {
    const source = versions.find((version) => version.number === restored)
    if (source) return `Restored from ${formatVersionTime(source, versions)}`
    if (note) return note
    if (number === 1) return 'First version'
    const previous = versions.find((version) => version.number === number - 1)
    if (previous && previous.title !== title) return `Renamed from “${previous.title}”`
    return summary ?? ''
}

/** 某一版可以和哪些版本比，第一个是默认的。number 是第几版，0 表示和空白比。latestName 是最新的一版叫什么 */
export function compareOptions({ number }: DocVersion, versions: DocVersion[], latestName: string): { number: number; label: string }[] {
    const previous = number - 1
    const latest = versions[0]?.number ?? number
    const others = versions.filter((version) => ![number, previous, latest].includes(version.number))
    return [
        { number: previous, label: previous === 0 ? 'Nothing, this is the first version' : 'Previous version' },
        ...(number === latest ? [] : [{ number: latest, label: latestName }]),
        ...others.map((version) => ({ number: version.number, label: formatVersionTime(version, versions) })),
    ]
}

/** 比出来一行也没有加减时，用来代替 diff 的一句话。有加减的行时没有 */
export function describeSame(lines: DiffLine[], sameTitle: boolean): string | undefined {
    if (lines.some(isChanged)) return undefined
    if (lines.length === 0) return 'This version is empty.'
    return sameTitle ? 'These two versions are the same.' : 'Only the title changed.'
}

type Deleted = Pick<DeletedDoc, 'shared' | 'deletedAt'>

/**
 * 什么时候删的，在 App 外面删的不知道。团队的不知道时，可能只是切到了别的分支，所以不说是删掉了，只说现在的代码里没有。
 * repo 是主文件夹的名字，团队的文档在它里面
 */
export function describeDeleted({ shared, deletedAt }: Deleted, repo: string): string {
    if (deletedAt !== undefined) return `Deleted ${formatDate(deletedAt)}`
    return shared ? `Not in ${repo} now` : 'Deleted outside Agent Home'
}

/** 看一篇删掉的文档时，写在最上面的说明 */
export function explainDeleted(doc: Deleted, repo: string): string {
    const isAway = doc.shared && doc.deletedAt === undefined
    const why = isAway ? ' It may be on another branch, or someone deleted it.' : ''
    return `${describeDeleted(doc, repo)}.${why} Bots can no longer read it.${isAway ? ` Restore puts it back in ${repo}.` : ''}`
}
