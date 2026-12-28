import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { codexConfig, explainGone, globalAgentsMdNote } from '../src/codex.ts'
import { matchesCommand } from '../src/commands.ts'
import { createWorkspace } from './helpers.ts'

test('without a global AGENTS.md there is no note, or Codex would ignore the one in the project', async (t) => {
    const { root, app } = await createWorkspace(t)
    assert.equal(await globalAgentsMdNote(app, root), undefined)
    // 没装过 Codex 时整个文件夹都不存在
    assert.equal(await globalAgentsMdNote(app, path.join(root, 'missing')), undefined)
})

test('Codex skips blank files, so they do not count', async (t) => {
    const { root, app } = await createWorkspace(t)
    await writeFile(path.join(root, 'AGENTS.md'), ' \n\n')
    await writeFile(path.join(root, 'AGENTS.override.md'), '')
    assert.equal(await globalAgentsMdNote(app, root), undefined)
    // Codex 也把 U+0085 当成空白，JavaScript 的 trim 不会
    await writeFile(path.join(root, 'AGENTS.md'), '\u0085\n')
    assert.equal(await globalAgentsMdNote(app, root), undefined)
})

for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
    test(`a global ${name} is ignored up to the line that Codex puts before the project one`, async (t) => {
        const { root, app } = await createWorkspace(t)
        await writeFile(path.join(root, name), 'Always reply in French.\n')
        // 这一行要和 Codex 写的一模一样，改了就不起作用
        assert.match((await globalAgentsMdNote(app, root)) ?? '', /"--- project-doc ---"/)
    })
}

test('a blank override does not hide the normal file', async (t) => {
    const { root, app } = await createWorkspace(t)
    await writeFile(path.join(root, 'AGENTS.override.md'), '\n')
    await writeFile(path.join(root, 'AGENTS.md'), 'Always reply in French.\n')
    assert.notEqual(await globalAgentsMdNote(app, root), undefined)
})

test('a relative Codex home is resolved from the folder the chat runs in, as Codex does', async (t) => {
    const { app } = await createWorkspace(t)
    await mkdir(path.join(app, 'codex-home'))
    await writeFile(path.join(app, 'codex-home', 'AGENTS.md'), 'Always reply in French.\n')
    assert.notEqual(await globalAgentsMdNote(app, 'codex-home'), undefined)
})

// Windows 上没有这种文件。限时是因为读管道会一直等，会话就永远停在启动中
test('a named pipe is skipped instead of waiting for it forever', { skip: process.platform === 'win32', timeout: 5_000 }, async (t) => {
    const { root, app } = await createWorkspace(t)
    await promisify(execFile)('mkfifo', [path.join(root, 'AGENTS.md')])
    assert.equal(await globalAgentsMdNote(app, root), undefined)
})

test('Codex is told not to list the skills itself, whatever else the user has set', () => {
    assert.deepEqual(JSON.parse(codexConfig('')), { skills: { include_instructions: false } })
    const own = { model: 'x', skills: { include_instructions: true, bundled: { enabled: false } } }
    assert.deepEqual(JSON.parse(codexConfig(JSON.stringify(own))), { model: 'x', skills: { include_instructions: false, bundled: { enabled: false } } })
})

test('only the commands the agent reported count, whatever their case', () => {
    const names = ['compact', 'review', 'review-branch', 'Release-Notes']
    for (const text of ['/compact', ' /review the last commit', '/review-branch\ndev', '/Compact', '/ compact', '/Release-Notes for 1.2', '/release-notes']) assert.equal(matchesCommand(text, names), true, text)
    for (const text of ['/login 页面打不开', '/tmp is full', '/Users/me/app/index.ts is broken', 'Run /compact', '/', 'hi']) assert.equal(matchesCommand(text, names), false, text)
})

test('while the commands are unknown, one word after the slash may be any of them', () => {
    for (const text of ['/compact', '/login 页面打不开']) assert.equal(matchesCommand(text), true, text)
    for (const text of ['/Users/me/app/index.ts is broken', '/login，页面打不开', 'Run /compact', '/', 'hi']) assert.equal(matchesCommand(text), false, text)
})

test('a chat from another model provider says which one it needs', () => {
    // 0.172.0 的原文，codex-acp 会在前后加上别的话
    const details = "failed to load configuration: Cannot change this thread's model provider from `openai` to `custom` on resume.\n\nCheck /home/me/.codex and project .codex directories."
    assert.match(explainGone(details) ?? '', /provider `openai`, and Codex now uses `custom`.*switch Codex back to `openai`/)
    // 别的原因可能重试就好，不能让用户放弃这个会话
    assert.equal(explainGone('failed to load configuration: invalid TOML'), undefined)
    assert.equal(explainGone('Timed out switching the model provider from `openai` to `custom`'), undefined)
    assert.equal(explainGone(''), undefined)
})
