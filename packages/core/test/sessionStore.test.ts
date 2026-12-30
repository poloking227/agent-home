import assert from 'node:assert/strict'
import { appendFile, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { HistoryEntry } from '../src/savedSession.ts'
import { SessionStore, type StoredSession } from '../src/sessionStore.ts'
import { createProject, createWorkspace, muteConsole, type Workspace } from './helpers.ts'

const ID = '11111111-1111-1111-1111-111111111111'
const OTHER_ID = '22222222-2222-2222-2222-222222222222'

type Saved = Workspace & {
    projectId: string
    store: SessionStore
    session: StoredSession
    /** 会话的文件夹 */
    folder: string
}

/** 准备一个保存好的会话，里面只有一条用户消息 "hi" */
async function createSession(t: TestContext): Promise<Saved> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new SessionStore(workspace.projects)
    const session: StoredSession = {
        id: ID,
        botId: 'general',
        agentId: 'antigravity',
        title: 'hi',
        folders: [workspace.app],
        permissionMode: 'ask',
        updatedAt: 1,
        agentSessionId: 'codex-1',
        instructions: 'Be brief.',
    }
    await store.create(projectId, session, { type: 'user', text: 'hi' })
    return { ...workspace, projectId, store, session, folder: path.join(workspace.dataDir, 'projects', projectId, 'sessions', ID) }
}

test('the list leaves out what only the main process needs', async (t) => {
    const { store, projectId, app } = await createSession(t)
    assert.deepEqual(await store.list(projectId), [{ id: ID, botId: 'general', agentId: 'antigravity', title: 'hi', folders: [app], permissionMode: 'ask', modelSettings: undefined, updatedAt: 1 }])
})

test('a chat saved before there was a choice of agents was with Codex', async (t) => {
    const { store, projectId, session, folder } = await createSession(t)
    const warnings = muteConsole(t, 'warn')
    await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ ...session, agentId: undefined }))
    assert.equal((await store.get(projectId, ID))?.agentId, 'codex')
    assert.equal((await store.list(projectId))[0]?.agentId, 'codex')
    // 以后的版本才支持的 agent，现在打不开，不能当成 Codex 去恢复
    await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ ...session, agentId: 'later' }))
    assert.equal(await store.get(projectId, ID), undefined)
    assert.equal(warnings(), 1)
})

test('changing a session keeps the rest of it', async (t) => {
    const { store, projectId, session } = await createSession(t)
    await store.update(projectId, ID, { permissionMode: 'auto', updatedAt: 2 })
    assert.deepEqual(await store.get(projectId, ID), { ...session, permissionMode: 'auto', updatedAt: 2, modelSettings: undefined })
})

test('what the agent knows of the memory and the docs is saved, but not listed', async (t) => {
    const { store, projectId, session } = await createSession(t)
    const known = { memory: '- Use pnpm.', docs: '- 2026-12-24 15:30:07 Coupon rules.md', skills: '- polish: Clean up a page. (file: /a/SKILL.md)', saving: '1', docsFolder: '/data/docs' }
    await store.update(projectId, ID, known)
    const [listed] = await store.list(projectId)
    assert.ok(listed && !('memory' in listed) && !('docs' in listed) && !('skills' in listed) && !('saving' in listed) && !('docsFolder' in listed))
    // 存过以后，别的改动不能把它弄丢
    await store.update(projectId, ID, { updatedAt: 2 })
    assert.deepEqual(await store.get(projectId, ID), { ...session, ...known, updatedAt: 2, modelSettings: undefined })
    // null 是说不准它知道哪份，会话照样要能打开。两样各记各的
    await store.update(projectId, ID, { docs: null })
    assert.deepEqual(await store.get(projectId, ID), { ...session, ...known, docs: null, updatedAt: 2, modelSettings: undefined })
    await store.update(projectId, ID, { memory: null })
    assert.deepEqual(await store.get(projectId, ID), { ...session, ...known, memory: null, docs: null, updatedAt: 2, modelSettings: undefined })
})

test('a chat whose notes are not text is skipped', async (t) => {
    const { store, projectId, session, folder } = await createSession(t)
    const warnings = muteConsole(t, 'warn')
    for (const wrong of [{ memory: 1 }, { docs: ['Coupon rules.md'] }, { skills: ['polish'] }, { saving: 1 }, { docsFolder: 1 }]) {
        await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ ...session, ...wrong }))
        assert.equal(await store.get(projectId, ID), undefined)
    }
    assert.equal(warnings(), 5)
})

test('changing a deleted session does not bring it back', async (t) => {
    const { store, projectId } = await createSession(t)
    await Promise.all([store.delete(projectId, ID), store.update(projectId, ID, { updatedAt: 2 })])
    assert.deepEqual(await store.list(projectId), [])
})

test('broken model settings do not hide the chat', async (t) => {
    const { store, projectId, session, folder } = await createSession(t)
    await writeFile(path.join(folder, 'meta.json'), JSON.stringify({ ...session, modelSettings: { modelId: 'm1', models: [{}], efforts: [] } }))
    assert.deepEqual(await store.get(projectId, ID), { ...session, modelSettings: undefined })
})

test('a broken meta.json only hides that chat', async (t) => {
    const { store, projectId, session, folder } = await createSession(t)
    await store.create(projectId, { ...session, id: OTHER_ID }, { type: 'user', text: 'hello' })
    await writeFile(path.join(folder, 'meta.json'), '{"id"')
    const warnings = muteConsole(t, 'warn')
    assert.deepEqual(
        (await store.list(projectId)).map((item) => item.id),
        [OTHER_ID],
    )
    assert.equal(warnings(), 1)
})

test('a session cannot be saved into a deleted project', async (t) => {
    const { store, projects, projectId, session, dataDir } = await createSession(t)
    await projects.delete(projectId)
    await assert.rejects(store.create(projectId, session, { type: 'user', text: 'hi' }), /no longer exists/)
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
})

test('ids that are not ours never reach the file system', async (t) => {
    const { store, projects, projectId } = await createSession(t)
    for (const bad of ['..', '../..', '']) {
        await store.delete(projectId, bad)
        assert.throws(() => store.recorder(projectId, bad), /Invalid session/)
        await assert.rejects(store.readHistory(projectId, bad), /no longer exists/)
    }
    assert.ok(await projects.get(projectId))
    assert.equal((await store.list(projectId)).length, 1)
})

test('deleting the chats of a bot keeps the others', async (t) => {
    const { store, projectId, session } = await createSession(t)
    await store.create(projectId, { ...session, id: OTHER_ID, botId: 'reviewer' }, { type: 'user', text: 'hello' })
    await store.deleteByBot(projectId, 'general')
    assert.deepEqual(
        (await store.list(projectId)).map((item) => item.id),
        [OTHER_ID],
    )
})

test('pieces of one reply are saved as one entry, in order', async (t) => {
    const { store, projectId } = await createSession(t)
    const recorder = store.recorder(projectId, ID)
    const entries: HistoryEntry[] = [
        { type: 'thought_delta', messageId: 'a', text: 'Let me ' },
        { type: 'thought_delta', messageId: 'a', text: 'look.' },
        { type: 'message_delta', messageId: 'a', text: 'First ' },
        { type: 'message_delta', messageId: 'a', text: 'reply.' },
        { type: 'message_delta', messageId: 'b', text: 'Second.' },
        { type: 'tool_call', toolCallId: 't', kind: 'read', title: 'src/app.ts', status: 'pending' },
        { type: 'message_delta', messageId: 'b', text: 'Done.' },
        { type: 'turn_end', reason: 'end_turn' },
        { type: 'user', text: 'Go on' },
        { type: 'memory_updated' },
        { type: 'docs_updated' },
        { type: 'skills_updated' },
        { type: 'turn_end', reason: 'end_turn' },
    ]
    for (const entry of entries) recorder.add(entry)
    assert.deepEqual(await store.readHistory(projectId, ID), [
        { type: 'user', text: 'hi' },
        { type: 'thought_delta', messageId: 'a', text: 'Let me look.' },
        { type: 'message_delta', messageId: 'a', text: 'First reply.' },
        { type: 'message_delta', messageId: 'b', text: 'Second.' },
        { type: 'tool_call', toolCallId: 't', kind: 'read', title: 'src/app.ts', status: 'pending' },
        { type: 'message_delta', messageId: 'b', text: 'Done.' },
        { type: 'turn_end', reason: 'end_turn' },
        { type: 'user', text: 'Go on' },
        { type: 'memory_updated' },
        { type: 'docs_updated' },
        { type: 'skills_updated' },
        { type: 'turn_end', reason: 'end_turn' },
    ])
})

test('a reply is saved while it is still arriving', async (t) => {
    const { store, projectId, folder } = await createSession(t)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    store.recorder(projectId, ID).add({ type: 'message_delta', text: 'Working on it' })
    assert.doesNotMatch(await readFile(path.join(folder, 'events.jsonl'), 'utf8'), /Working on it/)
    t.mock.timers.tick(1000)
    assert.match(await readFile(path.join(folder, 'events.jsonl'), 'utf8'), /Working on it/)
})

test('a half-written line is skipped and does not swallow the next one', async (t) => {
    const { store, projectId, folder } = await createSession(t)
    await appendFile(path.join(folder, 'events.jsonl'), '\n{"type":"message_del')
    const recorder = store.recorder(projectId, ID)
    recorder.add({ type: 'user', text: 'again' })
    recorder.add({ type: 'turn_end', reason: 'end_turn' })
    assert.deepEqual(await store.readHistory(projectId, ID), [
        { type: 'user', text: 'hi' },
        // 第一轮没有 turn_end：当时没跑完 App 就关了
        { type: 'interrupted' },
        { type: 'user', text: 'again' },
        { type: 'turn_end', reason: 'end_turn' },
    ])
})

test('entries this version does not understand are skipped', async (t) => {
    const { store, projectId, folder } = await createSession(t)
    const unknown = [
        { type: 'plan', text: 'from a newer version' },
        { type: 'user', text: 1 },
        { type: 'tool_call', toolCallId: 't', title: 'x', status: 'paused' },
        { type: 'permission_request', requestId: 'r', title: 'x', options: [{ id: 'yes' }] },
        { type: 'turn_end', reason: 'bored' },
        null,
    ]
    await appendFile(path.join(folder, 'events.jsonl'), unknown.map((entry) => `\n${JSON.stringify(entry)}`).join(''))
    assert.deepEqual(await store.readHistory(projectId, ID), [{ type: 'user', text: 'hi' }, { type: 'interrupted' }])
})

test('writing to a chat that was just deleted is ignored', async (t) => {
    const { store, projectId } = await createSession(t)
    const recorder = store.recorder(projectId, ID)
    await store.delete(projectId, ID)
    const errors = muteConsole(t, 'error')
    recorder.add({ type: 'turn_end', reason: 'cancelled' })
    assert.equal(errors(), 0)
    assert.deepEqual(await store.list(projectId), [])
})

test('what a bot saved, and that it was undone, comes back with the chat', async (t) => {
    const { store, projectId, folder } = await createSession(t)
    const recorder = store.recorder(projectId, ID)
    const entries: HistoryEntry[] = [
        { type: 'memory_saved', changeId: 'a', change: { after: { text: 'Use pnpm.', updatedAt: 60_000, by: 'Frontend' }, at: 0 } },
        { type: 'doc_saved', title: 'Coupon rules', created: false, note: 'Raised the minimum', lines: { added: 1, removed: 1 }, historyId: ID, version: 7 },
        // 没能记进历史的
        { type: 'doc_saved', title: 'Plan', created: true },
        // 共享着的项目，一篇放在自己的那边，一篇是团队的
        { type: 'doc_saved', title: 'Mine', created: true, historyId: ID, version: 1, sharing: true },
        { type: 'doc_saved', title: 'Ours', created: true, historyId: ID, version: 1, sharing: true, shared: true },
        { type: 'turn_end', reason: 'end_turn' },
        { type: 'memory_undone', changeId: 'a' },
        // 和团队共享着的，后来挪到了自己的那边
        { type: 'memory_saved', changeId: 'c', change: { after: { text: 'Use pnpm.', updatedAt: 60_000, by: 'Frontend', shared: true, file: '2026-12-25-3fa91c.md' }, at: 1 }, sharing: true },
        { type: 'memory_moved', changeId: 'c', change: { after: { text: 'Use pnpm.', updatedAt: 60_000, by: 'Frontend' }, at: 1 } },
    ]
    for (const entry of entries) recorder.add(entry)
    // 被手动改坏的，跳过
    const change = { after: { text: 'Use pnpm.' }, at: 0 }
    const broken = [
        { type: 'memory_saved', changeId: 'b', change: {} },
        { type: 'memory_saved', changeId: 'b', change, sharing: 'yes' },
        { type: 'memory_saved', changeId: 'b', change: { after: { text: 'x', shared: true, file: '../../x.md' }, at: 0 } },
        { type: 'memory_moved', changeId: 'b' },
        { type: 'memory_moved', change },
        { type: 'memory_undone' },
        { type: 'doc_saved', title: 'x' },
        { type: 'doc_saved', title: 'x', created: true, lines: 3 },
        { type: 'doc_saved', title: 'x', created: true, sharing: 'yes' },
        { type: 'doc_saved', title: 'x', created: true, sharing: true, shared: false },
    ]
    for (const bad of broken) {
        await appendFile(path.join(folder, 'events.jsonl'), `\n${JSON.stringify(bad)}`)
    }
    assert.deepEqual(await store.readHistory(projectId, ID), [{ type: 'user', text: 'hi' }, ...entries])
})

test('what each turn changed comes back with the chat, and broken entries are skipped', async (t) => {
    const { store, projectId, folder, app } = await createSession(t)
    const recorder = store.recorder(projectId, ID)
    const files = [{ path: 'src/a.ts', lines: { added: 2, removed: 1 } }, { path: 'b.ts', from: 'c.ts' }, { path: 'n.png', kind: 'new' as const, look: 'binary' as const }]
    const entries: HistoryEntry[] = [
        { type: 'files_changed', changeId: 'a', folder: app, files },
        { type: 'files_changed', changeId: 'b', folder: app, repo: 'api', files, others: true },
        { type: 'changes_not_recorded' },
        { type: 'changes_not_recorded', repo: 'web' },
        { type: 'turn_end', reason: 'end_turn' },
        { type: 'changes_undone', changeId: 'a' },
        { type: 'changes_redone', changeId: 'a' },
        { type: 'undo_told', changeIds: ['a'] },
        { type: 'git_done', id: '1', folder: app, branch: 'x', did: 'committed', commit: 'abc', subject: 'Say it', newBranch: true },
        { type: 'git_done', id: '2', folder: app, branch: 'x', did: 'pushed', site: 'GitHub' },
        { type: 'git_done', id: '3', folder: app, branch: 'x', did: 'pull_request', url: 'https://github.com/a/b/pull/1', into: 'main' },
        { type: 'git_done', id: '4', folder: app, branch: 'x', did: 'merged', url: 'https://github.com/a/b/pull/1', into: 'main' },
        { type: 'git_done', id: '5', folder: app, branch: 'x', did: 'switched', into: 'main', updated: true, deleted: true },
        { type: 'git_told', ids: ['1', '2'] },
    ]
    for (const entry of entries) recorder.add(entry)
    const good = { type: 'files_changed', changeId: 'a', folder: app, files }
    const broken = [
        { ...good, files: [] },
        { ...good, files: 'x' },
        { ...good, files: [{}] },
        { ...good, files: [null] },
        { ...good, files: [{ path: 'x', kind: 'moved' }] },
        { ...good, files: [{ path: 'x', look: 'odd' }] },
        { ...good, files: [{ path: 'x', lines: { added: -1, removed: 0 } }] },
        { ...good, files: [{ path: 'x', lines: 3 }] },
        { ...good, others: 'yes' },
        { ...good, repo: 1 },
        { ...good, folder: undefined },
        { type: 'changes_undone' },
        { type: 'undo_told' },
        { type: 'undo_told', changeIds: [1] },
        { type: 'git_done', id: '1', folder: app, branch: 'x', did: 'committed', commit: 'abc' },
        { type: 'git_done', id: '1', folder: app, branch: 'x', did: 'merged' },
        { type: 'git_done', id: '1', folder: app, branch: 'x', did: 'switched', into: 'main', deleted: 'yes' },
        { type: 'git_done', id: '1', branch: 'x', did: 'pushed', site: 'GitHub' },
        { type: 'git_told', ids: 'x' },
        { type: 'changes_not_recorded', repo: 1 },
    ]
    for (const bad of broken) await appendFile(path.join(folder, 'events.jsonl'), `\n${JSON.stringify(bad)}`)
    assert.deepEqual(await store.readHistory(projectId, ID), [{ type: 'user', text: 'hi' }, ...entries])
})

test('the changes of a chat are kept in its folder', async (t) => {
    const { store, projectId, folder } = await createSession(t)
    assert.equal(store.changesFolder(projectId, ID), path.join(folder, 'changes'))
    assert.equal(store.changesFolder(projectId, '../x'), undefined)
    assert.equal(store.changesFolder('../x', ID), undefined)
})
