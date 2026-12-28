import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { AgentDriver } from '../src/agentDriver.ts'
import { antigravity } from '../src/antigravity.ts'
import { codex } from '../src/codex.ts'
import type { GitDoneEvent } from '../src/event.ts'
import { findGitDone, gitDoneNote } from '../src/gitDone.ts'
import { describeRecent, describeUncommitted } from '../src/repositoryState.ts'
import { runCommand } from '../src/runCommand.ts'
import { commitPrompt, pullRequestPrompt, readAnswer, writeInSession } from '../src/writer.ts'
import { setEnv } from './gitHelpers.ts'
import { createWorkspace, muteConsole } from './helpers.ts'
import { openWithRemote } from './repositoryHelpers.ts'

test('reads the answer even with other text around it', () => {
    const fields = ['subject', 'body']
    assert.deepEqual(readAnswer('{"subject":"Add {x}","body":""}', fields), { subject: 'Add {x}', body: '' })
    assert.deepEqual(readAnswer('Sure {ok}:\n```json\n{"subject": "Add x", "extra": 1}\n```\n', fields), { subject: 'Add x' })
    assert.deepEqual(readAnswer('{"subject":"Add x"} Let me know {if} it helps.', fields), { subject: 'Add x' })
    assert.throws(() => readAnswer('I cannot do that. {"other":1}', fields))
})

test('shows the agent what changed, but not what may be a secret', async (t) => {
    const opened = await openWithRemote(t)
    if (!opened) return
    const { write, state, repository, git } = opened
    git('branch', 'feat/older')
    await write('a.txt', 'one\nLOUD\n')
    await write('new.txt', 'brand new\n')
    await write('.env', 'TOKEN=hunter2\n')
    const { files } = await state()
    const signal = AbortSignal.timeout(10_000)
    const patch = await describeUncommitted(repository, files, files.map(({ path: file }) => file), signal)
    assert.match(patch, /^\+LOUD$/m)
    assert.match(patch, /^\+brand new$/m)
    const prompt = commitPrompt({ files, patch, ...(await describeRecent(repository, signal)) })
    assert.ok(!prompt.includes('hunter2'))
    assert.match(prompt, /- new: \.env/)
    assert.match(prompt, /Recent commit messages:\n- first/)
    assert.match(prompt, /feat\/older/)
    // 只给选了的
    assert.ok(!(await describeUncommitted(repository, files, ['a.txt'], signal)).includes('brand new'))
    assert.ok(commitPrompt({ files, patch: 'x'.repeat(200_000), recent: '', branches: '' }).length < 50_000)
})

test('follows the template of the repository in a pull request', () => {
    const context = { branch: 'louder', into: 'dev', commits: '- Say it louder', patch: '+LOUD', recent: '' }
    assert.match(pullRequestPrompt({ ...context, template: '## What' }), /Fill in the template[\s\S]*Template:\n## What/)
    assert.ok(!pullRequestPrompt({ ...context, template: '' }).includes('Template:'))
})

/** 换成一个假的 codex：把收到的参数和消息记在它运行的文件夹里，照 answer 回答 */
async function fakeCodex(t: TestContext, answer: string, code = 0) {
    const { root } = await createWorkspace(t)
    const folder = path.join(root, 'empty folder')
    await mkdir(folder)
    const script = path.join(root, 'codex.mjs')
    await writeFile(script, `#!${process.execPath}\nimport { readFileSync, writeFileSync } from 'node:fs'\nif (process.argv.includes('mcp')) { console.log(JSON.stringify([{ name: 'my_server' }, { name: 'bad name' }])); process.exit(0) }\nwriteFileSync('received.json', JSON.stringify({ args: process.argv.slice(2), input: readFileSync(0, 'utf8') }))\nif (${code}) { console.error('user\\nsecret code\\nERROR: not signed in'); process.exit(${code}) }\nwriteFileSync('answer.json', ${JSON.stringify(answer)})\n`, { mode: 0o755 })
    // 用户全局的说明不算
    setEnv(t, { CODEX_HOME: root })
    const write = (signal = new AbortController().signal) => codex.writeText?.({ command: script, searchPath: process.env.PATH ?? '' }, { prompt: 'Write it', fields: ['subject'], modelId: 'gpt-x', effortId: 'low', signal }, folder)
    return { folder, write, received: async () => JSON.parse(await readFile(path.join(folder, 'received.json'), 'utf8')) as { args: string[]; input: string } }
}

const skip = process.platform === 'win32' && 'a script cannot be run directly on Windows'

test('Codex writes without leaving a chat behind', { skip }, async (t) => {
    const { write, received, folder } = await fakeCodex(t, '{"subject":"Add x"}')
    assert.equal(await write(), '{"subject":"Add x"}')
    const { args, input } = await received()
    assert.equal(input, 'Write it')
    for (const item of ['--ephemeral', 'model=gpt-x', 'model_reasoning_effort=low', 'features.shell_tool=false', 'mcp_servers.my_server.enabled=false']) assert.ok(args.includes(item), item)
    // 在 Windows 上经过 cmd 时不会加引号
    assert.ok(args.every((item) => !/[\s"]/.test(item)))
    assert.deepEqual(JSON.parse(await readFile(path.join(folder, 'schema.json'), 'utf8')).required, ['subject'])
})

test('a failed Codex run says why without repeating the code', { skip }, async (t) => {
    const { write } = await fakeCodex(t, '', 1)
    await assert.rejects(async () => write(), { message: 'codex exec failed with code 1' })
})

const fakeAgent = (env: NodeJS.ProcessEnv = {}): AgentDriver => ({
    ...antigravity,
    program: { command: 'node', override: 'NODE_FOR_TEST' },
    startNote: async () => undefined,
    launch: (command) => ({ command, args: [fileURLToPath(new URL('fakeAgent.mjs', import.meta.url))], env: { ...process.env, ...env } }),
})

test('other agents write in a chat of their own, and get no permission for anything', async (t) => {
    const { app } = await createWorkspace(t)
    setEnv(t, { NODE_FOR_TEST: process.execPath })
    const ask = (actions: object[]) => writeInSession(fakeAgent(), { prompt: JSON.stringify(actions), fields: [], signal: AbortSignal.timeout(20_000) }, app)
    const [received] = JSON.parse(await ask([{ report: true }])) as [{ start: { cwd: string; mcpServers: unknown[] } }]
    assert.equal(received.start.cwd, app)
    assert.deepEqual(received.start.mcpServers, [])
    muteConsole(t, 'error')
    const answer = await ask([{ permission: { kind: 'execute', title: 'rm' } }]).catch((error: Error) => error.message)
    assert.ok(!answer.includes('"allow"'), answer)
})

test('a command can be stopped together with what it started', { skip }, async (t) => {
    const { root } = await createWorkspace(t)
    const stop = new AbortController()
    const running = runCommand('/bin/sh', ['-c', `(sleep 2; touch '${root}/late') & echo started; wait`], { env: process.env, signal: stop.signal, timeout: 10_000, patience: 200 })
    setTimeout(() => stop.abort(new Error('stopped')), 200)
    await assert.rejects(running, { message: 'stopped' })
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    assert.ok(!(await readdir(root)).includes('late'))
    // 它启动的程序不理会也一样
    const stubborn = new AbortController()
    const waiting = runCommand('/bin/sh', ['-c', `(trap '' INT TERM; sleep 2; touch '${root}/stubborn') & wait`], { env: process.env, signal: stubborn.signal, timeout: 10_000, patience: 200 })
    setTimeout(() => stubborn.abort(new Error('stopped')), 200)
    await assert.rejects(waiting, { message: 'stopped' })
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    assert.ok(!(await readdir(root)).includes('stubborn'))
    await assert.rejects(runCommand('/bin/sh', ['-c', 'sleep 10'], { env: process.env, timeout: 100 }), /did not finish within 0.1 seconds/)
    await assert.rejects(runCommand('/no/such/program', [], { env: process.env, timeout: 1_000 }), /ENOENT/)
    const { code, stdout, output } = await runCommand('/bin/sh', ['-c', 'cat; echo oops >&2; exit 3'], { env: process.env, input: 'hello\n', timeout: 5_000 })
    assert.deepEqual({ code, stdout, output }, { code: 3, stdout: 'hello\n', output: 'hello\noops\n' })
})

test('tells the agent once what the user did with Git', () => {
    const base = { type: 'git_done' as const, folder: '/code/web', branch: 'louder' }
    const committed: GitDoneEvent = { ...base, id: '1', did: 'committed', commit: '0123456789abcdef', subject: 'Say it\nlouder', newBranch: true }
    const pushed: GitDoneEvent = { ...base, id: '2', did: 'pushed', site: 'GitHub' }
    const opened: GitDoneEvent = { ...base, id: '3', did: 'pull_request', url: 'https://github.com/a/b/pull/7', into: 'dev' }
    assert.deepEqual(findGitDone([committed, { type: 'git_told', ids: ['1'] }, pushed, opened]), [pushed, opened])
    assert.equal(gitDoneNote([]), undefined)
    const note = gitDoneNote([committed, pushed, opened]) ?? ''
    assert.match(note, /In \/code\/web:\n- created the branch louder, switched the folder to it, and committed “Say it louder” \(0123456789\)\n- pushed louder to GitHub\n- opened a pull request from louder into dev: https:\/\/github\.com\/a\/b\/pull\/7\n/)
    const after = gitDoneNote([
        { ...base, id: '4', did: 'merged', url: 'https://github.com/a/b/pull/7', into: 'dev' },
        { ...base, id: '5', did: 'switched', into: 'dev', updated: true, deleted: true },
        { ...base, id: '6', did: 'switched', into: 'dev' },
    ]) ?? ''
    assert.match(after, /- merged the pull request from louder into dev on GitHub: https:\/\/github\.com\/a\/b\/pull\/7\n- switched the folder from louder to dev and updated it\. The branch louder was deleted on this computer\n- switched the folder from louder to dev, which could not be updated yet\. The branch louder is still on this computer\n/)
})
