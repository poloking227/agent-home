import assert from 'node:assert/strict'
import { readFile, rm, stat, utimes } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { toFreeBranchName } from '../src/gitCommit.ts'
import { describeUncommitted } from '../src/repositoryState.ts'
import { muteConsole } from './helpers.ts'
import { openWithRemote } from './repositoryHelpers.ts'

const SKIP_STOP = process.platform === 'win32' && 'a running check cannot be stopped on Windows'

test('commits only the chosen files, with new, changed and deleted ones', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { write, app, ask, state, commitChosen } = opened
    await write('a.txt', 'one\nTWO\n')
    await rm(path.join(app, 'b.txt'))
    await write('src/new.txt', 'new\n')
    await write('mine.txt', 'not this one\n')
    assert.deepEqual((await state()).files, [
        { path: 'a.txt', lines: { added: 1, removed: 1 } },
        { path: 'b.txt', kind: 'deleted', lines: { added: 0, removed: 1 } },
        { path: 'mine.txt', kind: 'new', lines: { added: 1, removed: 0 } },
        { path: 'src/new.txt', kind: 'new', lines: { added: 1, removed: 0 } },
    ])

    const { result, done } = await commitChosen({ files: ['a.txt', 'b.txt', 'src/new.txt'], message: 'Say it louder\n\n# Why\nIt was too quiet.' })
    assert.deepEqual(result, { ok: true, branch: 'main' })
    assert.deepEqual(done, { branch: 'main', commit: ask('rev-parse', 'HEAD') })
    // # 开头的行是正文，不是 git 的注释
    assert.equal(ask('log', '-1', '--format=%B'), 'Say it louder\n\n# Why\nIt was too quiet.')
    assert.deepEqual(ask('show', '--name-status', '--format=', 'HEAD').split(/\s+/), ['M', 'a.txt', 'D', 'b.txt', 'A', 'src/new.txt'])
    const after = await state()
    assert.deepEqual(after.files.map(({ path: file }) => file), ['mine.txt'])
    assert.equal(after.ahead, 1)
})

test('a renamed file is committed as a whole, and names with brackets are not patterns', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { app, write, state, commitChosen, ask } = opened
    await rm(path.join(app, 'a.txt'))
    await write('moved.txt', 'one\ntwo\n')
    await write('pages/[id].txt', 'page\n')
    await write('pages/i.txt', 'other\n')
    const renamed = (await state()).files.find(({ path: file }) => file === 'moved.txt')
    assert.deepEqual(renamed, { path: 'moved.txt', from: 'a.txt', lines: { added: 0, removed: 0 } })
    assert.deepEqual((await commitChosen({ files: ['moved.txt', 'pages/[id].txt'] })).result, { ok: true, branch: opened.ask('symbolic-ref', '--short', 'HEAD') })
    assert.deepEqual(ask('show', '--name-status', '--format=', '-M', 'HEAD').split(/\s+/), ['R100', 'a.txt', 'moved.txt', 'A', 'pages/[id].txt'])
    assert.deepEqual((await state()).files.map(({ path: file }) => file), ['pages/i.txt'])
})

test('files moved or removed with Git itself are committed too', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, commitChosen, ask, write } = opened
    git('mv', 'a.txt', 'c.txt')
    git('rm', '-q', 'b.txt')
    assert.deepEqual((await commitChosen({ files: ['c.txt'] })).result, { ok: true, branch: 'main' })
    assert.deepEqual(ask('show', '--name-status', '--format=', '-M', 'HEAD').split(/\s+/), ['R100', 'a.txt', 'c.txt'])
    assert.equal(ask('status', '--porcelain'), 'D  b.txt')
    assert.deepEqual((await commitChosen({ files: ['b.txt'] })).result, { ok: true, branch: 'main' })
    assert.equal(ask('status', '--porcelain'), '')
    await write('a.txt', 'back\n')
    assert.deepEqual((await commitChosen({ files: ['a.txt'] })).result, { ok: true, branch: 'main' })
})

test('when a file became a folder, nothing inside is committed or shown unless it was chosen', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { app, git, write, commitChosen, ask, state, repository } = opened
    await rm(path.join(app, 'b.txt'))
    await write('b.txt/.env', 'KEY=hunter2\n')
    await write('b.txt/notes.txt', 'mine\n')
    const { files } = await state()
    assert.equal(await describeUncommitted(repository, files, ['b.txt'], AbortSignal.timeout(10_000)), '')
    // 另外还暂存了别的文件
    await write('a.txt', 'staged\n')
    git('add', 'a.txt')
    assert.deepEqual((await commitChosen({ files: ['b.txt'] })).result, { ok: true, branch: 'main' })
    assert.deepEqual(ask('show', '--name-status', '--format=', 'HEAD').split(/\s+/), ['D', 'b.txt'])
    assert.equal(ask('diff', '--cached', '--name-only'), 'a.txt')
    git('reset', '-q', '--soft', 'HEAD~1')
    assert.deepEqual((await commitChosen({ files: ['b.txt', 'b.txt/notes.txt'] })).result, { ok: true, branch: 'main' })
    assert.deepEqual(ask('show', '--name-status', '--format=', 'HEAD').split(/\s+/), ['D', 'b.txt', 'A', 'b.txt/notes.txt'])
    // 反过来，文件夹变成了文件
    await rm(path.join(app, 'b.txt'), { recursive: true })
    await write('b.txt', 'a file again\n')
    assert.deepEqual((await commitChosen({ files: ['b.txt', 'b.txt/notes.txt'] })).result, { ok: true, branch: 'main' })
    assert.equal(ask('show', 'HEAD:b.txt'), 'a file again')
})

test('stopping after the commit was made still counts as committed', { skip: SKIP_STOP }, async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { write, hook, commitChosen, ask, app } = opened
    await write('a.txt', 'changed\n')
    await hook('post-commit', 'echo started > hook-started; sleep 30')
    const stop = new AbortController()
    const committing = commitChosen({ files: ['a.txt'], newBranch: 'done' }, stop.signal)
    while (!(await readFile(path.join(app, 'hook-started')).then(() => true, () => false))) await new Promise((resolve) => setTimeout(resolve, 20))
    stop.abort()
    const { result, done } = await committing
    assert.deepEqual(result, { ok: true, branch: 'done' })
    assert.equal(done?.commit, ask('rev-parse', 'done'))
})

test('files the user staged but did not choose stay staged and are not committed', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, commitChosen, ask } = opened
    await write('b.txt', 'staged\n')
    git('add', 'b.txt')
    await write('new.txt', 'new\n')
    assert.deepEqual((await commitChosen({ files: ['new.txt'] })).result, { ok: true, branch: opened.ask('symbolic-ref', '--short', 'HEAD') })
    assert.equal(ask('show', '--name-only', '--format=', 'HEAD'), 'new.txt')
    assert.equal(ask('diff', '--cached', '--name-only'), 'b.txt')
})

test('commits on a new branch and leaves the old one alone', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { write, commitChosen, ask, state, read } = opened
    await write('a.txt', 'changed\n')
    await write('b.txt', 'left out\n')
    const { result, done } = await commitChosen({ files: ['a.txt'], newBranch: 'feat/louder' })
    assert.deepEqual(result, { ok: true, branch: 'feat/louder' })
    assert.equal(done?.branch, 'feat/louder')
    assert.equal(ask('log', '-1', '--format=%s', 'main'), 'first')
    // 没选的跟着留在文件夹里
    assert.equal(await read('b.txt'), 'left out\n')
    const { branch, shared, ahead, pushed } = await state()
    assert.deepEqual({ branch, shared, ahead, pushed }, { branch: 'feat/louder', shared: undefined, ahead: 1, pushed: undefined })
})

test('when a check fails, nothing is committed and the branch and the index are as before', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, hook, commitChosen, ask, app } = opened
    await write('b.txt', 'staged\n')
    git('add', 'b.txt')
    await write('a.txt', 'changed\n')
    await write('new.txt', 'new\n')
    await hook('pre-commit', 'echo "lint: 1 problem"; exit 1')
    const before = [ask('status', '--porcelain'), ask('rev-parse', 'HEAD')]
    const index = await readFile(path.join(app, '.git', 'index'))
    const { result, done } = await commitChosen({ files: ['a.txt', 'new.txt'], newBranch: 'louder' })
    assert.deepEqual(result, { ok: false, problem: 'hook', output: 'lint: 1 problem' })
    assert.equal(done, undefined)
    assert.deepEqual([ask('status', '--porcelain'), ask('rev-parse', 'HEAD')], before)
    assert.deepEqual(await readFile(path.join(app, '.git', 'index')), index)
    assert.equal(ask('symbolic-ref', '--short', 'HEAD'), 'main')
    assert.equal(ask('branch', '--format=%(refname:short)'), 'main')
})

test('after a failed commit, Git still sees what changed in the other files', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, hook, commitChosen, ask, app } = opened
    // git 只比较时间的秒和大小。同一秒里改的、大小又没变的，它靠 index 的修改时间知道要重新读一遍内容
    git('config', 'core.trustctime', 'false')
    const file = path.join(app, 'b.txt')
    const { mtime } = await stat(file)
    await write('b.txt', 'c\n')
    await utimes(file, mtime, mtime)
    await utimes(path.join(app, '.git', 'index'), mtime, mtime)
    await write('a.txt', 'changed\n')
    await hook('pre-commit', 'exit 1')
    assert.equal((await commitChosen({ files: ['a.txt'] })).result.ok, false)
    assert.deepEqual(ask('diff', '--name-only').split('\n'), ['a.txt', 'b.txt'])
})

test('a check sees the chosen files staged and can add its own fixes', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { write, hook, commitChosen, ask, state } = opened
    await write('a.txt', 'changed\n')
    // lint-staged 就是这样做的
    await hook('pre-commit', 'test "$(git diff --cached --name-only)" = a.txt || exit 1; echo formatted > a.txt; git add a.txt')
    assert.deepEqual((await commitChosen({ files: ['a.txt'] })).result, { ok: true, branch: opened.ask('symbolic-ref', '--short', 'HEAD') })
    assert.equal(ask('show', 'HEAD:a.txt'), 'formatted')
    assert.deepEqual((await state()).files, [])
})

test('stopping a commit takes everything back', { skip: SKIP_STOP }, async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { write, hook, commitChosen, ask, app } = opened
    await write('a.txt', 'changed\n')
    await hook('pre-commit', 'echo started > hook-started; sleep 30')
    const stop = new AbortController()
    const committing = commitChosen({ files: ['a.txt'], newBranch: 'slow' }, stop.signal)
    // 等检查真的开始了再停
    while (!(await readFile(path.join(app, 'hook-started')).then(() => true, () => false))) await new Promise((resolve) => setTimeout(resolve, 20))
    stop.abort()
    assert.deepEqual((await committing).result, { ok: false, problem: 'stopped' })
    assert.equal(ask('symbolic-ref', '--short', 'HEAD'), 'main')
    assert.equal(ask('log', '-1', '--format=%s'), 'first')
    assert.equal(ask('branch', '--format=%(refname:short)'), 'main')
    await assert.rejects(readFile(path.join(app, '.git', 'index.lock')))
    // 之后还能照常提交
    await rm(path.join(app, '.git', 'hooks', 'pre-commit'))
    assert.deepEqual((await commitChosen({ files: ['a.txt'] })).result, { ok: true, branch: opened.ask('symbolic-ref', '--short', 'HEAD') })
})

test('a check that puts other changes away can put them back when it is stopped', { skip: SKIP_STOP }, async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { write, hook, commitChosen, app, read } = opened
    await write('a.txt', 'changed\n')
    await write('b.txt', 'mine, not chosen\n')
    // pre-commit 就是这样做的：先把没暂存的改动存起来、还原文件，检查完或者被打断时再放回去
    await hook('pre-commit', "git diff > .git/away; git checkout -q -- b.txt; trap 'sleep 0.3; git apply .git/away; exit 1' INT; echo started > .git/started; sleep 30 & wait")
    const stop = new AbortController()
    const committing = commitChosen({ files: ['a.txt'] }, stop.signal)
    while (!(await readFile(path.join(app, '.git', 'started')).then(() => true, () => false))) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(await read('b.txt'), 'b\n')
    stop.abort()
    assert.deepEqual((await committing).result, { ok: false, problem: 'stopped' })
    assert.equal(await read('b.txt'), 'mine, not chosen\n')
})

test('renaming only the case of a name leaves one file', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, commitChosen, ask, write } = opened
    git('mv', 'a.txt', 'A.txt')
    await write('b.txt', 'staged\n')
    git('add', 'b.txt')
    assert.deepEqual((await commitChosen({ files: ['A.txt'] })).result, { ok: true, branch: 'main' })
    assert.deepEqual(ask('ls-tree', '--name-only', 'HEAD').split('\n'), ['A.txt', 'b.txt'])
    assert.equal(ask('status', '--porcelain'), 'M  b.txt')
})

test('a staged submodule that Git was told to hide is not committed along', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, commitChosen, ask, write } = opened
    git('update-index', '--add', '--cacheinfo', `160000,${ask('rev-parse', 'HEAD')},lib`)
    git('config', 'diff.ignoreSubmodules', 'all')
    await write('a.txt', 'changed\n')
    assert.deepEqual((await commitChosen({ files: ['a.txt'] })).result, { ok: true, branch: 'main' })
    assert.equal(ask('show', '--name-only', '--format=', '--ignore-submodules=none', 'HEAD'), 'a.txt')
    assert.equal(ask('ls-files', 'lib'), 'lib')
})

test('conflicts left by a stash are not committed', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, commitChosen, state, write } = opened
    await write('a.txt', 'stashed\n')
    git('stash')
    await write('a.txt', 'newer\n')
    git('commit', '-qam', 'newer')
    assert.throws(() => git('stash', 'pop'))
    assert.equal((await state()).blocked, 'merging')
    assert.deepEqual((await commitChosen({ files: ['a.txt'] })).result, { ok: false, problem: 'merging' })
})

test('does not commit when things are not what the user saw', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, commitChosen, ask } = opened
    await write('a.txt', 'changed\n')
    assert.deepEqual((await commitChosen({ files: ['a.txt', 'gone.txt'] })).result, { ok: false, problem: 'changed' })
    assert.deepEqual((await commitChosen({ files: [] })).result, { ok: false, problem: 'changed' })
    assert.deepEqual((await commitChosen({ files: ['a.txt'], onBranch: 'other' })).result, { ok: false, problem: 'changed' })
    git('branch', 'feat/one')
    for (const [newBranch, problem] of [['main', 'taken'], ['feat', 'taken'], ['Feat/One', 'taken'], ['has space', 'badName'], ['-d', 'badName']] as const)
        assert.deepEqual((await commitChosen({ files: ['a.txt'], newBranch })).result, { ok: false, problem }, newBranch)
    assert.equal(ask('log', '-1', '--format=%s'), 'first')
})

test('explains a missing name and a merge that is not finished', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, commitChosen, state } = opened
    await write('a.txt', 'changed\n')
    git('config', 'user.useConfigOnly', 'true')
    git('config', 'user.email', '')
    git('config', 'user.name', '')
    const { result } = await commitChosen({ files: ['a.txt'] })
    assert.equal(!result.ok && result.problem, 'name')
    git('config', '--unset', 'user.email')
    git('config', '--unset', 'user.name')

    git('stash')
    git('checkout', '-b', 'other')
    await write('a.txt', 'theirs\n')
    git('commit', '-am', 'theirs')
    git('checkout', 'main')
    await write('a.txt', 'ours\n')
    git('commit', '-am', 'ours')
    assert.throws(() => git('merge', 'other'))
    assert.equal((await state()).blocked, 'merging')
    assert.deepEqual((await commitChosen({ files: ['a.txt'] })).result, { ok: false, problem: 'merging' })
})

test('the first commit of a repository works', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, commitChosen, ask, state } = opened
    git('checkout', '--orphan', 'fresh')
    git('rm', '-r', '--cached', '.')
    assert.deepEqual((await state()).files.map(({ path: file, kind }) => [file, kind]), [['a.txt', 'new'], ['b.txt', 'new']])
    assert.deepEqual((await commitChosen({ files: ['a.txt'] })).result, { ok: true, branch: opened.ask('symbolic-ref', '--short', 'HEAD') })
    assert.equal(ask('show', '--name-only', '--format=', 'HEAD'), 'a.txt')
})

test('a branch name from the agent is cleaned up and never one that exists', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, repository } = opened
    git('branch', 'feat/louder')
    const name = (text: string): Promise<string> => toFreeBranchName(repository, text, AbortSignal.timeout(5_000))
    assert.equal(await name('feat/louder'), 'feat/louder-2')
    assert.equal(await name('  Fix: The Total!! '), 'fix-the-total')
    assert.equal(await name('../../etc'), 'etc')
    assert.equal(await name('修复合计'), 'changes')
    assert.equal(await name('main'), 'main-2')
})

test('files that may hold secrets are marked', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    muteConsole(t, 'warn')
    const { write, state, git } = opened
    for (const file of ['.env', 'app/.env.local', '.env.example', 'server.pem', 'environment.ts']) await write(file, `for ${file}\n`)
    git('add', '--force', '.env')
    git('commit', '-qm', 'oops')
    git('mv', '.env', 'settings.txt')
    assert.deepEqual((await state()).files.filter(({ secret }) => secret).map(({ path: file }) => file), ['app/.env.local', 'server.pem', 'settings.txt'])
})
