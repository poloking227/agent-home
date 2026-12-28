import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { leavePullRequestBranch, readPullRequestFolder } from '../src/gitLeave.ts'
import { muteConsole, putFiles } from './helpers.ts'
import { openWithRemote } from './repositoryHelpers.ts'

/** 停在 louder 上，它的 PR 已经在 GitHub 上压成一个提交合进了 main，这台电脑上的 main 还是旧的 */
async function open(t: TestContext) {
    const opened = await openWithRemote(t)
    if (!opened) return undefined
    const { app, root, git, commit, ask, repository, remote } = opened
    git('checkout', '-q', '-b', 'louder')
    await putFiles(app, { 'a.txt': 'ONE\ntwo\n' })
    commit('louder')
    git('push', '-q', '-u', 'origin', 'louder')
    const head = ask('rev-parse', 'HEAD')
    // 相当于 GitHub：在另一个文件夹里合并、推送
    const site = path.join(root, 'site')
    const there = (...args: string[]): string => execFileSync('git', ['-C', site, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    execFileSync('git', ['clone', '-q', remote, site], { stdio: 'ignore' })
    there('merge', '--squash', 'origin/louder')
    there('commit', '-m', 'Louder (#7)')
    there('push', '-q', 'origin', 'main')
    there('push', '-q', 'origin', `${head}:refs/pull/7/head`)
    const pr = { number: 7, branch: 'louder', into: 'main', head }
    return {
        ...opened,
        there,
        pr,
        merged: there('rev-parse', 'HEAD'),
        leave: (more: Partial<typeof pr> = {}) => leavePullRequestBranch(repository, { ...pr, ...more }, process.env.PATH ?? ''),
        read: () => readPullRequestFolder(repository, pr),
        where: () => ask('branch', '--show-current'),
        branches: () => ask('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
    }
}

test('goes back to the branch it was merged into, updates it, and deletes the old one', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { read, leave, where, branches, ask, merged, app } = opened
    assert.deepEqual(await read(), { folder: app, files: 0, own: 0 })
    assert.deepEqual(await leave(), { ok: true })
    assert.deepEqual([where(), branches(), ask('rev-parse', 'HEAD')], ['main', ['main'], merged])
    assert.throws(() => ask('config', '--get', 'branch.louder.merge'))
    // 已经不在那个分支上了
    assert.equal(await read(), undefined)
})

test('does nothing while there are uncommitted files, or the other branch is open elsewhere', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { read, leave, where, branches, git, app, root, write, ask } = opened
    await write('new.txt', 'x')
    git('mv', 'b.txt', 'c.txt')
    assert.equal((await read())?.files, 2)
    assert.deepEqual(await leave(), { ok: false, switched: false, problem: 'changed' })
    git('mv', 'c.txt', 'b.txt')
    await rm(path.join(app, 'new.txt'))
    const other = path.join(root, 'other')
    git('worktree', 'add', '-q', other, 'main')
    const { elsewhere } = (await read()) ?? {}
    assert.equal(elsewhere && (await realpath(elsewhere)), other)
    assert.deepEqual(await leave(), { ok: false, switched: false, problem: 'changed' })
    git('worktree', 'remove', other)
    // 合并到一半
    await writeFile(path.join(app, '.git', 'MERGE_HEAD'), ask('rev-parse', 'HEAD'))
    assert.equal((await read())?.blocked, 'merging')
    assert.deepEqual(await leave(), { ok: false, switched: false, problem: 'changed' })
    assert.deepEqual([where(), branches()], ['louder', ['louder', 'main']])
})

test('keeps the old branch when it has commits that are not in the pull request', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { read, leave, where, branches, commit, write, ask, merged } = opened
    await write('later.txt', 'x')
    commit('later')
    assert.equal((await read())?.own, 1)
    assert.deepEqual(await leave(), { ok: true, kept: true })
    assert.deepEqual([where(), branches(), ask('rev-parse', 'HEAD')], ['main', ['louder', 'main'], merged])
})

test('deletes it when someone else pushed the last commits, and keeps it when that cannot be told', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { read, leave, branches, there, git } = opened
    // PR 最后的提交是别人推的，这台电脑上还没有
    there('checkout', '-q', 'origin/louder')
    there('commit', '--allow-empty', '-m', 'from someone else')
    const head = there('rev-parse', 'HEAD')
    const unknown = { head: 'f'.repeat(40) }
    assert.deepEqual(await leave(unknown), { ok: true, kept: true })
    git('checkout', '-q', 'louder')
    there('push', '-q', '--force', 'origin', `${head}:refs/pull/7/head`)
    assert.equal((await read())?.own, 0)
    assert.deepEqual(await leave({ head }), { ok: true })
    assert.deepEqual(branches(), ['main'])
})

test('says how far it got when GitHub cannot be reached, and can go on later', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { leave, where, branches, git, remote, ask, merged } = opened
    git('remote', 'set-url', 'origin', path.join(remote, 'missing'))
    const result = await leave()
    assert.ok(!result.ok && result.switched && result.problem === 'offline')
    assert.deepEqual([where(), branches()], ['main', ['louder', 'main']])
    git('remote', 'set-url', 'origin', remote)
    assert.deepEqual(await leave(), { ok: true })
    assert.deepEqual([branches(), ask('rev-parse', 'HEAD')], [['main'], merged])
})

test('never overwrites commits on the other branch that were not pushed', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { leave, where, branches, git, ask } = opened
    git('checkout', '-q', 'main')
    git('commit', '--allow-empty', '-m', 'mine')
    const mine = ask('rev-parse', 'HEAD')
    git('checkout', '-q', 'louder')
    assert.deepEqual(await leave(), { ok: false, switched: true, problem: 'diverged' })
    assert.deepEqual([where(), ask('rev-parse', 'HEAD'), branches()], ['main', mine, ['louder', 'main']])
})

test('makes the other branch when this computer does not have it yet, and says when Git refuses', async (t) => {
    const opened = await open(t)
    if (!opened) return
    muteConsole(t, 'error')
    const { leave, where, branches, git, ask, merged, there } = opened
    git('branch', '-q', '-D', 'main')
    assert.deepEqual(await leave(), { ok: true })
    assert.deepEqual([where(), branches(), ask('rev-parse', 'HEAD'), ask('config', '--get', 'branch.main.merge')], ['main', ['main'], merged, 'refs/heads/main'])
    // 目标分支在 GitHub 上也没有
    there('push', '-q', 'origin', `${merged}:refs/heads/again`)
    git('fetch', '-q')
    git('checkout', '-q', 'again')
    const result = await leave({ branch: 'again', into: 'gone' })
    assert.ok(!result.ok && !result.switched && result.problem === 'failed' && result.output)
    assert.equal(where(), 'again')
})
