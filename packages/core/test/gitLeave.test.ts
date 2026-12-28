import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { findFetchRemote, leavePullRequestBranch, readPullRequestFolder } from '../src/gitLeave.ts'
import { muteConsole, putFiles } from './helpers.ts'
import { openWithRemote } from './repositoryHelpers.ts'

const readText = (folder: string, file: string): Promise<string> => readFile(path.join(folder, file), 'utf8')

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
        leave: (more: Partial<typeof pr> = {}) => leavePullRequestBranch(repository, { ...pr, ...more }, { searchPath: process.env.PATH ?? '', remote: 'origin' }),
        read: () => readPullRequestFolder(repository, pr, process.env.PATH ?? ''),
        where: () => ask('branch', '--show-current'),
        branches: () => ask('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
    }
}

test('goes back to the branch it was merged into, updates it, and deletes the old one', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { read, leave, where, branches, ask, merged, app } = opened
    assert.deepEqual(await read(), { folder: app, files: 0, own: 0, ahead: 0 })
    assert.deepEqual(await leave(), { ok: true })
    assert.deepEqual([where(), branches(), ask('rev-parse', 'HEAD')], ['main', ['main'], merged])
    assert.throws(() => ask('config', '--get', 'branch.louder.merge'))
    // 已经没有那个分支了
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
    const { leave, where, branches, git, ask, merged } = opened
    git('config', 'remote.origin.uploadpack', "echo 'ssh: Could not resolve hostname github.com' >&2; exit 255; :")
    const result = await leave()
    assert.ok(!result.ok && result.switched && result.problem === 'offline')
    assert.deepEqual([where(), branches()], ['main', ['louder', 'main']])
    // 没有权限不是连不上，要看 git 的原话
    git('config', 'remote.origin.uploadpack', "echo 'git@github.com: Permission denied (publickey).' >&2; exit 255; :")
    const refused = await leave()
    assert.ok(!refused.ok && refused.switched && refused.problem === 'failed' && /publickey/.test(refused.output ?? ''))
    git('config', '--unset', 'remote.origin.uploadpack')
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
    // 目标分支在 GitHub 上已经没有了，这里还有一份旧的，也不切过去
    there('push', '-q', 'origin', `${merged}:refs/heads/again`)
    git('fetch', '-q')
    git('checkout', '-q', '-b', 'gone')
    git('checkout', '-q', 'again')
    assert.deepEqual(await leave({ branch: 'again', into: 'gone' }), { ok: false, switched: false, problem: 'gone' })
    await writeFile(path.join(opened.app, '.git', 'index.lock'), '')
    const result = await leave({ branch: 'again' })
    assert.ok(!result.ok && !result.switched && result.problem === 'failed' && /index\.lock/.test(result.output ?? ''))
    assert.equal(where(), 'again')
})

test('never overwrites or removes files that Git ignores', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { leave, where, read, write, there, root, app, branches } = opened
    // 有人刚在 main 上加了一个文件，用户自己也有一个同名的，只是在这台电脑上忽略了
    await writeFile(path.join(root, 'site', 'NOTES.md'), 'team\n')
    there('add', 'NOTES.md')
    there('commit', '-m', 'notes')
    there('push', '-q', 'origin', 'main')
    await writeFile(path.join(app, '.git', 'info', 'exclude'), 'NOTES.md\n')
    await write('NOTES.md', 'mine\n')
    assert.equal(opened.ask('status', '--porcelain'), '')
    const result = await leave()
    assert.ok(!result.ok && !result.switched && result.problem === 'failed' && /NOTES\.md/.test(result.output ?? ''))
    assert.deepEqual([where(), (await read())?.files, branches()], ['louder', 0, ['louder', 'main']])
    assert.equal(await readText(app, 'NOTES.md'), 'mine\n')
})

test('does not go through an older version that still had a file which is ignored now', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { app, git, commit, ask, repository, write } = opened
    await putFiles(app, { 'config.json': 'shared' })
    commit('config')
    git('push', '-q', 'origin', 'main')
    git('checkout', '-q', '-b', 'untrack')
    git('rm', '-q', '--cached', 'config.json')
    await putFiles(app, { '.gitignore': 'config.json' })
    commit('stop tracking it')
    git('push', '-q', '-u', 'origin', 'untrack', 'untrack:main')
    await write('config.json', 'my secret')
    // 这里的 main 还是旧的，里面跟踪着 config.json
    const pr = { number: 7, branch: 'untrack', into: 'main', head: ask('rev-parse', 'HEAD') }
    git('update-ref', 'refs/remotes/origin/main', 'main')
    assert.deepEqual(await leavePullRequestBranch(repository, pr, { searchPath: process.env.PATH ?? '', remote: 'origin' }), { ok: true })
    assert.deepEqual([ask('branch', '--show-current'), await readText(app, 'config.json')], ['main', 'my secret'])
})

test('looks again after a slow update, before it touches anything', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { leave, where, git, app, root, ask, remote } = opened
    const during = (command: string) => git('config', 'remote.origin.uploadpack', `${command}; git-upload-pack`)
    const here = app.replaceAll('\\', '/')
    during(`echo x > '${here}/new.txt'`)
    assert.deepEqual(await leave(), { ok: false, switched: false, problem: 'changed' })
    assert.equal(where(), 'louder')
    await rm(path.join(app, 'new.txt'))
    // 上次切过去了，这次更新的时候用户又去了别的分支
    git('config', '--unset', 'remote.origin.uploadpack')
    git('remote', 'set-url', 'origin', path.join(root, 'missing'))
    await leave()
    git('remote', 'set-url', 'origin', remote)
    git('branch', 'other')
    const before = ask('rev-parse', 'other')
    during(`env -u GIT_DIR git -C '${here}' checkout -q other`)
    assert.deepEqual(await leave(), { ok: false, switched: false, problem: 'changed' })
    assert.deepEqual([where(), ask('rev-parse', 'other')], ['other', before])
})

test('knows about commits on the branch while the folder is on another one, and sees files the way the user does', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { read, git, app, ask } = opened
    git('commit', '--allow-empty', '-m', 'not pushed')
    git('checkout', '-q', 'main')
    assert.deepEqual(await read(), { folder: app, away: true, files: 0, own: 1, ahead: 1 })
    git('checkout', '-q', 'louder')
    // 和 Git LFS 一样：文件夹里的和存进去的不一样，要经过转换。没有用用户的设定的话，看起来像是改过
    git('config', 'filter.lfs.clean', 'tr a-z A-Z')
    git('config', 'filter.lfs.smudge', 'tr A-Z a-z')
    await putFiles(app, { '.gitattributes': '*.big filter=lfs\n', 'x.big': 'large\n' })
    opened.commit('lfs')
    await utimes(path.join(app, 'x.big'), new Date(1), new Date(1))
    assert.equal((await read())?.files, 0)
    assert.equal(ask('show', 'HEAD:x.big'), 'LARGE')
})

test('works in a clone of just that branch, and when a hook fails after switching', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { leave, where, branches, git, hook } = opened
    git('branch', '-q', '-D', 'main')
    git('config', 'remote.origin.fetch', '+refs/heads/louder:refs/remotes/origin/louder')
    await hook('post-checkout', 'exit 1')
    assert.deepEqual(await leave(), { ok: true })
    assert.deepEqual([where(), branches()], ['main', ['main']])
})

test('updates from the repository of the pull request, not from a fork', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, repository } = opened
    git('remote', 'set-url', 'origin', 'git@github.com:ann/web.git')
    git('remote', 'set-url', '--push', 'origin', 'git@github.com:acme/web.git')
    assert.equal(await findFetchRemote(repository, 'acme/web'), undefined)
    git('remote', 'add', 'upstream', 'https://github.com/Acme/web.git')
    assert.equal(await findFetchRemote(repository, 'acme/web'), 'upstream')
    assert.equal(await findFetchRemote(repository, 'ann/web'), 'origin')
})

test('leaves the other branch alone while another worktree is rebasing it', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { leave, where, git, ask, root } = opened
    assert.equal(ask('config', '--get', 'branch.main.merge'), 'refs/heads/main')
    const other = path.join(root, 'other')
    git('checkout', '-q', '-b', 'elsewhere', 'main')
    git('commit', '--allow-empty', '-m', 'base')
    git('checkout', '-q', 'louder')
    git('worktree', 'add', '-q', other, 'main')
    const main = ask('rev-parse', 'main')
    // 停在一半：第一步就失败
    assert.throws(() => execFileSync('git', ['-C', other, 'rebase', '--exec', 'false', '--root'], { stdio: 'ignore' }))
    const result = await leave()
    assert.ok(!result.ok && !result.switched)
    assert.deepEqual([where(), ask('rev-parse', 'main')], ['louder', main])
    execFileSync('git', ['-C', other, 'rebase', '--abort'], { stdio: 'ignore' })
    git('worktree', 'remove', '--force', other)
    // 挪动以后，记着的上游还在
    assert.deepEqual(await leave(), { ok: true })
    assert.equal(ask('config', '--get', 'branch.main.merge'), 'refs/heads/main')
})
