import assert from 'node:assert/strict'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { allowsWithoutAsking, globalRulesNote, parseModels, toOwnToolCall } from '../src/antigravity.ts'
import { createWorkspace } from './helpers.ts'

/** agy models 1.6.2 的真实输出，去掉了几行一样的 */
const MODELS = [
    'gemini-4-neon-high\tGemini Neon (High)',
    'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
    'gemini-4-neon-medium\tGemini Neon (Medium)',
    'gemini-4-neon-low\tGemini Neon (Low)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
    'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
].join('\n')

test('the list of models is grouped, with the efforts from low to high', () => {
    const models = parseModels(`Fetching available models...\n${MODELS}\n`)
    assert.deepEqual(models.map(({ id, label, efforts }) => [id, label, efforts?.map((effort) => effort.id)]), [
        ['gemini-4-neon', 'Gemini Neon', ['low', 'medium', 'high', 'xhigh']],
        // 名字里本来就有括号的，不能当成强度去掉
        ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', []],
        ['claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium']],
    ])
    assert.deepEqual(parseModels('Please sign in first.\r\n'), [])
})

test('only the tools of the app count as its own', () => {
    assert.deepEqual(toOwnToolCall({ name: 'mcp_agent_home_add_memory', rawInput: { text: 'x' } }), { tool: 'add_memory', input: { text: 'x' } })
    for (const name of ['run_command', 'mcp_other_add_memory', undefined, null]) assert.equal(toOwnToolCall({ name, rawInput: {} }), undefined)
    // 标题是模型写的，不能靠它认
    assert.equal(toOwnToolCall({ name: 'run_command', rawInput: { CommandLine: 'mcp_agent_home_add_memory' } }), undefined)
})

test('Ask me lets the agent edit ordinary files in the folders, and nothing else', async (t) => {
    const { root, app } = await createWorkspace(t)
    await mkdir(path.join(app, 'src'))
    await writeFile(path.join(app, 'src', 'a.ts'), '')
    const allows = (...files: string[]): Promise<boolean> => allowsWithoutAsking('ask', { toolCallId: 't', kind: 'edit', locations: files.map((file) => ({ path: file })) }, [app])

    for (const file of ['src/a.ts', 'src/new.ts', 'deep/er/new.ts', '.env.example', 'agents/a.ts']) assert.equal(await allows(path.join(app, file)), true, file)
    for (const file of ['.git/hooks/pre-commit', '.GIT/config', '.agents/agent-home/docs/Rules.md', 'packages/a/.git/config', '.gemini/settings.json']) assert.equal(await allows(path.join(app, file)), false, file)
    // 外面的、相对路径、一个在里面一个在外面、不知道是哪个文件
    assert.equal(await allows(path.join(root, 'b.ts')), false)
    assert.equal(await allows(path.join(app, '..', 'b.ts')), false)
    assert.equal(await allows('src/a.ts'), false)
    assert.equal(await allows(path.join(app, 'src', 'a.ts'), path.join(root, 'b.ts')), false)
    assert.equal(await allows(), false)
})

test('a link in the folder does not lead out of it', { skip: process.platform === 'win32' }, async (t) => {
    const { root, app } = await createWorkspace(t)
    await mkdir(path.join(root, 'outside'))
    await symlink(path.join(root, 'outside'), path.join(app, 'linked'))
    await symlink(path.join(root, 'outside', 'missing.ts'), path.join(app, 'dangling.ts'))
    for (const file of ['linked/a.ts', 'linked/deep/a.ts', 'dangling.ts']) {
        assert.equal(await allowsWithoutAsking('ask', { toolCallId: 't', kind: 'edit', locations: [{ path: path.join(app, file) }] }, [app]), false, file)
    }
})

test('the global rules are ignored only when there are some', async (t) => {
    const { root } = await createWorkspace(t)
    assert.equal(await globalRulesNote(root), undefined)
    assert.equal(await globalRulesNote(path.join(root, 'missing')), undefined)
    await mkdir(path.join(root, 'config', 'rules'), { recursive: true })
    assert.match((await globalRulesNote(root)) ?? '', /ignore them/)
})
