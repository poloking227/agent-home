import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { findPushProblem, pushBranch, withoutPassword } from '../src/gitPush.ts'
import { comparePullRequest, createPullRequest, describeBranch, findPullRequest } from '../src/pullRequest.ts'
import { findNewPullRequestLink, newPullRequestPage, parseRemote, siteName, siteWord } from '../src/remote.ts'
import { setEnv } from './gitHelpers.ts'
import { openWithRemote, type Opened } from './repositoryHelpers.ts'

const push = async ({ repository, ask }: Opened, branch = ask('symbolic-ref', '--short', 'HEAD')) => pushBranch(repository, branch, process.env.PATH ?? '')

test('pushes a new branch and remembers where it went', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, commitChosen, state, ask } = opened
    // 从 origin/main 拉出来的分支，git 记的上游是 main
    git('checkout', '-b', 'louder', '--track', 'origin/main')
    await write('a.txt', 'changed\n')
    await commitChosen({ files: ['a.txt'] })
    assert.equal((await state()).ahead, 1)
    // 用户看到的是另一个分支时不推送
    assert.deepEqual(await push(opened, 'main'), { result: { ok: false, problem: 'moved' } })
    const { result, done } = await push(opened)
    assert.deepEqual([result, done?.info.target, done?.link], [{ ok: true }, 'louder', undefined])
    // 推到了同名的分支，没有直接推到 main 上
    assert.equal(ask('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], ask('rev-parse', 'main'))
    assert.equal(ask('ls-remote', 'origin', 'refs/heads/louder').split('\t')[0], ask('rev-parse', 'HEAD'))
    assert.equal(ask('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/louder')
    const { ahead, pushed, site } = await state()
    assert.deepEqual({ ahead, pushed, site }, { ahead: 0, pushed: true, site: 'origin' })
})

test('pushes to the branch of the same name, whatever Git tracks', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, commitChosen, ask, state } = opened
    git('push', 'origin', 'main:refs/heads/test')
    git('fetch', 'origin')
    git('checkout', '-b', 'hotfix', 'origin/test')
    await write('a.txt', 'changed\n')
    await commitChosen({ files: ['a.txt'] })
    assert.equal((await push(opened)).result.ok, true)
    assert.equal(ask('ls-remote', 'origin', 'refs/heads/test').split('\t')[0], ask('rev-parse', 'main'))
    assert.equal(ask('ls-remote', 'origin', 'refs/heads/hotfix').split('\t')[0], ask('rev-parse', 'HEAD'))
    // 新开的分支会跟着记上原来那个的上游
    git('config', 'branch.autoSetupMerge', 'inherit')
    await write('a.txt', 'again\n')
    await commitChosen({ files: ['a.txt'], newBranch: 'next' })
    assert.equal((await push(opened)).result.ok, true)
    assert.equal(ask('ls-remote', 'origin', 'refs/heads/next').split('\t')[0], ask('rev-parse', 'HEAD'))
    assert.notEqual(ask('ls-remote', 'origin', 'refs/heads/hotfix').split('\t')[0], ask('rev-parse', 'HEAD'))

    // 两个都在 GitHub 上时，写明是哪一个
    git('remote', 'set-url', 'origin', 'git@github.com:ann/web.git')
    assert.equal((await state()).site, 'GitHub')
    git('remote', 'add', 'upstream', 'git@github.com:acme/web.git')
    git('config', 'branch.next.remote', 'upstream')
    const { site, newBranchSite } = await state()
    assert.deepEqual([site, newBranchSite], ['GitHub (acme/web)', 'GitHub (ann/web)'])
})

test('never overwrites newer commits, and says when the other side refuses', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, commitChosen, ask, remote } = opened
    await write('a.txt', 'theirs\n')
    await commitChosen({ files: ['a.txt'] })
    await push(opened)
    const theirs = ask('rev-parse', 'HEAD')
    git('reset', '--hard', 'HEAD~1')
    // 本地不知道那边有新的
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    await write('b.txt', 'ours\n')
    await commitChosen({ files: ['b.txt'] })
    assert.deepEqual((await push(opened)).result, { ok: false, problem: 'behind' })
    assert.equal(ask('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], theirs)

    git('checkout', '-b', 'locked')
    const hook = path.join(remote, 'hooks', 'pre-receive')
    await writeFile(hook, '#!/bin/sh\necho "not allowed"\nexit 1\n')
    await chmod(hook, 0o755)
    const { result } = await push(opened)
    assert.ok(!result.ok)
    assert.equal(result.problem, 'declined')
    assert.match(result.output ?? '', /remote: not allowed/)
})

test('a repository without a remote can only commit', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, state } = opened
    git('remote', 'remove', 'origin')
    const { site, shared, ahead, pushed } = await state()
    assert.deepEqual({ site, shared, ahead, pushed }, { site: undefined, shared: undefined, ahead: 0, pushed: undefined })
    const { result } = await push(opened)
    assert.equal(!result.ok && result.problem, 'failed')
})

test('tells apart why a push failed', () => {
    assert.equal(findPushProblem('!\trefs/heads/a:refs/heads/a\t[rejected] (non-fast-forward)\nDone', ''), 'behind')
    assert.equal(findPushProblem('!\trefs/heads/main:refs/heads/main\t[remote rejected] (protected branch hook declined)', ''), 'refused')
    assert.equal(findPushProblem('!\tx:x\t[remote rejected] (pre-receive hook declined)', 'remote: GitLab: You are not allowed to push code to protected branches on this project.'), 'refused')
    assert.equal(findPushProblem('!\tx:x\t[remote rejected] (push declined due to repository rule violations)', 'remote: error: GH013: Push cannot contain secrets'), 'declined')
    // 推送前的检查自己说的，不是没登录
    assert.equal(findPushProblem('', 'test: permission denied while opening a.txt\nerror: failed to push some refs'), 'failed')
    for (const text of ["fatal: Authentication failed for 'https://x/'", 'git@github.com: Permission denied (publickey).', "fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'Host key verification failed.', "fatal: unable to access 'https://github.com/a/b/': The requested URL returned error: 403", 'remote: Permission to a/b.git denied to ann.'])
        assert.equal(findPushProblem('', text), 'login', text)
    assert.equal(findPushProblem('', "fatal: unable to access 'https://github.com/': Could not resolve host: github.com"), 'failed')
    assert.equal(withoutPassword('fatal: https://ann:secret@example.com/x.git and http://token@host/y'), 'fatal: https://example.com/x.git and http://host/y')
})

test('knows the site from the address, and never keeps the password', () => {
    const cases: [string, string, string | undefined][] = [
        ['git@github.com:acme/web.git', 'GitHub', 'https://github.com/acme/web'],
        ['https://ann:secret@github.com/acme/web.git', 'GitHub', 'https://github.com/acme/web'],
        ['ssh://git@git.example.com:2222/team/sub/web.git', 'git.example.com', 'https://git.example.com/team/sub/web'],
        ['http://git.example.com:8080/team/web', 'git.example.com', 'http://git.example.com:8080/team/web'],
        ['git@gitee.com:acme/web.git', 'Gitee', 'https://gitee.com/acme/web'],
        ['git@codeup.aliyun.com:5f/web.git', 'Codeup', 'https://codeup.aliyun.com/5f/web'],
        ['/Users/ann/remote.git', 'origin', undefined],
        ['../remote.git', 'origin', undefined],
        ['C:\\repos\\web', 'origin', undefined],
        ['file:///srv/web.git', 'origin', undefined],
    ]
    // 不能碰到对象自带的名字
    assert.equal(siteName(parseRemote('origin', 'git@constructor:a/b.git')), 'constructor')
    for (const [url, name, home] of cases) {
        const remote = parseRemote('origin', url)
        assert.deepEqual([siteName(remote), remote.home], [name, home], url)
        assert.ok(!JSON.stringify(remote).includes('secret'))
    }
    assert.equal(siteWord(parseRemote('origin', 'git@gitlab.com:a/b.git')), 'MR')
    assert.equal(siteWord(parseRemote('origin', 'git@git.example.com:a/b.git')), 'PR')
    assert.equal(siteWord(parseRemote('origin', 'git@git.example.com:a/b.git'), 'https://git.example.com/a/b/-/merge_requests/new'), 'MR')
})

test('finds the page for a new pull request', () => {
    const gitlab = 'To git.example.com:a/b.git\nremote: \nremote: To create a merge request for x, visit:\nremote:   https://git.example.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=x\nremote: \n'
    const link = findNewPullRequestLink(gitlab)
    assert.equal(link, 'https://git.example.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=x')
    assert.equal(findNewPullRequestLink("remote: Create a pull request for 'x' on GitHub by visiting:        \nremote:      https://github.com/a/b/pull/new/x        \n"), 'https://github.com/a/b/pull/new/x')
    assert.equal(findNewPullRequestLink('remote: Read https://example.com/news first\nTo https://example.com/pull/1'), undefined)
    assert.equal(findNewPullRequestLink('remote: https://user:pass@example.com/a/b/pull/new/x'), undefined)
    const own = parseRemote('origin', 'git@git.example.com:a/b.git')
    assert.equal(newPullRequestPage(own, 'x', link), link)
    assert.equal(newPullRequestPage(own, 'x'), 'https://git.example.com/a/b')
    assert.equal(newPullRequestPage(parseRemote('origin', 'git@github.com:a/b.git'), 'feat/x y'), 'https://github.com/a/b/compare/feat/x%20y?expand=1')
    assert.equal(newPullRequestPage(parseRemote('origin', 'git@gitlab.com:a/b.git'), 'x'), 'https://gitlab.com/a/b/-/merge_requests/new?merge_request%5Bsource_branch%5D=x')
    assert.equal(newPullRequestPage(parseRemote('origin', '/srv/b.git'), 'x'), undefined)
})

/** 换成一个假的 gh：把收到的参数记下来，照 answer 回答。Windows 上不能直接运行脚本，跳过 */
async function fakeGh(t: TestContext, { root }: Opened, answer: { stdout?: string; stderr?: string; code?: number }): Promise<() => string[]> {
    const file = path.join(root, 'gh')
    const log = path.join(root, 'gh.json')
    await writeFile(file, `#!${process.execPath}\nconst fs = require('fs')\nfs.writeFileSync(${JSON.stringify(log)}, JSON.stringify([...process.argv.slice(2), fs.readFileSync(0, 'utf8')]))\nprocess.stdout.write(${JSON.stringify(answer.stdout ?? '')})\nprocess.stderr.write(${JSON.stringify(answer.stderr ?? '')})\nprocess.exitCode = ${answer.code ?? 0}\n`)
    await chmod(file, 0o755)
    setEnv(t, { GH_PATH: file })
    return () => JSON.parse(execFileSync(process.execPath, ['-p', `require('fs').readFileSync(${JSON.stringify(log)}, 'utf8')`], { encoding: 'utf8' })) as string[]
}

const skip = process.platform === 'win32' && 'a script cannot be run directly on Windows'

test('asks GitHub whether the branch has a pull request', { skip }, async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, repository, ask } = opened
    const find = () => findPullRequest(repository, process.env.PATH ?? '')
    // 远程仓库就是一个文件夹，没有网页
    assert.deepEqual(await find(), { state: { how: 'none' } })
    // 不在 GitHub 上的不用问
    git('remote', 'set-url', 'origin', 'git@gitee.com:acme/web.git')
    assert.deepEqual(await find(), { state: { how: 'browser' } })
    git('remote', 'set-url', 'origin', 'https://github.com/acme/web.git')
    git('checkout', '-b', 'louder')

    const node = { number: 42, state: 'OPEN', url: 'https://github.com/acme/web/pull/42', baseRefName: 'dev', headRefOid: 'abc', isCrossRepository: false }
    const reply = (nodes: object[], isFork = false): string => JSON.stringify({ data: { repository: { isFork, pullRequests: { nodes } } } })
    const asked = await fakeGh(t, opened, { stdout: reply([node]) })
    assert.deepEqual(await find(), { state: { how: 'app', pr: { number: 42, into: 'dev' } }, pr: { number: 42, into: 'dev', url: node.url } })
    assert.ok(asked().includes('branch=louder') && asked().includes('owner=acme'))
    // 别人的 fork 里同名的分支不算
    await fakeGh(t, opened, { stdout: reply([{ ...node, isCrossRepository: true }]) })
    assert.deepEqual(await find(), { state: { how: 'app' } })
    // 合并了，之后没有新的提交
    await fakeGh(t, opened, { stdout: reply([{ ...node, state: 'MERGED', headRefOid: ask('rev-parse', 'HEAD') }]) })
    assert.deepEqual((await find()).state, { how: 'app', pr: { number: 42, into: 'dev', merged: true } })
    await fakeGh(t, opened, { stdout: reply([{ ...node, state: 'MERGED' }]) })
    assert.deepEqual((await find()).state, { how: 'app' })
    // 别人也往这个分支推过，一起合进去了，这里的少几个提交
    await fakeGh(t, opened, { stdout: reply([{ ...node, state: 'MERGED', commits: { nodes: [null, { commit: { oid: ask('rev-parse', 'HEAD') } }, { commit: { oid: 'abc' } }] } }]) })
    assert.deepEqual((await find()).state, { how: 'app', pr: { number: 42, into: 'dev', merged: true } })
    await fakeGh(t, opened, { stdout: reply([], true) })
    assert.deepEqual((await find()).state, { how: 'browser' })
    // 没有登录
    await fakeGh(t, opened, { stderr: 'To get started with GitHub CLI, please run:  gh auth login', code: 4 })
    assert.deepEqual((await find()).state, { how: 'browser' })
})

test('creates a pull request, or says why GitHub did not', { skip }, async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, repository } = opened
    git('remote', 'set-url', 'origin', 'git@github.com:acme/web.git')
    git('checkout', '-b', 'louder')
    const create = (draft: boolean) => createPullRequest(repository, { branch: 'louder', into: 'dev', title: '-v is louder', body: 'Why\n"quoted"', draft }, process.env.PATH ?? '')
    const asked = await fakeGh(t, opened, { stdout: 'https://github.com/acme/web/pull/7\n' })
    assert.deepEqual(await create(true), { number: 7, into: 'dev', url: 'https://github.com/acme/web/pull/7' })
    assert.deepEqual(asked(), ['pr', 'create', '--repo', 'github.com/acme/web', '--head', 'louder', '--base', 'dev', '--title=-v is louder', '--body-file', '-', '--draft', 'Why\n"quoted"'])
    await fakeGh(t, opened, { stderr: 'pull request create failed: GraphQL: No commits between dev and louder (createPullRequest)\n', code: 1 })
    await assert.rejects(create(false), { message: 'GitHub could not create it: No commits between dev and louder' })
    git('checkout', '-q', 'main')
    await assert.rejects(create(false), { message: 'This folder is not on louder any more, so no pull request was created.' })
})

test('compares with the branch to merge into', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { git, write, commitChosen, repository } = opened
    git('push', 'origin', 'main:refs/heads/dev')
    git('checkout', '-b', 'louder')
    await write('a.txt', 'changed\n')
    await commitChosen({ files: ['a.txt'], message: 'Say it louder\n\nIt was too quiet.' })
    await write('.github/pull_request_template.md', '## What\n')
    await commitChosen({ files: ['.github/pull_request_template.md'], message: 'Add a template' })
    assert.deepEqual(await comparePullRequest(repository, undefined), { branches: ['main', 'dev'], into: 'main', commits: 2, files: 2 })
    assert.equal((await comparePullRequest(repository, 'dev')).into, 'dev')
    assert.equal((await comparePullRequest(repository, 'deleted')).into, 'main')
    await write('.env', 'KEY=hunter2\n')
    await commitChosen({ files: ['.env'], message: 'Oops' })
    const described = await describeBranch(repository, 'main', AbortSignal.timeout(10_000))
    assert.ok(!described.patch.includes('hunter2'))
    assert.equal(described.branch, 'louder')
    assert.match(described.commits, /^- Say it louder\n\nIt was too quiet\.[\s\S]*- Add a template/)
    assert.match(described.patch, /^\+changed$/m)
    assert.equal(described.template, '## What\n')
})
