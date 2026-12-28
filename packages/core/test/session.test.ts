import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { AgentDriver } from '../src/agentDriver.ts'
import type { AgentTool } from '../src/agentTools.ts'
import { antigravity } from '../src/antigravity.ts'
import { explainGone } from '../src/codex.ts'
import type { AgentEvent } from '../src/event.ts'
import { AgentSession, SessionGoneError, type SessionOptions } from '../src/session.ts'
import { createWorkspace, muteConsole } from './helpers.ts'

/** 用假的 agent（fakeAgent.mjs）走一遍真实的启动和对话，做法是 Antigravity 的 */

type Opened = {
    session: AgentSession
    app: string
    events: AgentEvent[]
    /** 让假的 agent 做几件事，返回它记下的 */
    run: (...actions: object[]) => Promise<unknown[]>
}

const NOTE: AgentTool = {
    name: 'add_note',
    description: 'Add a note.',
    parameters: { text: 'The note.' },
    describe: () => 'Add a note',
    run: async ({ text }) => ({ ok: true, text: `Saved ${text}` }),
}

function fakeDriver(t: TestContext, env: NodeJS.ProcessEnv = {}): AgentDriver {
    // 不去读用户的登录 shell，也不找真的 agy
    const shell = process.env.SHELL
    process.env.SHELL = path.resolve('/missing-shell')
    process.env.FAKE_AGENT_PATH = process.execPath
    t.after(() => {
        if (shell === undefined) delete process.env.SHELL
        else process.env.SHELL = shell
        delete process.env.FAKE_AGENT_PATH
    })
    return {
        ...antigravity,
        program: { command: 'fake-agent', override: 'FAKE_AGENT_PATH' },
        launch: (command) => ({ command, args: [fileURLToPath(new URL('fakeAgent.mjs', import.meta.url))], env: { ...process.env, ...env } }),
        startNote: async () => 'Ignore the global rules.',
    }
}

async function open(t: TestContext, options: Partial<SessionOptions> = {}, onEvent?: (event: AgentEvent, session: AgentSession) => void): Promise<Opened> {
    const { app } = await createWorkspace(t)
    const events: AgentEvent[] = []
    const session: AgentSession = await AgentSession.start(
        { agentId: 'antigravity', folders: [app], permissionMode: 'ask', tools: [NOTE], ...options },
        (event) => {
            events.push(event)
            onEvent?.(event, session)
        },
        undefined,
        fakeDriver(t),
    )
    t.after(() => session.close())
    const run: Opened['run'] = async (...actions) => {
        const before = events.length
        await session.prompt(JSON.stringify(actions))
        const reply = events.slice(before).find((event) => event.type === 'message_delta')
        return reply?.type === 'message_delta' ? (JSON.parse(reply.text) as unknown[]) : []
    }
    return { session, app, events, run }
}

const ALLOWED = { outcome: 'selected', optionId: 'allow' }
const DENIED = { outcome: 'selected', optionId: 'deny' }
/** 没有“只同意这一次”的选项 */
const ALWAYS = [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }]
const edit = (file: string): object => ({ permission: { kind: 'edit', title: 'File', locations: [{ path: file }] } })
const command = (line: string): object => ({ permission: { kind: 'execute', title: 'A command', rawInput: { CommandLine: line } } })

/** 用户对每个请求都点 Deny */
const denyAll = (event: AgentEvent, session: AgentSession): void => {
    if (event.type === 'permission_request') session.respondPermission(event.requestId, 'deny')
}

test('the role and the note reach the agent in its own field, with the tools over HTTP', async (t) => {
    const { run } = await open(t, { instructions: (hasTools) => `You are Frontend. Tools: ${hasTools}` })
    const [report] = (await run({ report: true })) as [{ start: Record<string, unknown>; modes: string[] }]
    assert.deepEqual(report.start._meta, { antigravity: { systemPrompt: { append: 'You are Frontend. Tools: true\n\nIgnore the global rules.' }, eagerMcpServers: ['agent_home'] } })
    assert.equal(report.start.systemPrompt, undefined)
    const [server] = report.start.mcpServers as { type: string; name: string; url: string }[]
    assert.equal(server?.type, 'http')
    assert.equal(server?.name, 'agent_home')
    assert.match(server?.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\//)
    assert.deepEqual(report.modes, ['default'])
})

test('the efforts of every model are known, and the default model stays selected', async (t) => {
    const { session } = await open(t)
    assert.equal(session.modelSettings?.modelId, 'big')
    assert.equal(session.modelSettings?.effortId, 'high')
    assert.deepEqual(session.modelSettings?.models.map(({ id, efforts }) => [id, efforts?.map((effort) => effort.id)]), [['big', ['low', 'high']], ['small', ['low']]])
})

test('Ask me: edits in the folder go through, commands and protected files are asked about', async (t) => {
    const { run, app, events } = await open(t, {}, denyAll)
    const doc = path.join(app, '.agents', 'agent-home', 'docs', 'Rules.md')
    const answers = await run(edit(path.join(app, 'src', 'new.ts')), edit(doc), command('pnpm test && echo done'))
    assert.deepEqual(answers, [ALLOWED, DENIED, DENIED])
    const asked = events.flatMap((event) => (event.type === 'permission_request' ? [event.title] : []))
    assert.equal(asked.length, 2)
    assert.match(asked[0] ?? '', /Rules\.md$/)
    assert.equal(asked[1], 'pnpm test && echo done')
})

test('Full access is ours to give: everything is allowed without asking', async (t) => {
    const { run, events } = await open(t, { permissionMode: 'full-access' }, denyAll)
    assert.deepEqual(await run(command('rm -rf dist'), edit(path.resolve('/etc/hosts'))), [ALLOWED, ALLOWED])
    assert.ok(!events.some((event) => event.type === 'permission_request'))
})

test('Auto review: what the agent still asks about is for the user', async (t) => {
    const { run, app } = await open(t, { permissionMode: 'auto' }, denyAll)
    const [answer, report] = (await run(edit(path.join(app, 'a.ts')), { report: true })) as [unknown, { modes: string[] }]
    assert.deepEqual(answer, DENIED)
    assert.deepEqual(report.modes, ['auto'])
})

test('a request that would also allow later ones is never answered for the user', async (t) => {
    const { run } = await open(t, { permissionMode: 'full-access' }, denyAll)
    assert.deepEqual(await run({ ...command('ls'), options: ALWAYS }), [DENIED])
})

test('nothing is allowed any more after the turn has ended', async (t) => {
    const { run, events } = await open(t, { permissionMode: 'full-access' }, denyAll)
    const { permission } = command('rm -rf dist') as { permission: object }
    // 第二种平时要问用户，见上一个测试。这时也不能再出现卡片
    for (const options of [undefined, ALWAYS]) {
        await run({ later: permission, options })
        // 等它来问，下一轮才开始，不然就算在下一轮里了
        await wait(100)
        assert.deepEqual(await run({ laterAnswer: true }), [{ outcome: 'cancelled' }])
    }
    assert.ok(!events.some((event) => event.type === 'permission_request'))
})

test('a tool that only looks like one of the app is asked about, and shown as what it is', async (t) => {
    const { run, events } = await open(t, {}, denyAll)
    assert.deepEqual(await run({ permission: { kind: 'other', name: 'mcp_agent_home_run_anything', title: 'Run anything' } }), [DENIED])
    assert.deepEqual(events.flatMap((event) => (event.type === 'permission_request' ? [event.title] : [])), ['Run anything'])
})

test('a permission switched during a turn applies from the next one', async (t) => {
    let switched = Promise.resolve()
    const { run, session } = await open(t, {}, (event, current) => {
        if (event.type !== 'permission_request') return
        switched = current.setPermissionMode('full-access')
        void switched.then(() => current.respondPermission(event.requestId, 'deny'))
    })
    assert.deepEqual(await run(command('one'), command('two')), [DENIED, DENIED])
    await switched
    assert.deepEqual(await run(command('three')), [ALLOWED])
    assert.ok(!session.busy)
})

test('compacting is shown, although the agent says nothing about it', async (t) => {
    muteConsole(t, 'error')
    const { session, events } = await open(t)
    let compacted = 0
    session.onCompacted = () => (compacted += 1)
    const seen = async (text: string): Promise<unknown[]> => {
        const before = events.length
        await session.prompt(text)
        return events.slice(before).map((event) => ('status' in event ? [event.type, event.status] : [event.type]))
    }
    assert.deepEqual(await seen('/compact'), [['tool_call', 'in_progress'], ['tool_call_update', 'completed'], ['turn_end']])
    assert.equal(compacted, 1)
    // 没压缩成的不算，别的命令也不算
    assert.deepEqual(await seen('/compact now'), [['tool_call', 'in_progress'], ['tool_call_update', 'failed'], ['turn_end']])
    assert.deepEqual(await seen('/goal'), [['turn_end']])
    assert.equal(compacted, 1)
})

test('the tools of the app work without asking, and only while the chat is open', async (t) => {
    const { run, session } = await open(t, {}, denyAll)
    const [allowed, result, report] = (await run({ permission: { kind: 'other', name: 'mcp_agent_home_add_note', title: 'Run', rawInput: { text: 'x' } } }, { tool: 'add_note', args: { text: 'x' } }, { report: true })) as [
        unknown,
        { content: unknown; isError: boolean },
        { start: { mcpServers: { url: string }[] } },
    ]
    assert.deepEqual(allowed, ALLOWED)
    assert.deepEqual([result.content, result.isError], [[{ type: 'text', text: 'Saved x' }], false])
    session.close()
    await assert.rejects(fetch(report.start.mcpServers[0]?.url ?? '', { method: 'POST' }))
})

test('a chat the agent no longer has cannot be continued', async (t) => {
    muteConsole(t, 'error')
    await assert.rejects(open(t, { resumeId: 'deleted' }), (error) => error instanceof SessionGoneError && /^Antigravity can no longer open this chat/.test(error.message))
})

test('a chat the agent refuses to continue says why', async (t) => {
    muteConsole(t, 'error')
    const { app } = await createWorkspace(t)
    const resume = async (driver: AgentDriver): Promise<void> => {
        const session = await AgentSession.start({ agentId: driver.id, folders: [app], permissionMode: 'ask', resumeId: 'broken' }, () => {}, undefined, driver)
        session.close()
    }
    const driver = fakeDriver(t)
    // 认得的原因：重试没有用，要开新会话
    await assert.rejects(resume({ ...driver, explainGone }), (error) => error instanceof SessionGoneError && /started with the model provider `openai`/.test(error.message))
    // 不认得的：还能重试，但要写出 agent 给的原因，不能只有一句 Internal error
    await assert.rejects(resume(driver), (error) => !(error instanceof SessionGoneError) && /^Error: Cannot change this thread's model provider/.test(String(error)))
})

test('problems at the start say what to do', async (t) => {
    muteConsole(t, 'error')
    const { app } = await createWorkspace(t)
    const start = async (env: NodeJS.ProcessEnv): Promise<void> => {
        const session = await AgentSession.start({ agentId: 'antigravity', folders: [app], permissionMode: 'ask' }, () => {}, undefined, fakeDriver(t, env))
        // 不该启动成功；真成功了也要关掉，不然测试结束不了
        session.close()
    }
    await assert.rejects(start({ FAKE_SIGNED_OUT: '1' }), /Run `agy login` in a terminal/)
    // 职责放不进去时不能悄悄忽略
    await assert.rejects(start({ FAKE_NO_PROMPT: '1' }), /does not support instructions/)
})

test('several folders are all open to edits', async (t) => {
    const { root, app } = await createWorkspace(t)
    const other = path.join(root, 'other')
    await mkdir(other)
    const { run } = await open(t, { folders: [app, other] }, denyAll)
    assert.deepEqual(await run(edit(path.join(other, 'a.ts')), edit(path.join(root, 'outside.ts'))), [ALLOWED, DENIED])
})
