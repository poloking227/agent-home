import { randomUUID } from 'node:crypto'
import { app, ipcMain, shell } from 'electron'
import type { CommitDraft, CommitResult, PullRequestBase, PullRequestDraft, PullRequestResult, PullRequestState, PushResult, RepositoryRef, RepositoryState, WrittenCommit, WrittenPullRequest } from '@agent-home/core'
import {
    commitFiles,
    comparePullRequest,
    createPullRequest,
    describeBranch,
    describeRecent,
    describeUncommitted,
    findPullRequest,
    findRepositories,
    isOnGithub,
    listUncommitted,
    loginShellPath,
    newPullRequestPage,
    pushBranch,
    readBranch,
    readRepository,
    siteName,
    toFreeBranchName,
    writeCommit,
    writePullRequest,
    type BranchInfo,
    type Repository,
    type Writer,
} from '@agent-home/core/node'
import { findSessionSetup, recordGitDone, turnChanges } from './sessions'

/** 提交、推送和开 PR。都是用户点了按钮才做，做完记进聊天记录，下一条消息告诉 agent */

const READ_LIMIT_MS = 15_000

/** 推送时网站给的新建 PR 的地址，键见 branchKey。只在 App 开着时有用，没有的话打开网站的首页，那里一般也有提示 */
const links = new Map<string, string>()
/** 找到的 PR 的地址，键也一样。打开时直接用，不用再问一次 */
const pullRequests = new Map<string, string>()
/** 正在写提交信息或者正在提交的，键见 refKey，用来停止 */
const working = new Map<string, AbortController>()

/** 上面那些做完或者停下来以后兑现 */
const unfinished = new Set<Promise<unknown>>()
/** 退出时最多等这么久，让提交到一半的仓库变回原来的样子 */
const QUIT_LIMIT_MS = 12_000

const refKey = ({ sessionId, folder }: RepositoryRef): string => `${sessionId}\n${folder}`
/** 哪个远程仓库的哪个分支。只看本地的分支不够：远程仓库可能换过 */
const branchKey = ({ remote, target }: BranchInfo): string => `${remote?.home}\n${target}`
/** 读东西的时限。stop 是用户点了取消 */
const readSignal = (stop?: AbortSignal): AbortSignal => AbortSignal.any([AbortSignal.timeout(READ_LIMIT_MS), ...(stop ? [stop] : [])])

export function registerRepositoryHandlers(): void {
    // 提交到一半就退出的话，检查没通过时没有人把分支和暂存区变回去
    app.on('will-quit', (event) => {
        if (unfinished.size === 0) return
        event.preventDefault()
        for (const controller of working.values()) controller.abort(new Error('The app is quitting'))
        void Promise.race([Promise.all(unfinished), new Promise((resolve) => setTimeout(resolve, QUIT_LIMIT_MS))]).then(() => {
            unfinished.clear()
            app.quit()
        })
    })

    ipcMain.handle('agent-home:read-repository', async (_event, ref: unknown): Promise<RepositoryState> => {
        const { repository } = await openRepository(ref)
        const state = await readRepository(repository, readSignal(), (info) => links.get(branchKey(info)))
        return turnChanges.isBusy(repository.root) ? { ...state, blocked: 'busy' } : state
    })

    ipcMain.handle('agent-home:find-pull-request', async (_event, ref: unknown): Promise<PullRequestState> => {
        const { repository } = await openRepository(ref)
        const [{ state, pr }, info] = await Promise.all([loginShellPath().then((searchPath) => findPullRequest(repository, searchPath)), readBranch(repository, readSignal())])
        if (pr) pullRequests.set(branchKey(info), pr.url)
        else pullRequests.delete(branchKey(info))
        return state
    })

    ipcMain.handle('agent-home:write-commit', async (_event, ref: unknown, files: unknown): Promise<WrittenCommit> => {
        if (!isTextList(files)) throw new Error('Invalid files')
        return stoppable(ref, async (signal) => {
            const { repository, writer } = await openRepository(ref)
            const all = await listUncommitted(repository, readSignal(signal))
            const [patch, recent] = await Promise.all([describeUncommitted(repository, all, files, readSignal(signal)), describeRecent(repository, readSignal(signal))])
            const { message, branch } = await writeCommit(writer, { files: all.filter((file) => files.includes(file.path)), patch, ...recent }, signal)
            return { message, branch: await toFreeBranchName(repository, branch, readSignal(signal)) }
        })
    })

    ipcMain.handle('agent-home:commit-files', async (_event, ref: unknown, draft: unknown): Promise<CommitResult> => {
        if (!isCommitDraft(draft)) return { ok: false, problem: 'failed' }
        return stoppable(ref, async (signal) => {
            const { repository, ref: checked } = await openRepository(ref)
            const searchPath = await loginShellPath()
            const committed = await turnChanges.whileIdle(repository.root, () => commitFiles(repository, draft, searchPath, signal))
            if (!committed) return { ok: false, problem: 'busy' }
            const { result, done } = committed
            if (done?.branch !== undefined) {
                const subject = draft.message.trim().split('\n')[0] ?? ''
                record(checked, { folder: repository.root, branch: done.branch, did: 'committed', commit: done.commit, subject, ...(draft.newBranch !== undefined && { newBranch: true }) })
            }
            return result
        })
    })

    ipcMain.handle('agent-home:stop-commit', (_event, ref: unknown): void => {
        if (isRepositoryRef(ref)) working.get(refKey(ref))?.abort(new Error('Stopped by the user'))
    })

    ipcMain.handle('agent-home:push-branch', async (_event, ref: unknown, branch: unknown): Promise<PushResult> => {
        const { repository, ref: checked } = await openRepository(ref)
        if (!isText(branch)) return { ok: false, problem: 'moved' }
        return push(checked, repository, branch, await loginShellPath())
    })

    ipcMain.handle('agent-home:compare-pull-request', async (_event, ref: unknown, into: unknown): Promise<PullRequestBase> => {
        const { repository } = await openRepository(ref)
        return comparePullRequest(repository, typeof into === 'string' ? into : undefined)
    })

    ipcMain.handle('agent-home:write-pull-request', async (_event, ref: unknown, into: unknown): Promise<WrittenPullRequest> => {
        if (typeof into !== 'string') throw new Error('Invalid branch')
        return stoppable(ref, async (signal) => {
            const { repository, writer } = await openRepository(ref)
            const [branch, { recent }] = await Promise.all([describeBranch(repository, into, readSignal(signal)), describeRecent(repository, readSignal(signal))])
            return writePullRequest(writer, { ...branch, into, recent }, signal)
        })
    })

    ipcMain.handle('agent-home:create-pull-request', async (_event, ref: unknown, draft: unknown): Promise<PullRequestResult> => {
        const { repository, ref: checked } = await openRepository(ref)
        if (!isPullRequestDraft(draft)) return { ok: false, error: 'The pull request could not be created.' }
        try {
            // 先看能不能开再推送，不然推上去了才说开不了
            const info = await readBranch(repository, readSignal())
            if (!isOnGithub(info)) return { ok: false, error: 'This repository is not on GitHub.' }
            const searchPath = await loginShellPath()
            const { ahead, pushed } = await readRepository(repository, readSignal())
            if (ahead > 0 || !pushed) {
                const result = await push(checked, repository, draft.branch, searchPath)
                if (!result.ok) return { ok: false, push: result }
            }
            const { url, ...pr } = await createPullRequest(repository, draft, searchPath)
            pullRequests.set(branchKey(info), url)
            record(checked, { folder: repository.root, branch: draft.branch, did: 'pull_request', url, into: pr.into })
            return { ok: true, pr }
        } catch (error) {
            console.error('[repositories] creating a pull request failed:', error)
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    })

    ipcMain.handle('agent-home:open-pull-request', async (_event, ref: unknown): Promise<void> => {
        const { repository } = await openRepository(ref)
        const info = await readBranch(repository, readSignal())
        const { target, remote } = info
        const page = pullRequests.get(branchKey(info)) ?? (remote && target !== undefined ? newPullRequestPage(remote, target, links.get(branchKey(info))) : undefined)
        // 地址来自远程仓库，和聊天里的链接一样，只放行网页
        if (page === undefined || !/^https?:/i.test(page)) throw new Error('There is no page to open')
        await shell.openExternal(page)
    })
}

async function push(ref: RepositoryRef, repository: Repository, branch: string, searchPath: string): Promise<PushResult> {
    const { result, done } = await pushBranch(repository, branch, searchPath)
    if (done) {
        if (done.link !== undefined) links.set(branchKey(done.info), done.link)
        record(ref, { folder: repository.root, branch, did: 'pushed', site: done.info.remote ? siteName(done.info.remote) : '' })
    }
    return result
}

/** Omit 会把几种合成一种，要分开算 */
type Unnamed<T> = T extends unknown ? Omit<T, 'type' | 'id' | 'at'> : never

/** 记不下来也不影响：已经提交了，只是 agent 不知道 */
function record({ projectId, sessionId }: RepositoryRef, event: Unnamed<Parameters<typeof recordGitDone>[2]>): void {
    try {
        recordGitDone(projectId, sessionId, { type: 'git_done', id: randomUUID(), at: Date.now(), ...event })
    } catch (error) {
        console.error('[repositories] could not record what was done:', error)
    }
}

/** 同一个仓库一次只做一件，新的开始时停下旧的。一开始就要登记，不能先等别的：用户可能马上就点了取消 */
async function stoppable<T>(ref: unknown, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!isRepositoryRef(ref)) throw new Error('Invalid repository')
    const key = refKey(ref)
    const controller = new AbortController()
    working.get(key)?.abort(new Error('Replaced by a new one'))
    working.set(key, controller)
    const done = work(controller.signal)
    const settled = done.then(() => {}, () => {})
    unfinished.add(settled)
    try {
        return await done
    } finally {
        unfinished.delete(settled)
        if (working.get(key) === controller) working.delete(key)
    }
}

/** 参数来自网页，不可信：只能是这个会话的文件夹所在的仓库，否则网页就能在任何地方运行 git */
async function openRepository(ref: unknown): Promise<{ ref: RepositoryRef; repository: Repository; writer: Writer }> {
    if (!isRepositoryRef(ref)) throw new Error('Invalid repository')
    const setup = await findSessionSetup(ref.projectId, ref.sessionId)
    const repository = setup && (await findRepositories(setup.folders, readSignal())).find(({ root }) => root === ref.folder)
    if (!repository) throw new Error('This chat does not work in that repository')
    return { ref, repository, writer: setup }
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText)
const isOptionalText = (value: unknown): boolean => value === undefined || isText(value)

function isRepositoryRef(value: unknown): value is RepositoryRef {
    const { projectId, sessionId, folder } = (value ?? {}) as Record<string, unknown>
    return [projectId, sessionId, folder].every(isText)
}

function isCommitDraft(value: unknown): value is CommitDraft {
    const { files, message, newBranch, onBranch } = (value ?? {}) as Record<string, unknown>
    return isTextList(files) && isText(message) && message.trim() !== '' && isOptionalText(newBranch) && isOptionalText(onBranch)
}

function isPullRequestDraft(value: unknown): value is PullRequestDraft {
    const { branch, into, title, body, draft } = (value ?? {}) as Record<string, unknown>
    return [branch, into, title, body].every(isText) && title !== '' && typeof draft === 'boolean'
}
