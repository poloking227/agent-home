import { randomUUID } from 'node:crypto'
import { ipcMain } from 'electron'
import type { GitDoneEvent, LeaveResult, MergeDraft, MergeResult, ProjectPullRequests, PullRequestFolder } from '@agent-home/core'
import { findRepositories, leavePullRequestBranch, loginShellPath, mergePullRequest, readPullRequestFolder, type Repository } from '@agent-home/core/node'
import { pullRequestReader, runGh } from './pullRequests'
import { recordGitDone, turnChanges } from './sessions'

/** 合并 PR，以及合并以后整理这台电脑。都是用户点了按钮才做，做完记进做过它的那些会话，下一条消息告诉 agent */

const READ_LIMIT_MS = 15_000

type Merging = { result: MergeResult; pulls: ProjectPullRequests }
/** 正在合并的，键是项目和 PR。窗口关掉再打开又点了一次的话，等的是同一次 */
const merging = new Map<string, Promise<Merging>>()

export function registerMergeHandlers(): void {
    ipcMain.handle('agent-home:merge-pull-request', (_event, projectId: unknown, draft: unknown): Promise<Merging> => {
        if (typeof projectId !== 'string' || !isMergeDraft(draft)) throw new Error('Invalid pull request')
        const id = `${projectId}\n${draft.key}`
        const work = merging.get(id) ?? merge(projectId, draft).finally(() => merging.delete(id))
        merging.set(id, work)
        return work
    })

    ipcMain.handle('agent-home:read-pull-request-folder', async (_event, projectId: unknown, key: unknown): Promise<PullRequestFolder | null> => {
        const { pr, repositories } = await find(projectId, key)
        if (pr.fork) return null
        for (const { root, branch } of repositories) {
            // 只有停在它的分支上的才用细看
            const repository = branch === pr.branch ? await open(root) : undefined
            const folder = repository && (await readPullRequestFolder(repository, pr))
            if (folder) return turnChanges.isBusy(folder.folder) ? { ...folder, blocked: 'busy' } : folder
        }
        return null
    })

    ipcMain.handle('agent-home:leave-pull-request-branch', async (_event, projectId: unknown, key: unknown, folder: unknown): Promise<LeaveResult> => {
        const { pr, repositories, chats } = await find(projectId, key)
        // 参数来自网页，不可信：只能是这个项目用着的、同一个仓库的文件夹。没合并的、一直用着的分支不能删
        const repository = repositories.some(({ root }) => root === folder) ? await open(folder as string) : undefined
        if (!repository || pr.state !== 'merged' || pr.fork || pr.lasting) return { ok: false, switched: false, problem: 'changed' }
        const searchPath = await loginShellPath()
        const result = await turnChanges.whileIdle(repository.root, () => leavePullRequestBranch(repository, pr, searchPath))
        if (!result) return { ok: false, switched: false, problem: 'changed' }
        if (result.ok || result.switched) {
            const done = { did: 'switched' as const, into: pr.into, ...(result.ok && { updated: true as const, ...(!result.kept && { deleted: true as const }) }) }
            for (const chat of chats) if (chat.folder === repository.root) record(projectId as string, chat.sessionId, { folder: repository.root, branch: pr.branch, ...done })
        }
        return result
    })
}

async function merge(projectId: string, draft: MergeDraft): Promise<Merging> {
    const { pr, chats } = await find(projectId, draft.key)
    const { result, info, already } = await mergePullRequest(runGh, pr, draft)
    const pulls = await (info ? pullRequestReader.put(projectId, info) : pullRequestReader.read(projectId))
    // 别人合的不是用户做的，不用说
    if (result.ok && !already) for (const { sessionId, folder } of chats) record(projectId, sessionId, { folder, branch: pr.branch, did: 'merged', url: pr.url, into: pr.into })
    return { result, pulls }
}

async function find(projectId: unknown, key: unknown) {
    const found = typeof projectId === 'string' && typeof key === 'string' ? await pullRequestReader.find(projectId, key) : undefined
    if (!found) throw new Error('This project does not have that pull request')
    return { pr: found.pr, repositories: found.folders, chats: found.chats }
}

const open = async (root: string): Promise<Repository | undefined> => (await findRepositories([root], AbortSignal.timeout(READ_LIMIT_MS))).find((repository) => repository.root === root)

/** Omit 会把几种合成一种，要分开算 */
type Unnamed<T> = T extends unknown ? Omit<T, 'type' | 'id' | 'at'> : never

/** 记不下来也不影响：已经做完了，只是 agent 不知道 */
function record(projectId: string, sessionId: string, event: Unnamed<GitDoneEvent>): void {
    try {
        recordGitDone(projectId, sessionId, { type: 'git_done', id: randomUUID(), at: Date.now(), ...event })
    } catch (error) {
        console.error('[merging] could not record what was done:', error)
    }
}

/** 参数来自网页，不可信 */
function isMergeDraft(value: unknown): value is MergeDraft {
    const { key, head, method, deleteBranch } = (value ?? {}) as Record<string, unknown>
    return typeof key === 'string' && typeof head === 'string' && (method === 'merge' || method === 'squash' || method === 'rebase') && typeof deleteBranch === 'boolean'
}
