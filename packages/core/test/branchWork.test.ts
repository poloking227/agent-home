import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { findPullRequestOf, openedIn, opensPullRequest, toBranchWork } from '../src/branchWork.ts'
import { TurnChanges } from '../src/turnChanges.ts'
import { info } from './pullRequestHelpers.ts'
import { openWithRemote } from './repositoryHelpers.ts'

/** 做一轮，返回往哪些分支上提交过 */
async function open(t: TestContext) {
    const opened = await openWithRemote(t)
    if (!opened) return undefined
    const changes = new TurnChanges()
    const work = async (doIt: () => unknown, openCommands: string[] = []): Promise<string[]> => {
        const turn = await changes.begin([opened.app])
        await doIt()
        const [events] = await Promise.all([changes.findWork(turn, openCommands), changes.finish(turn, undefined)])
        for (const event of events) assert.equal(event.folder, opened.repository.root)
        return events.flatMap(({ branches }) => branches)
    }
    return { ...opened, work }
}

test('finds the branches a bot committed to, even after it switched back', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { git, write, commit, work } = opened
    assert.deepEqual(await work(() => write('a.txt', 'not committed\n')), [])
    const commitOn = async (branch: string, text: string) => {
        git('checkout', '-b', branch)
        await write('a.txt', text)
        commit(text)
        git('checkout', 'main')
    }
    assert.deepEqual(await work(async () => (await commitOn('one', '1\n'), await commitOn('two', '2\n'))), ['one', 'two'])
    // 只是切换过去看看、新开一个分支不算
    assert.deepEqual(await work(() => (git('checkout', 'one'), git('checkout', '-b', 'three'))), [])
    // 用户提交好的，bot 推送，也是它的事
    assert.deepEqual(await work(() => git('push', 'origin', 'one')), ['one'])
    assert.deepEqual(await work(() => git('push', 'origin', 'one')), [])
    // 早就推送好了，只开了 PR
    assert.deepEqual(await work(() => {}, ['gh pr create']), ['three'])
})

test('does not count commits that were only pulled, or made in another worktree', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, root, git, write, commit, work } = opened
    git('checkout', '-b', 'theirs')
    await write('a.txt', 'theirs\n')
    // 别人昨天提交的
    git('add', '--all')
    execFileSync('git', ['-C', app, 'commit', '-m', 'theirs'], { stdio: 'ignore', env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } })
    git('push', 'origin', 'theirs')
    git('reset', '--hard', 'HEAD~1')
    git('update-ref', '-d', 'refs/remotes/origin/theirs')
    assert.deepEqual(await work(() => git('pull', 'origin', 'theirs')), [])

    const other = path.join(root, 'other')
    git('worktree', 'add', '-b', 'elsewhere', other)
    const commitThere = (): void => void execFileSync('git', ['-C', other, 'commit', '--allow-empty', '-m', 'there'], { stdio: 'ignore' })
    assert.deepEqual(await work(commitThere), [])
    assert.deepEqual(await work(async () => (commitThere(), await write('b.txt', 'mine\n'), commit('mine'))), ['theirs'])
})

test('recognises the command that opens a pull request', () => {
    assert.ok(opensPullRequest('gh pr create --base dev'))
    assert.ok(opensPullRequest("cd web && git push && gh  pr create -t 'x'"))
    assert.ok(!opensPullRequest('gh pr list'))
    assert.ok(!opensPullRequest('echo gh-pr-create'))
    // 有几个仓库时，看命令里写的是哪个
    const roots = ['/code/web', '/code/api']
    assert.deepEqual([...openedIn(roots, ['cd ../api && gh pr create'])], ['/code/api'])
    assert.deepEqual([...openedIn(roots, ['gh pr create'])], ['/code/web'])
    assert.deepEqual([...openedIn(roots, [])], [])
})

test('matches work with the pull request that contains it', () => {
    const first = info({ number: 1, key: 'acme/web#1', createdAt: 100, closedAt: 200, state: 'merged' })
    const second = info({ number: 2, key: 'acme/web#2', createdAt: 300 })
    const fork = info({ number: 3, key: 'acme/web#3', createdAt: 50, fork: true })
    const all = [second, fork, first]
    const find = (at?: number, number?: number) => findPullRequestOf({ folder: '/app', branch: 'louder', ...(at !== undefined && { at }), ...(number !== undefined && { opened: { repository: 'acme/web', number } }) }, all)?.number
    // 那时开着的；还没有开的，之后开的第一个
    assert.deepEqual([find(150), find(50), find(250), find(400)], [1, 1, 2, 2])
    // 不知道是什么时候的，用最新的
    assert.equal(find(), 2)
    assert.equal(find(undefined, 3), 3)
    // 没合并就关掉、又重新开了一个
    assert.equal(findPullRequestOf({ folder: '/app', branch: 'louder', at: 150 }, [{ ...first, state: 'closed' }, second])?.number, 2)
    assert.equal(findPullRequestOf({ folder: '/app', branch: 'louder', at: 150 }, [{ ...first, state: 'closed' }])?.number, 1)
    assert.equal(findPullRequestOf({ folder: '/app', branch: 'other' }, all), undefined)
    assert.deepEqual(toBranchWork({ type: 'git_done', id: '1', folder: '/app', branch: 'louder', did: 'pull_request', url: 'https://github.com/acme/web/pull/42', into: 'main' }), [{ folder: '/app', branch: 'louder', opened: { repository: 'acme/web', number: 42 } }])
    assert.deepEqual(toBranchWork({ type: 'user', text: 'hi' }), [])
    // 合并以后在同一个分支上又开了一个的话，不能算成是这个会话的
    assert.deepEqual(toBranchWork({ type: 'git_done', id: '2', folder: '/app', branch: 'louder', at: 5, did: 'merged', url: 'https://github.com/acme/web/pull/42', into: 'main' }), [])
    assert.deepEqual(toBranchWork({ type: 'git_done', id: '3', folder: '/app', branch: 'louder', at: 6, did: 'switched', into: 'main' }), [])
})
