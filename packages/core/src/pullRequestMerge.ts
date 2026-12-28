import { ask, findBranchUses, readPullRequests, type RunGh } from './githubPullRequests.ts'
import { withoutPassword } from './gitPush.ts'
import type { MergeDraft, MergeMethod, MergeResult, NewCommit, PullRequestInfo } from './pullRequests.ts'
import { isNotFound } from './storage.ts'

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
const READ_TRIES = 3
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

/** 合并的结果。info 是最新的样子，没读到时没有；already 是别人合的 */
export type Merged = { result: MergeResult; info?: PullRequestInfo; already?: true }

type Pull = Pick<PullRequestInfo, 'repository' | 'number'>

/** @param patience 两次问之间等多久，测试时用短一点的 */
export async function mergePullRequest(gh: RunGh, pull: Pull, { head, into, method, deleteBranch, check }: MergeDraft, patience = LANDING_MS): Promise<Merged> {
    const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, patience))
    let seen: Seen
    try {
        // 先看现在的样子：用户看到的可能是半分钟以前的。管理员能绕过规则，这时 GitHub 会直接合进去，所以要在这里拦
        seen = await readBoth(gh, pull, head, pause)
        // 有没有冲突要现算，刚有别的 PR 合进去时，头一次问常常还没有结果
        for (let i = 0; i < COMPUTING_TRIES && !check && seen.info.merge?.block === 'computing' && seen.info.head === head; i++) {
            await pause()
            seen = await readBoth(gh, pull, head, pause)
        }
    } catch (error) {
        console.warn('[merge] could not ask GitHub before merging:', error)
        return { result: { ok: false, problem: check ? 'unsure' : 'offline' } }
    }
    const { info, ids } = seen
    // 上次说不准的那次，其实合成了的，也走到这里
    if (info.state === 'merged') return settle(gh, info, ids.repository, head, deleteBranch)
    if (check) return { result: { ok: false, problem: 'open' }, info }
    const changed = findChange(seen, head, into)
    if (changed) return { result: changed, info }
    if (info.state || !info.merge || info.merge.block || !info.merge.methods.includes(method)) return { result: { ok: false, problem: 'blocked', ...(info.merge?.block && { block: info.merge.block }) }, info }

    const sent = await send(gh, MERGE, ['-f', `id=${ids.pull}`, '-f', `head=${head}`, '-f', `method=${METHOD[method]}`], MERGE_LIMIT_MS)
    if (sent.done) return finish(gh, info, ids.repository, head, deleteBranch)

    // 说没做成的，也可能已经合了，比如合完以后才断的，所以一定要再看一次
    let now: Seen
    try {
        now = await readBoth(gh, pull, head, pause)
        // 没有回答的话，可能还在路上
        if (!sent.error && !now.info.state) {
            await pause()
            now = await readBoth(gh, pull, head, pause)
        }
    } catch (error) {
        console.warn(`[merge] could not tell whether ${pull.repository}#${pull.number} was merged:`, error)
        return { result: sent.error ? { ok: false, problem: 'refused', output: sent.error } : { ok: false, problem: 'unsure' }, info }
    }
    if (now.info.state === 'merged') return settle(gh, now.info, ids.repository, head, deleteBranch)
    const result = findChange(now, head, into) ?? (sent.error ? { ok: false as const, problem: 'refused' as const, output: sent.error } : { ok: false as const, problem: sent.unsent ? ('offline' as const) : ('unsure' as const) })
    return { result, info: now.info }
}

/** 某一刻的样子。info.head 和用户看到的不一样时，它一定在 commits 里 */
type Seen = { info: PullRequestInfo; ids: { repository: string; pull: string }; commits: CommitNode['commit'][] }

/** 两样是分开问的，中间可能又有人推了，对不上就重新问。问不到、或者已经没有这个 PR 时抛出错误 */
async function readBoth(gh: RunGh, pull: Pull, seen: string, pause: () => Promise<void>): Promise<Seen> {
    for (let i = 0; i < READ_TRIES; i++) {
        if (i > 0) await pause()
        const [info, { repository }] = await Promise.all([readOne(gh, pull), readExtra(gh, pull)])
        const node = repository?.pullRequest
        if (!info || !repository || !node) break
        const commits = (node.recent.nodes ?? []).filter((item) => item !== null).map(({ commit }) => commit)
        // 没有变的话用不到提交的列表
        if (info.state || info.head === seen || commits.some(({ oid }) => oid === info.head)) return { info, ids: { repository: repository.id, pull: node.id }, commits }
    }
    throw new Error(`Could not read ${pull.repository}#${pull.number}`)
}

const readOne = async (gh: RunGh, { repository, number }: Pull): Promise<PullRequestInfo | undefined> => (await readPullRequests(gh, [{ repository, numbers: [number], branches: [] }]))[0]

async function readExtra(gh: RunGh, { repository, number }: Pull): Promise<Extra> {
    const [owner = '', name = ''] = repository.split('/')
    return ask<Extra>(gh, EXTRA, ['-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`], ASK_LIMIT_MS)
}

/** 读到的时候已经合并了。用户自己合的、而且就是这一版，就当作这次做成的，接着删分支；别人合的，或者合的是别的版本，不替他做后面的事 */
async function settle(gh: RunGh, info: PullRequestInfo, repositoryId: string, head: string, deleteBranch: boolean): Promise<Merged> {
    return info.closedBy === '' && info.head === head ? finish(gh, info, repositoryId, head, deleteBranch) : { result: { ok: true }, info, already: true }
}

/** 已经合好了。不等 GitHub 那边更新，直接写成合并了的样子 */
async function finish(gh: RunGh, info: PullRequestInfo, repositoryId: string, head: string, deleteBranch: boolean): Promise<Merged> {
    const { merge, conflict: _, ...rest } = info
    const done: PullRequestInfo = { ...rest, state: 'merged', head, closedAt: info.closedAt ?? Date.now(), closedBy: '', readAt: Date.now() }
    // GitHub 自己会删的不用管。别人仓库里的、还要用的，界面上没有那个勾，这里再看一次
    if (!deleteBranch || merge?.autoDelete || info.fork || info.lasting) return { result: { ok: true }, info: done }
    return { result: { ok: true, ...(!(await deleteRemoteBranch(gh, info, repositoryId, head)) && { kept: true }) }, info: done }
}

/** 只删还停在合并的那个提交上、没有别的 PR 用着的：刚才又有人推了新的话，删了就丢了。返回 GitHub 上是不是没有它了 */
async function deleteRemoteBranch(gh: RunGh, { repository, branch, number }: PullRequestInfo, repositoryId: string, head: string): Promise<boolean> {
    const look = async () => (await findBranchUses(gh, [{ repository, branch }]))[0]
    try {
        const uses = await look()
        if (uses && !uses.exists) return true
        // 说不准的也留着
        if (!uses || uses.used || uses.open.some((other) => other !== number)) return false
        const { done, error } = await send(gh, DELETE, ['-f', `repository=${repositoryId}`, '-f', `ref=refs/heads/${branch}`, '-f', `head=${head}`], ASK_LIMIT_MS)
        if (done) return true
        console.warn(`[merge] could not delete ${branch} on GitHub:`, error)
        // 可能刚被别人、或者 GitHub 自己删掉了
        return (await look())?.exists === false
    } catch (error) {
        console.warn('[merge] could not check who uses the branch, so it stays:', error)
        return false
    }
}

/** 连都没连上，什么都没有发出去 */
const UNSENT = /error connecting to|could ?n[o\']t resolve|no such host|connection refused|network is unreachable/i
/** GitHub 自己出了错，或者太久没做完。说不准做了没有，不能当成它拒绝了 */
const BROKEN = /HTTP 5\d\d|something went wrong|timed? ?out/i

/** 让 GitHub 改一样东西。done 是它说做成了；error 是它不肯做的原话；unsent 是没有发出去；都没有就是说不准 */
async function send(gh: RunGh, query: string, variables: string[], timeout: number): Promise<{ done: boolean; error?: string; unsent?: true }> {
    try {
        const answer = await gh(['api', 'graphql', '--hostname', 'github.com', '-f', `query=${query}`, ...variables], timeout)
        if (!answer) return { done: false, unsent: true }
        const { stdout, stderr } = answer
        if (stdout.trim() === '') return { done: false, ...(UNSENT.test(stderr) && { unsent: true }) }
        const { data, errors = [], message = '' } = JSON.parse(stdout) as { data?: Record<string, unknown> | null; errors?: { message?: string }[]; message?: string }
        if (errors.length === 0 && data && Object.values(data).some((value) => value !== null)) return { done: true }
        // 整个请求都不让做的，比如组织要求重新授权，写在 message 里
        const error = withoutPassword([...errors.map((item) => item.message ?? ''), message].map((text) => text.trim()).filter(Boolean).join('\n'))
        return { done: false, ...(error && !BROKEN.test(`${error}\n${stderr}`) && { error }) }
    } catch (error) {
        console.warn('[merge] GitHub did not answer:', error)
        return { done: false, ...(isNotFound(error) && { unsent: true }) }
    }
}

/** 用户看到的那一版以后变了什么：改成合到别的分支了，或者又推上来了提交。没有变是 undefined */
function findChange({ info, commits: all }: Seen, head: string, into: string): MergeResult | undefined {
    if (info.state) return undefined
    if (info.into !== into) return { ok: false, problem: 'retargeted' }
    if (info.head === undefined || info.head === head) return undefined
    const at = all.findIndex(({ oid }) => oid === head)
    const commits = (at >= 0 ? all.slice(at + 1) : all.slice(-REWRITTEN_SHOWN)).map(({ messageHeadline, committedDate, author }): NewCommit => ({ subject: messageHeadline, who: author?.user?.login ?? author?.name ?? 'ghost', at: Date.parse(committedDate) }))
    return { ok: false, problem: 'moved', head: info.head, commits, ...(at < 0 && { rewritten: true }) }
}
