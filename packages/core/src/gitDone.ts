import type { GitDoneEvent } from './event.ts'
import type { HistoryEntry } from './savedSession.ts'

/** 用户在 App 里提交、推送、开 PR、合并以后，怎么告诉 agent */

/** 聊天记录里还没告诉 agent 的，恢复会话时用 */
export function findGitDone(entries: HistoryEntry[]): GitDoneEvent[] {
    const told = new Set(entries.flatMap((entry) => (entry.type === 'git_told' ? entry.ids : [])))
    return entries.filter((entry) => entry.type === 'git_done').filter(({ id }) => !told.has(id))
}

/** 跟着用户的下一条消息一起发给 agent。没有要说的时是 undefined */
export function gitDoneNote(done: GitDoneEvent[]): string | undefined {
    if (done.length === 0) return undefined
    const folders = new Map<string, string[]>()
    for (const event of done) folders.set(event.folder, [...(folders.get(event.folder) ?? []), describe(event)])
    const list = [...folders].map(([folder, items]) => `In ${oneLine(folder)}:\n${items.map((item) => `- ${item}`).join('\n')}`).join('\n')
    return `[Sent by the Agent Home app, not typed by the user] Since your last turn, the user did this with Git in the app:\n${list}\n\nThis is already done: do not commit, push or open a pull request for it again. Do not reply to this note. The message from the user follows.`
}

function describe(event: GitDoneEvent): string {
    const branch = oneLine(event.branch)
    switch (event.did) {
        case 'committed':
            return event.newBranch
                ? `created the branch ${branch}, switched the folder to it, and committed “${oneLine(event.subject)}” (${event.commit.slice(0, 10)})`
                : `committed “${oneLine(event.subject)}” (${event.commit.slice(0, 10)}) on ${branch}`
        case 'pushed':
            return `pushed ${branch} to ${oneLine(event.site)}`
        case 'pull_request':
            return `opened a pull request from ${branch} into ${oneLine(event.into)}: ${oneLine(event.url)}`
        case 'merged':
            return `merged the pull request from ${branch} into ${oneLine(event.into)} on GitHub: ${oneLine(event.url)}`
        case 'switched':
            return `switched the folder from ${branch} to ${oneLine(event.into)}${event.updated ? ' and updated it' : ', which could not be updated yet'}. The branch ${branch} ${event.deleted ? 'was deleted on this computer' : 'is still on this computer'}`
    }
}

/** 名字和标题里可能有换行，不能让它看起来像是另一段说明 */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
