import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readPullRequests } from '../src/githubPullRequests.ts'
import { mergePullRequest } from '../src/pullRequestMerge.ts'
import type { MergeDraft } from '../src/pullRequests.ts'
import { muteConsole } from './helpers.ts'
import { checkRun, fakeGithub, node, rules } from './pullRequestHelpers.ts'

const readOne = async (more: Record<string, unknown>) => {
    const [item] = await readPullRequests(fakeGithub({ 'acme/web': { nodes: [node(7, more)] } }).gh, [{ repository: 'acme/web', numbers: [7], branches: [] }])
    assert.ok(item)
    return item
}
/** 目标分支新的规则 */
const ruled = (...nodes: object[]) => ({ base: { rules: { nodes } } })
const needsChecks = (...names: string[]) => ({ type: 'REQUIRED_STATUS_CHECKS', parameters: { requiredStatusChecks: names.map((context) => ({ context })) } })
const needsReview = (more: object) => ({ type: 'PULL_REQUEST', parameters: { allowedMergeMethods: ['MERGE', 'SQUASH', 'REBASE'], requiredApprovingReviewCount: 0, requiredReviewThreadResolution: false, ...more } })
const approval = (login: string) => ({ author: { login }, state: 'APPROVED', bodyText: '' })

test('says why GitHub does not let a pull request be merged', async () => {
    const blocked = { mergeStateStatus: 'BLOCKED' }
    const thread = { isResolved: false, path: 'a.ts', line: 1, comments: { nodes: [{ author: { login: 'li' }, bodyText: 'Why?', url: 'https://github.com/x' }] } }
    const cases: [string | undefined, Record<string, unknown>][] = [
        [undefined, rules()],
        // 没有规定要过的检查没过，也让合
        [undefined, { ...rules({ mergeStateStatus: 'UNSTABLE' }), checks: [checkRun('lint', 'FAILURE')] }],
        [undefined, rules({ mergeStateStatus: 'HAS_HOOKS' })],
        ['permission', rules({ repository: { viewerPermission: 'READ' }, ...blocked })],
        ['permission', rules({ repository: { viewerPermission: null } })],
        ['draft', { ...rules(blocked), isDraft: true }],
        ['conflict', { ...rules({ mergeStateStatus: 'DIRTY' }), mergeable: 'CONFLICTING' }],
        ['computing', { ...rules({ mergeStateStatus: 'UNKNOWN' }), mergeable: 'UNKNOWN' }],
        ['behind', rules({ mergeStateStatus: 'BEHIND' })],
        ['queue', rules({ ...blocked, isMergeQueueEnabled: true })],
        ['queued', rules({ ...blocked, isMergeQueueEnabled: true, isInMergeQueue: true })],
        ['checks', { ...rules({ ...blocked, ...ruled(needsChecks('lint', 'test')) }), checks: [checkRun('lint', 'FAILURE'), checkRun('test', null)] }],
        ['checks', { ...rules({ ...blocked, ...ruled(needsChecks('lint')) }), checks: [checkRun('lint', 'CANCELLED')] }],
        // 旧的保护规则写在另一个地方
        ['running', { ...rules({ ...blocked, base: { refUpdateRule: { requiredStatusCheckContexts: ['test'], requiredApprovingReviewCount: null, requiresConversationResolution: false, requiresLinearHistory: false } } }), checks: [checkRun('lint', 'FAILURE'), checkRun('test', null)] }],
        // 要过的检查还没有出现
        ['running', { ...rules({ ...blocked, ...ruled(needsChecks('lint', 'test')) }), checks: [checkRun('lint', 'SUCCESS')] }],
        // 检查太多，没有全读到，不能说是还没跑
        ['review', { ...rules({ ...blocked, ...ruled(needsChecks('lint', 'test')) }), checks: [checkRun('lint', 'SUCCESS')], checkCount: 130, reviewDecision: 'REVIEW_REQUIRED' }],
        // 能绕过规则的人，GitHub 说可以，也不替他绕
        ['review', { ...rules({ viewerCanMergeAsAdmin: true }), reviewDecision: 'REVIEW_REQUIRED' }],
        ['checks', { ...rules({ viewerCanMergeAsAdmin: true, ...ruled(needsChecks('lint')) }), checks: [checkRun('lint', 'FAILURE')] }],
        ['changes', { ...rules({ viewerCanMergeAsAdmin: true, ...ruled(needsReview({ requiredApprovingReviewCount: 1 })) }), reviewDecision: 'CHANGES_REQUESTED' }],
        // 不要求批准的，有人要求改也只是提醒
        [undefined, { ...rules({ viewerCanMergeAsAdmin: true, ...ruled(needsChecks('lint')) }), checks: [checkRun('lint', 'SUCCESS')], reviewDecision: 'CHANGES_REQUESTED', threads: [thread] }],
        ['changes', { ...rules({ ...blocked, ...ruled(needsChecks('lint')) }), checks: [checkRun('lint', 'SKIPPED')], reviewDecision: 'CHANGES_REQUESTED' }],
        ['review', { ...rules(blocked), reviewDecision: 'REVIEW_REQUIRED' }],
        ['comments', { ...rules({ ...blocked, ...ruled(needsReview({ requiredReviewThreadResolution: true })) }), threads: [thread] }],
        ['other', { ...rules(blocked), threads: [thread] }],
        // 不认识的不能当作让合
        ['other', rules({ mergeStateStatus: 'SOMETHING_NEW' })],
        ['other', rules({ repository: { mergeCommitAllowed: false } })],
    ]
    for (const [block, more] of cases) assert.equal((await readOne(more)).merge?.block, block, JSON.stringify([block, more]))
    // 合并了的、关掉了的不用说能不能合
    for (const state of ['MERGED', 'CLOSED']) assert.equal((await readOne({ ...rules(), state })).merge, undefined)
})

test('counts how many approvals are missing, at least one', async () => {
    const missing = async (required: number, ...who: string[]) => (await readOne({ ...rules({ mergeStateStatus: 'BLOCKED', ...ruled(needsReview({ requiredApprovingReviewCount: required })), writers: { nodes: who.map(approval) } }), reviewDecision: 'REVIEW_REQUIRED', latestOpinionatedReviews: { nodes: [approval('stranger')] } })).merge?.approvals
    assert.deepEqual([await missing(2), await missing(2, 'li'), await missing(1, 'li'), await missing(0)], [2, 1, 1, 1])
})

test('offers only the ways to merge that both the repository and the branch allow', async () => {
    const all = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true }
    const methods = async (more: Record<string, unknown>) => (await readOne(rules(more))).merge?.methods
    assert.deepEqual(await methods({}), ['merge'])
    // GitHub 网页上默认选的在前面
    assert.deepEqual(await methods({ repository: { ...all, viewerDefaultMergeMethod: 'SQUASH' } }), ['squash', 'merge', 'rebase'])
    assert.deepEqual(await methods({ repository: all, ...ruled(needsReview({ allowedMergeMethods: ['SQUASH', 'REBASE'] }), needsReview({ allowedMergeMethods: ['MERGE', 'SQUASH'] })) }), ['squash'])
    assert.deepEqual(await methods({ repository: all, ...ruled({ type: 'REQUIRED_LINEAR_HISTORY', parameters: null }) }), ['squash', 'rebase'])
    assert.deepEqual(await methods({ repository: all, canBeRebased: false }), ['merge', 'squash'])
    // 只有一个提交时，GitHub 用的常常是那个提交的标题
    assert.equal((await readOne(rules({ repository: all, squashTitle: 'Say it (#7)' }))).merge?.squashTitle, 'Say it (#7)')
})

test('knows which branches GitHub deletes itself, and which must stay', async () => {
    const autoDeletes = { repository: { deleteBranchOnMerge: true } }
    const kept = { head: { rules: { nodes: [{ type: 'DELETION' }] } } }
    const read = async (more: Record<string, unknown>) => { const { merge, lasting } = await readOne(more); return [merge?.autoDelete, lasting] }
    assert.deepEqual(await read(rules()), [undefined, undefined])
    assert.deepEqual(await read(rules(autoDeletes)), [true, undefined])
    assert.deepEqual(await read({ ...rules(autoDeletes), isCrossRepository: true, headRefName: 'main' }), [undefined, undefined])
    assert.deepEqual(await read({ ...rules(autoDeletes), headRefName: 'dev' }), [true, 'shared'])
    assert.deepEqual(await read({ ...rules({ ...autoDeletes, ...kept }), headRefName: 'staging' }), [undefined, 'shared'])
    assert.deepEqual(await read({ ...rules({ repository: { defaultBranchRef: { name: 'next' } } }), headRefName: 'next' }), [undefined, 'shared'])
})

const DRAFT: MergeDraft = { key: 'acme/web#7', head: 'head-7', into: 'main', method: 'merge', deleteBranch: true }
/** 合并 acme/web#7 */
function open(more: Record<string, unknown> = {}, others: Record<string, unknown>[] = []) {
    const { gh, state } = fakeGithub({ 'acme/web': { nodes: [node(7, { headRefName: 'louder', ...more }), ...others] } })
    return { state, merge: (draft: Partial<MergeDraft> = {}) => mergePullRequest(gh, { repository: 'acme/web', number: 7 }, { ...DRAFT, ...draft }, 1) }
}

test('merges the version that was seen, and deletes the branch on GitHub', async () => {
    const { state, merge } = open(rules({ repository: { squashMergeAllowed: true } }))
    const { result, info, already } = await merge({ method: 'squash' })
    assert.deepEqual([result, already], [{ ok: true }, undefined])
    assert.deepEqual([info?.state, info?.head, info?.closedBy, info?.merge, info?.conflict], ['merged', 'head-7', '', undefined, undefined])
    assert.deepEqual([state.merges, state.deleted, state.repositories['acme/web']?.nodes[0]?.method], [1, ['louder'], 'SQUASH'])
})

test('leaves the branch on GitHub when it should stay', async (t) => {
    muteConsole(t, 'warn')
    const cases: [string, ReturnType<typeof open>, Partial<MergeDraft>, object][] = [
        ['not asked to', open(), { deleteBranch: false }, { ok: true }],
        ['GitHub does it', open(rules({ repository: { deleteBranchOnMerge: true } })), {}, { ok: true }],
        ['in a fork', open({ isCrossRepository: true }), {}, { ok: true }],
        ['shared', open({ headRefName: 'dev' }), {}, { ok: true }],
        ['others are merged into it', open({}, [node(8, { baseRefName: 'louder' })]), {}, { ok: true, kept: true }],
        // 删了的话，GitHub 会把那一个关掉
        ['another one comes from it', open({}, [node(8, { headRefName: 'louder', baseRefName: 'release' })]), {}, { ok: true, kept: true }],
        // 合并的同时又有人推了新的提交，删掉的话就丢了
        ['it moved on', open({ branchAt: 'newer' }), {}, { ok: true, kept: true }],
    ]
    for (const [why, { state, merge }, draft, result] of cases) {
        assert.deepEqual((await merge(draft)).result, result, why)
        assert.deepEqual([state.merges, state.deleted], [1, []], why)
    }
    // 不知道还有没有人用，不能当成没有
    const unknown = open()
    unknown.state.usesDenied = true
    assert.deepEqual([(await unknown.merge()).result, unknown.state.deleted], [{ ok: true, kept: true }, []])
    // 已经没有了，不能说成没删掉
    assert.deepEqual((await open({ branchGone: true }).merge()).result, { ok: true })
})

test('does not merge into a branch the user did not see', async () => {
    const { state, merge } = open()
    assert.deepEqual([(await merge({ into: 'dev' })).result, state.merges], [{ ok: false, problem: 'retargeted' }, 0])
})

test('does not merge commits that were pushed after the user looked', async () => {
    const { state, merge } = open({ headRefOid: 'c', recent: ['head-7', 'b', 'c'] })
    const { result, info } = await merge()
    const commit = (subject: string) => ({ subject, who: 'li', at: Date.UTC(2026, 11, 24, 12) })
    assert.deepEqual(result, { ok: false, problem: 'moved', head: 'c', commits: [commit('Subject of b'), commit('Subject of c')] })
    assert.deepEqual([state.merges, info?.head, info?.state], [0, 'c', undefined])
    // 看过以后合新的
    assert.deepEqual((await merge({ head: 'c' })).result, { ok: true })
    // 原来的提交被换掉了，说不清哪些是新的
    const rewritten = (await open({ headRefOid: 'z', recent: ['v', 'w', 'x', 'y', 'z'] }).merge()).result
    assert.ok(!rewritten.ok && rewritten.problem === 'moved' && rewritten.rewritten)
    assert.deepEqual(rewritten.commits.map(({ subject }) => subject), ['Subject of x', 'Subject of y', 'Subject of z'])
})

test('notices when the branch moves at the very last moment', async () => {
    const { state, merge } = open()
    const pr = state.repositories['acme/web']?.nodes[0]
    state.merging = 'Head branch was modified. Review and try the merge again.'
    state.afterMerge = () => void Object.assign(pr ?? {}, { headRefOid: 'late', recent: ['head-7', 'late'] })
    const { result } = await merge()
    assert.ok(!result.ok && result.problem === 'moved')
    assert.deepEqual([result.head, result.commits.length], ['late', 1])
})

test('does not even ask GitHub to merge when the rules do not allow it', async () => {
    for (const [more, block] of [[{ ...rules({ mergeStateStatus: 'BLOCKED' }), reviewDecision: 'REVIEW_REQUIRED' }, 'review'], [{ isDraft: true }, 'draft'], [{ state: 'CLOSED' }, undefined]] as const) {
        const { state, merge } = open(more)
        assert.deepEqual([(await merge()).result, state.merges], [{ ok: false, problem: 'blocked', ...(block && { block }) }, 0])
    }
    // 窗口开着的时候改成了不允许这种方式
    const { state, merge } = open()
    assert.deepEqual([(await merge({ method: 'rebase' })).result, state.merges], [{ ok: false, problem: 'blocked' }, 0])
})

test('waits for GitHub to work out whether there are conflicts', async () => {
    const { state, merge } = open({ ...rules({ mergeStateStatus: 'UNKNOWN' }), mergeable: 'UNKNOWN' })
    const pr = state.repositories['acme/web']?.nodes[0]
    setTimeout(() => Object.assign(pr ?? {}, rules(), { mergeable: 'MERGEABLE' }), 0)
    assert.deepEqual((await merge()).result, { ok: true })
})

test('shows the commits that belong to the version it reports', async () => {
    const { state, merge } = open({ headRefOid: 'b', recent: ['head-7'] })
    const pr = state.repositories['acme/web']?.nodes[0]
    // 两样是分开问的，头一次对不上
    setTimeout(() => Object.assign(pr ?? {}, { recent: ['head-7', 'b'] }), 0)
    const { result } = await merge()
    assert.ok(!result.ok && result.problem === 'moved')
    assert.deepEqual([result.head, result.commits.map(({ subject }) => subject)], ['b', ['Subject of b']])
    // 没有人推新的，只是列表排得不一样，照样能合
    assert.deepEqual((await open({ recent: ['head-7', 'a'] }).merge()).result, { ok: true })
    // 一直对不上就不给看，不能让用户确认没看过的
    assert.deepEqual((await open({ headRefOid: 'b', recent: ['head-7'] }).merge()).result, { ok: false, problem: 'offline' })
})

test('someone else merged it first', async () => {
    const { state, merge } = open({ state: 'MERGED', timelineItems: { nodes: [{ actor: { login: 'li' } }] } })
    const { result, info, already } = await merge()
    assert.deepEqual([result, already, info?.closedBy, state.merges, state.deleted], [{ ok: true }, true, 'li', 0, []])
})

test('says what GitHub said when it refuses, and checks what happened when it says nothing', async (t: TestContext) => {
    muteConsole(t, 'warn')
    const attempt = async (merging: string, afterMerge?: 'offline') => {
        const { state, merge } = open()
        Object.assign(state, { merging, afterMerge: () => (state.down = afterMerge) })
        const { result, info } = await merge()
        return [result, info?.state]
    }
    assert.deepEqual(await attempt('At least 1 approving review is required.'), [{ ok: false, problem: 'refused', output: 'At least 1 approving review is required.' }, undefined])
    assert.deepEqual(await attempt('HTTP 403'), [{ ok: false, problem: 'refused', output: 'Resource protected by organization SAML enforcement.' }, undefined])
    // GitHub 自己出了错的，可能过一会儿才合上，不能说成没有合
    for (const broken of ['HTTP 502', 'Something went wrong while executing your query. This may be the result of a timeout.']) assert.deepEqual(await attempt(broken), [{ ok: false, problem: 'unsure' }, undefined])
    // 合了，只是没有收到回答
    assert.deepEqual(await attempt('landed'), [{ ok: true }, 'merged'])
    assert.deepEqual(await attempt('lost'), [{ ok: false, problem: 'offline' }, undefined])
    // 之后一直连不上，说不准，不能说成没有合
    assert.deepEqual(await attempt('landed', 'offline'), [{ ok: false, problem: 'unsure' }, undefined])
    const { state, merge } = open()
    state.down = 'offline'
    assert.deepEqual([await merge(), state.merges], [{ result: { ok: false, problem: 'offline' } }, 0])
})

test('asking again only looks, and finishes what the first try started', async (t) => {
    muteConsole(t, 'warn')
    const { state, merge } = open()
    assert.deepEqual([(await merge({ check: true })).result, state.merges], [{ ok: false, problem: 'open' }, 0])
    Object.assign(state, { merging: 'landed', afterMerge: () => (state.down = 'offline') })
    assert.deepEqual((await merge()).result, { ok: false, problem: 'unsure' })
    assert.deepEqual((await merge({ check: true })).result, { ok: false, problem: 'unsure' })
    state.down = undefined
    const { result, info, already } = await merge({ check: true })
    assert.deepEqual([result, info?.state, already, state.deleted, state.merges], [{ ok: true }, 'merged', undefined, ['louder'], 1])
})

test('does not take credit when someone else merged it at the same moment', async (t) => {
    muteConsole(t, 'warn')
    const { state, merge } = open()
    state.merging = 'Head branch was modified. Review and try the merge again.'
    state.afterMerge = () => void Object.assign(state.repositories['acme/web']?.nodes[0] ?? {}, { state: 'MERGED', headRefOid: 'theirs', timelineItems: { nodes: [{ actor: { login: 'li' } }] } })
    const { result, info, already } = await merge()
    assert.deepEqual([result, already, info?.head, info?.closedBy, state.deleted], [{ ok: true }, true, 'theirs', 'li', []])
})
