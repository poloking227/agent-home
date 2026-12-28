import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GithubError, listOpenPullRequests, readPullRequests } from '../src/githubPullRequests.ts'
import { muteConsole } from './helpers.ts'
import { ACTIONS, checkRun, fakeGithub, node, YOU } from './pullRequestHelpers.ts'

const readOne = async (more: Parameters<typeof node>[1]) => {
    const [item] = await readPullRequests(fakeGithub({ 'acme/web': { nodes: [node(7, more)] } }).gh, [{ repository: 'acme/web', numbers: [7], branches: [] }])
    assert.ok(item)
    return item
}

test('says what happened to every check, and does not count a cancelled one as passed', async () => {
    const results = { SUCCESS: 'passed', NEUTRAL: 'skipped', SKIPPED: 'skipped', CANCELLED: 'cancelled', FAILURE: 'failed', TIMED_OUT: 'failed', ACTION_REQUIRED: 'waiting', SOMETHING_NEW: 'failed' }
    const { checks } = await readOne({
        checks: [
            ...Object.keys(results).map((conclusion) => checkRun(conclusion, conclusion)),
            checkRun('now', null),
            checkRun('later', null, { status: 'QUEUED', startedAt: null }),
            { __typename: 'StatusContext', context: 'preview', state: 'PENDING', targetUrl: 'javascript:alert(1)', createdAt: '2026-12-24T10:00:00Z' },
            { __typename: 'StatusContext', context: 'coverage', state: 'ERROR', targetUrl: 'https://example.com/1', createdAt: '2026-12-24T10:00:00Z' },
        ],
    })
    assert.deepEqual(Object.fromEntries(checks.map(({ name, result }) => [name, result])), { ...results, now: 'running', later: 'waiting', preview: 'running', coverage: 'failed' })
    assert.deepEqual(checks[0], { name: 'SUCCESS', result: 'passed', seconds: 90, url: `${ACTIONS}7` })
    // 只放行网页的地址
    assert.deepEqual(checks.filter(({ name }) => name === 'preview' || name === 'coverage').map(({ url }) => url), [undefined, 'https://example.com/1'])
})

test('keeps only the latest run of a check, and tells the ones with the same name apart', async () => {
    const lint = (workflow: string, event = 'pull_request') => ({ checkSuite: { workflowRun: { event, workflow: { name: workflow } } } })
    const { checks } = await readOne({
        checks: [
            checkRun('test', 'SUCCESS', { startedAt: '2026-12-24T11:00:00Z', completedAt: '2026-12-24T11:01:00Z' }),
            checkRun('test', 'FAILURE'),
            checkRun('lint', 'SUCCESS', lint('Web')),
            checkRun('lint', 'FAILURE', lint('API')),
            checkRun('lint', 'SUCCESS', lint('API', 'push')),
        ],
    })
    assert.deepEqual(checks.map(({ name, result }) => [name, result]), [['test', 'passed'], ['Web / lint', 'passed'], ['API / lint (pull_request)', 'failed'], ['API / lint (push)', 'passed']])
})

test('does not mix up checks that only share a name, or call a cut-off list passed', async () => {
    const status = { __typename: 'StatusContext', context: 'build', state: 'FAILURE', targetUrl: null, createdAt: '2026-12-24T09:00:00Z' }
    const app = (slug: string) => ({ checkSuite: { app: { slug }, workflowRun: null } })
    const both = await readOne({ checks: [status, checkRun('build', 'SUCCESS', app('vercel')), checkRun('build', 'CANCELLED', app('netlify')), null] })
    assert.deepEqual(both.checks.map(({ result }) => result), ['failed', 'passed', 'cancelled'])
    // 两个工作流恰好同名
    const workflow = (databaseId: number) => ({ checkSuite: { workflowRun: { event: 'push', workflow: { name: 'CI', databaseId } } } })
    assert.deepEqual((await readOne({ checks: [checkRun('test', 'FAILURE', workflow(1)), checkRun('test', 'SUCCESS', workflow(2))] })).checks.map(({ result }) => result), ['failed', 'passed'])
    for (const [rollup, result] of [['FAILURE', 'failed'], ['PENDING', 'running'], ['SUCCESS', 'passed']] as const) {
        const { checks } = await readOne({ checks: [checkRun('test', 'SUCCESS')], checkCount: 131, rollup })
        assert.deepEqual(checks.at(-1), { name: '130 more', result, url: 'https://github.com/acme/web/pull/7/checks' })
    }
})

test('one line for each reviewer: approvals and requests for changes count more than later comments', async () => {
    const review = (login: string, state: string, bodyText = '') => ({ author: { login }, state, bodyText })
    const { reviews, needsReview, by } = await readOne({
        author: { login: 'li' },
        reviewDecision: 'REVIEW_REQUIRED',
        latestOpinionatedReviews: { nodes: [review('bo', 'APPROVED'), review('cy', 'CHANGES_REQUESTED', ' Two small things. ')] },
        latestReviews: { nodes: [review('bo', 'COMMENTED', 'By the way'), review('di', 'COMMENTED'), review('li', 'COMMENTED', 'Thanks')] },
        reviewRequests: { nodes: [{ requestedReviewer: { login: YOU } }, { requestedReviewer: { name: 'design' } }, { requestedReviewer: null }] },
    })
    assert.deepEqual(reviews, [
        { who: 'bo', said: 'approved' },
        { who: 'cy', said: 'changes', text: 'Two small things.' },
        { who: YOU, you: true, said: 'asked' },
        { who: 'design', said: 'asked' },
        { who: 'di', said: 'commented' },
    ])
    assert.deepEqual([needsReview, by], [true, 'li'])
})

test('reads the unresolved comments, conflicts, and who merged it', async () => {
    const thread = (isResolved: boolean, more: object = {}) => ({ isResolved, path: 'src/a.ts', line: 3, comments: { nodes: [{ author: null, bodyText: 'Trim it.', url: 'https://github.com/acme/web/pull/7#r1' }] }, ...more })
    const open = await readOne({ mergeable: 'CONFLICTING', isDraft: true, threads: [thread(true), thread(false), thread(false, { line: null })] })
    assert.deepEqual([open.conflict, open.draft, open.unresolved, open.state, open.by], [true, true, 2, undefined, undefined])
    assert.deepEqual(open.comments?.map(({ who, line }) => [who, line]), [['ghost', 3], ['ghost', undefined]])
    // 还没算出来的不能说成没有冲突
    assert.equal('conflict' in (await readOne({ mergeable: 'UNKNOWN' })), false)
    const merged = await readOne({ state: 'MERGED', closedAt: '2026-12-24T12:00:00Z' })
    assert.deepEqual([merged.state, merged.closedAt, merged.closedBy], ['merged', Date.UTC(2026, 11, 24, 12), 'li'])
})

test('asks about several repositories at once, by number and by branch', async () => {
    const { gh, state } = fakeGithub({ 'acme/web': { nodes: [node(7), node(8, { headRefName: 'fix/a b' })] }, 'acme/api': { nodes: [node(7)] } })
    const found = await readPullRequests(gh, [{ repository: 'acme/web', numbers: [7, 99], branches: ['fix/a b', 'none'] }, { repository: 'acme/api', numbers: [7], branches: [] }, { repository: 'acme/gone', numbers: [1], branches: [] }])
    assert.deepEqual(found.map(({ key }) => key).sort(), ['acme/api#7', 'acme/web#7', 'acme/web#8'])
    // 分支的名字当作参数传，不写进问题里
    assert.ok(state.asked[0]?.includes('branch0_0=fix/a b'))
    assert.deepEqual(await readPullRequests(gh, [{ repository: 'acme/web', numbers: [], branches: [] }]), [])
    assert.equal(state.asked.length, 1)
})

test('reads a hundred at most, and yours even when they are further back', async (t) => {
    const nodes = Array.from({ length: 130 }, (_, index) => node(index + 1, { author: { login: index === 120 ? YOU : 'li' } }))
    const { gh, state } = fakeGithub({ 'acme/web': { nodes } })
    const { items, more } = await listOpenPullRequests(gh, 'acme/web')
    assert.deepEqual([items.length, new Set(items.map(({ key }) => key)).size, more], [101, 101, 29])
    assert.deepEqual(items.filter(({ by }) => by === undefined).map(({ number }) => number), [121])
    assert.deepEqual(state.asked.map((args) => args.filter((arg) => /^(after|first)=/.test(arg))), [['first=true'], ['first=false', 'after=25'], ['first=false', 'after=50'], ['first=false', 'after=75']])

    // 后面的一页超时了，前面的还在
    muteConsole(t, 'warn')
    const partly = await listOpenPullRequests(async (args, timeout) => (args.includes('after=50') ? { code: 1, stdout: '', stderr: 'unexpected end of JSON input', output: '' } : gh(args, timeout)), 'acme/web')
    assert.deepEqual([partly.items.length, partly.more], [51, 79])
})

test('says why a list could not be read', async () => {
    const { gh, state } = fakeGithub({ 'acme/web': { nodes: [node(7), node(8, { state: 'MERGED' })], total: 120 }, 'me/web': { nodes: [], parent: 'acme/web' } })
    const { items, more } = await listOpenPullRequests(gh, 'acme/web')
    assert.deepEqual([items.map(({ number }) => number), more], [[7], 119])
    // GitHub 自己出错时不能当成没有权限
    state.repositories['acme/web'] = { nodes: [], broken: true }
    await assert.rejects(listOpenPullRequests(gh, 'acme/web'), (error) => error instanceof GithubError && error.problem === 'failed')
    assert.equal((await listOpenPullRequests(gh, 'me/web')).parent, 'acme/web')
    assert.equal((await listOpenPullRequests(gh, 'acme/secret')).denied, true)
    for (const [down, problem] of [['offline', 'failed'], ['signed-out', 'signed-out'], ['no-gh', 'no-gh']] as const) {
        state.down = down
        await assert.rejects(listOpenPullRequests(gh, 'acme/web'), (error) => error instanceof GithubError && error.problem === problem)
    }
    // 超时也算没读到
    await assert.rejects(listOpenPullRequests(() => Promise.reject(new Error('gh did not finish')), 'acme/web'), (error) => error instanceof GithubError && error.problem === 'failed')
    await assert.rejects(listOpenPullRequests(() => Promise.reject(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })), 'acme/web'), (error) => error instanceof GithubError && error.problem === 'no-gh')
    // token 被收回了
    await assert.rejects(listOpenPullRequests(async () => ({ code: 1, stdout: '{"message":"Bad credentials"}', stderr: 'gh: Bad credentials (HTTP 401)', output: '' }), 'acme/web'), (error) => error instanceof GithubError && error.problem === 'signed-out')
})
