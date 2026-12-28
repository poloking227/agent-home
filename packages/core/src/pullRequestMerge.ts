import { ask, findUsedBranches, readPullRequests, type RunGh } from './githubPullRequests.ts'
import { withoutPassword } from './gitPush.ts'
import type { MergeDraft, MergeMethod, MergeResult, NewCommit, PullRequestInfo } from './pullRequests.ts'

/**
 * 合并一个 PR，用的是用户自己装的 gh。
 *
 * 不用 gh pr merge：仓库用合并队列时它会自动打开自动合并；--delete-branch 会动这台电脑上的分支，甚至移除别的 worktree。
 * 直接叫 GitHub 的接口，带上用户看到的是哪个提交，期间有人推了新的，GitHub 就不合。
 */

const MERGE_LIMIT_MS = 60_000
const ASK_LIMIT_MS = 20_000
/** 发出去以后断了，等这么久再问合了没有 */
const LANDING_MS = 3_000
const COMPUTING_TRIES = 3
/** 从最近的这么多个提交里找新推上来的 */
const RECENT = 30
/** 原来的提交被换掉时，说不清哪些是新的，给出最后这么多个 */
const REWRITTEN_SHOWN = 3

const METHOD: Record<MergeMethod, string> = { merge: 'MERGE', squash: 'SQUASH', rebase: 'REBASE' }

const EXTRA = `query($owner: String!, $name: String!, $number: Int!) {
    viewer { login }
    repository(owner: $owner, name: $name) { id pullRequest(number: $number) { id recent: commits(last: ${RECENT}) { nodes { commit { oid messageHeadline committedDate author { name user { login } } } } } } }
}`
type CommitNode = { commit: { oid: string; messageHeadline: string; committedDate: string; author: { name: string | null; user: { login: string } | null } | null } }
type Extra = { repository: { id: string; pullRequest: { id: string; recent: { nodes: (CommitNode | null)[] | null } } | null } | null }

const MERGE = `mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
    mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method }) { pullRequest { state mergedAt } }
}`
const DELETE = `mutation($repository: ID!, $ref: GitRefname!, $head: GitObjectID!) {
    updateRefs(input: { repositoryId: $repository, refUpdates: [{ name: $ref, beforeOid: $head, afterOid: "0000000000000000000000000000000000000000" }] }) { clientMutationId }
}`

/** 合并的结果。info 是最新的样子，没读到时没有；already 是用户点之前别人就合好了 */
export type Merged = { result: MergeResult; info?: PullRequestInfo; already?: true }

type Pull = Pick<PullRequestInfo, 'repository' | 'number'>

/** @param patience 两次问之间等多久，测试时用短一点的 */
export async function mergePullRequest(gh: RunGh, pull: Pull, { head, method, deleteBranch }: MergeDraft, patience = LANDING_MS): Promise<Merged> {
    const { repository, number } = pull
    let info: PullRequestInfo | undefined
    let extra: Extra
    try {
        // 先看现在的样子：用户看到的可能是半分钟以前的。管理员能绕过规则，这时 GitHub 会直接合进去，所以要在这里拦
        ;[info, extra] = await Promise.all([readOne(gh, pull), readExtra(gh, pull)])
        // 有没有冲突要现算，刚有别的 PR 合进去时，头一次问常常还没有结果
        for (let i = 0; i < COMPUTING_TRIES && info?.merge?.block === 'computing' && info.head === head; i++) {
            await new Promise((resolve) => setTimeout(resolve, patience))
            info = await readOne(gh, pull)
        }
    } catch (error) {
        console.warn('[merge] could not ask GitHub before merging:', error)
        return { result: { ok: false, problem: 'offline' } }
    }
    const node = extra.repository?.pullRequest
    if (!info || !node || !extra.repository) return { result: { ok: false, problem: 'blocked' } }
    if (info.state === 'merged') return { result: { ok: true }, info, already: true }
    if (info.head !== head && !info.state) return { result: describeMove(info, head, extra), info }
    if (info.state || !info.merge || info.merge.block || !info.merge.methods.includes(method)) return { result: { ok: false, problem: 'blocked' }, info }

    const sent = await send(gh, MERGE, ['-f', `id=${node.id}`, '-f', `head=${head}`, '-f', `method=${METHOD[method]}`], MERGE_LIMIT_MS)
    if (sent.done) return finish(gh, info, extra.repository.id, head, deleteBranch)

    // 说没做成的，也可能已经合了，比如合完以后才断的，所以一定要再看一次
    let now: PullRequestInfo | undefined
    try {
        now = await readOne(gh, pull)
        // 没有回答的话，可能还在路上
        if (!sent.error && !now?.state) {
            await new Promise((resolve) => setTimeout(resolve, patience))
            now = await readOne(gh, pull)
        }
    } catch (error) {
        console.warn(`[merge] could not tell whether ${repository}#${number} was merged:`, error)
        return { result: { ok: false, problem: 'unsure' }, info }
    }
    if (now?.state === 'merged') return finish(gh, now, extra.repository.id, head, deleteBranch)
    if (now && !now.state && now.head !== head) return { result: describeMove(now, head, await readExtra(gh, pull).catch(() => extra)), info: now }
    return { result: sent.error ? { ok: false, problem: 'refused', output: sent.error } : { ok: false, problem: 'offline' }, info: now ?? info }
}

const readOne = async (gh: RunGh, { repository, number }: Pull): Promise<PullRequestInfo | undefined> => (await readPullRequests(gh, [{ repository, numbers: [number], branches: [] }]))[0]

async function readExtra(gh: RunGh, { repository, number }: Pull): Promise<Extra> {
    const [owner = '', name = ''] = repository.split('/')
    return ask<Extra>(gh, EXTRA, ['-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`], ASK_LIMIT_MS)
}

/** 已经合好了。不等 GitHub 那边更新，直接写成合并了的样子 */
async function finish(gh: RunGh, info: PullRequestInfo, repositoryId: string, head: string, deleteBranch: boolean): Promise<Merged> {
    const { merge, conflict: _, ...rest } = info
    const done: PullRequestInfo = { ...rest, state: 'merged', head, closedAt: info.closedAt ?? Date.now(), closedBy: info.closedBy ?? '', readAt: Date.now() }
    // GitHub 自己会删的不用管。别人仓库里的、一直用着的，界面上没有那个勾，这里再看一次
    if (!deleteBranch || merge?.autoDelete || info.fork || info.lasting) return { result: { ok: true }, info: done }
    return { result: { ok: true, ...(!(await deleteRemoteBranch(gh, info, repositoryId, head)) && { kept: true }) }, info: done }
}

/** 只删还停在合并的那个提交上的：刚才又有人推了新的话，删了就丢了。返回删了没有 */
async function deleteRemoteBranch(gh: RunGh, { repository, branch }: PullRequestInfo, repositoryId: string, head: string): Promise<boolean> {
    try {
        // 刚才可能有人开了合并到它的 PR
        if ((await findUsedBranches(gh, [{ repository, branch }]))[0]) return false
    } catch (error) {
        console.warn('[merge] could not check who uses the branch, so it stays:', error)
        return false
    }
    const { done, error } = await send(gh, DELETE, ['-f', `repository=${repositoryId}`, '-f', `ref=refs/heads/${branch}`, '-f', `head=${head}`], ASK_LIMIT_MS)
    if (!done) console.warn(`[merge] could not delete ${branch} on GitHub:`, error)
    return done
}

/** 让 GitHub 改一样东西。done 是它说做成了；error 是它的原话，没有回答（比如断线了）时没有 */
async function send(gh: RunGh, query: string, variables: string[], timeout: number): Promise<{ done: boolean; error?: string }> {
    try {
        const answer = await gh(['api', 'graphql', '--hostname', 'github.com', '-f', `query=${query}`, ...variables], timeout)
        const { data, errors = [], message: refusal = '' } = JSON.parse(answer?.stdout || '{}') as { data?: Record<string, unknown> | null; errors?: { message?: string }[]; message?: string }
        if (errors.length === 0 && data && Object.values(data).some((value) => value !== null)) return { done: true }
        // 整个请求都不让做的，比如组织要求重新授权，写在另一个地方。5xx 是它自己出了错，说不准做了没有，算没有回答
        const refused = /HTTP 4\d\d/.test(answer?.stderr ?? '') ? [refusal || (answer?.stderr ?? '')] : []
        const error = withoutPassword([...errors.map(({ message = '' }) => message), ...refused].map((text) => text.trim()).filter(Boolean).join('\n'))
        return { done: false, ...(error && { error }) }
    } catch (error) {
        console.warn('[merge] GitHub did not answer:', error)
        return { done: false }
    }
}

/** 用户看到的那一版以后，又推上来了什么 */
function describeMove(info: PullRequestInfo, seen: string, { repository }: Extra): MergeResult {
    const all = (repository?.pullRequest?.recent.nodes ?? []).filter((item) => item !== null).map(({ commit }) => commit)
    const at = all.findIndex(({ oid }) => oid === seen)
    const commits = (at >= 0 ? all.slice(at + 1) : all.slice(-REWRITTEN_SHOWN)).map(({ messageHeadline, committedDate, author }): NewCommit => ({ subject: messageHeadline, who: author?.user?.login ?? author?.name ?? 'ghost', at: Date.parse(committedDate) }))
    return { ok: false, problem: 'moved', head: info.head ?? '', commits, ...(at < 0 && { rewritten: true }) }
}
