import { ipcMain } from 'electron'
import type { LeaveResult, MergeDraft, MergeResult, ProjectPullRequests, PullRequestFolder } from '@agent-home/core'
import { findFetchRemote, findRepositories, leavePullRequestBranch, loginShellPath, mergePullRequest, readPullRequestFolder, type Repository } from '@agent-home/core/node'
import { pullRequestReader, runGh } from './pullRequests'
import { recordGitDone, turnChanges } from './sessions'

/** 合并 PR，以及合并以后整理这台电脑。都是用户点了按钮才做，做完记进做过它的那些会话，下一条消息告诉 agent */

const READ_LIMIT_MS = 15_000

type Merging = { result: MergeResult; pulls: ProjectPullRequests }
/** 正在合并的，键是项目和 PR。同一个 PR 一次只做一件，后面的等前面的做完再看：可能已经合好了 */
const merging = new Map<string, Promise<unknown>>()

export function registerMergeHandlers(): void {
    ipcMain.handle('agent-home:merge-pull-request', async (_event, projectId: unknown, draft: unknown): Promise<Merging> => {
        if (typeof projectId !== 'string' || !isMergeDraft(draft)) throw new Error('Invalid pull request')
        const id = `${projectId}\n${draft.key}`
        const work = Promise.resolve(merging.get(id)).then(() => merge(projectId, draft))
        const settled = work.then(() => {}, () => {})
        merging.set(id, settled)
        void settled.then(() => {
            if (merging.get(id) === settled) merging.delete(id)
        })
        return work
    })

    ipcMain.handle('agent-home:read-pull-request-folder', async (_event, projectId: unknown, key: unknown): Promise<PullRequestFolder | null> => {
        const { pr, repositories } = await find(projectId, key)
        if (pr.fork) return null
        const searchPath = await loginShellPath()
        // 停在它的分支上的那个最要紧。几个 worktree 的分支是共用的，都没有停在上面时，看哪个都一样
        for (const { root } of [...repositories].sort((a, b) => Number(b.branch === pr.branch) - Number(a.branch === pr.branch))) {
            const repository = await open(root)
            const folder = repository && (await readPullRequestFolder(repository, pr, searchPath))
            if (folder) return !folder.away && turnChanges.isBusy(folder.folder) ? { ...folder, blocked: 'busy' } : folder
        }
        return null
    })

    ipcMain.handle('agent-home:leave-pull-request-branch', async (_event, projectId: unknown, key: unknown, folder: unknown): Promise<LeaveResult> => {
        const { pr, repositories, chats } = await find(projectId, key)
        // 参数来自网页，不可信：只能是这个项目用着的、同一个仓库的文件夹。没合并的、还要用的分支不能删
        const before = repositories.find(({ root }) => root === folder)
        const repository = before && (await open(before.root))
        if (!repository || pr.state !== 'merged' || pr.fork || pr.lasting) return { ok: false, switched: false, problem: 'changed' }
        const remote = await findFetchRemote(repository, pr.repository)
        if (remote === undefined) return { ok: false, switched: false, problem: 'failed', output: `No remote of this repository gets its commits from ${pr.repository} on GitHub.` }
        const searchPath = await loginShellPath()
        const result = await turnChanges.whileIdle(repository.root, () => leavePullRequestBranch(repository, pr, { searchPath, remote }))
        if (!result) return { ok: false, switched: false, problem: 'changed' }
        // 上次就切过去了，这次还是没更新成的，没有新的事要说
        if (result.ok || (result.switched && before.branch !== pr.into)) {
            const done = { did: 'switched' as const, into: pr.into, ...(result.ok && { updated: true as const, ...(!result.kept && { deleted: true as const }) }) }
            for (const chat of chats) if (chat.folder === repository.root) recordGitDone(projectId as string, chat.sessionId, { folder: repository.root, branch: pr.branch, ...done })
        }
        return result
    })
}

async function merge(projectId: string, draft: MergeDraft): Promise<Merging> {
    const { pr, chats } = await find(projectId, draft.key)
    const { result, info, already } = await mergePullRequest(runGh, pr, draft)
    const pulls = await (info ? pullRequestReader.put(projectId, info) : pullRequestReader.read(projectId))
    // 别人合的不是用户做的，不用说
    if (result.ok && info && !already) for (const { sessionId, folder } of chats) recordGitDone(projectId, sessionId, { folder, branch: info.branch, did: 'merged', url: info.url, into: info.into })
    return { result, pulls }
}

async function find(projectId: unknown, key: unknown) {
    const found = typeof projectId === 'string' && typeof key === 'string' ? await pullRequestReader.find(projectId, key) : undefined
    if (!found) throw new Error('This project does not have that pull request')
    return { pr: found.pr, repositories: found.folders, chats: found.chats }
}

const open = async (root: string): Promise<Repository | undefined> => (await findRepositories([root], AbortSignal.timeout(READ_LIMIT_MS))).find((repository) => repository.root === root)

/** 参数来自网页，不可信 */
function isMergeDraft(value: unknown): value is MergeDraft {
    const { key, head, into, method, deleteBranch, check } = (value ?? {}) as Record<string, unknown>
    return [key, head, into].every((item) => typeof item === 'string') && (method === 'merge' || method === 'squash' || method === 'rebase') && typeof deleteBranch === 'boolean' && (check === undefined || check === true)
}
