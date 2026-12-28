import { ipcMain } from 'electron'
import type { ProjectPullRequests, PullRequestFix, PullRequestTarget } from '@agent-home/core'
import { describeFix, gh, loginShellPath, PullRequestReader, type FixNote } from '@agent-home/core/node'
import { projectStore } from './projects'
import { sessionStore } from './sessionStore'

/** 看 PR 的检查和审查：把 core 的 PullRequestReader 接到 IPC 上。只读，不会改 GitHub 上的东西，合并在 merging.ts */

export const runGh = async (args: string[], timeout: number): ReturnType<typeof gh> => gh(args, await loginShellPath(), timeout)

export const pullRequestReader = new PullRequestReader({ projects: projectStore, sessions: sessionStore, gh: runGh })

export function registerPullRequestHandlers(): void {
    ipcMain.handle('agent-home:read-pull-requests', (_event, projectId: unknown): Promise<ProjectPullRequests> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return pullRequestReader.read(projectId)
    })

    ipcMain.handle('agent-home:refresh-pull-requests', (_event, projectId: unknown, target: unknown): Promise<ProjectPullRequests> => {
        if (typeof projectId !== 'string' || !isTarget(target)) throw new Error('Invalid pull requests')
        return pullRequestReader.refresh(projectId, target)
    })
}

/** 用户点了发送，在等 bot 开始。一共最多读这么久，没读完的就不带，让它自己去看 */
const FIX_LIMIT_MS = 20_000
/** 刚读过的不用再读一次。点按钮时那一栏开着，一般就是半分钟之内的 */
const FRESH_MS = 60_000

/** 用户点了按钮让 bot 去修，要跟着消息告诉它什么。这个会话不认识的 PR 没有，消息照样发出去 */
export async function readFix(projectId: string, sessionId: string, { key, what }: PullRequestFix): Promise<FixNote | undefined> {
    const deadline = Date.now() + FIX_LIMIT_MS
    try {
        const known = await pullRequestReader.read(projectId)
        const isFresh = Date.now() - (known.items.find((item) => item.key === key)?.readAt ?? 0) < FRESH_MS
        const { items, chats } = isFresh ? known : await Promise.race([pullRequestReader.refresh(projectId, { keys: [key] }), new Promise<ProjectPullRequests>((resolve) => setTimeout(() => resolve(known), FIX_LIMIT_MS / 2))])
        const pr = items.find((item) => item.key === key)
        const place = chats.find((item) => item.key === key && item.sessionId === sessionId)
        if (!pr || !place) return undefined
        return await describeFix((args, timeout) => runGh(args, Math.max(1_000, Math.min(timeout, deadline - Date.now()))), pr, what, { folder: place.folder, ...(place.branch !== undefined && { branch: place.branch }) })
    } catch (error) {
        console.error('[pull-requests] could not describe what to fix:', error)
        return undefined
    }
}

/** 参数来自网页，不可信 */
function isTarget(value: unknown): value is PullRequestTarget {
    if (typeof value !== 'object' || value === null) return false
    const { list, chat, keys } = value as Record<string, unknown>
    return (list === undefined || list === true) && (chat === undefined || typeof chat === 'string') && (keys === undefined || (Array.isArray(keys) && keys.every((key) => typeof key === 'string')))
}
