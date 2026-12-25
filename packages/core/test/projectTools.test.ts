import assert from 'node:assert/strict'
import { chmod, mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { serveTools } from '../src/agentTools.ts'
import type { Written } from '../src/briefing.ts'
import { toOwnToolCall } from '../src/codex.ts'
import { formatDocs } from '../src/doc.ts'
import type { DocSavedEvent, MemorySavedEvent } from '../src/event.ts'
import { formatMemory } from '../src/memory.ts'
import { MemoryStore } from '../src/memoryStore.ts'
import { ProjectTools } from '../src/projectTools.ts'
import { save } from './docHelpers.ts'
import { muteConsole, openProject, YOU, type DocWorkspace } from './helpers.ts'

type Opened = DocWorkspace & {
    memory: MemoryStore
    tools: ProjectTools
    events: (MemorySavedEvent | DocSavedEvent)[]
    written: (Written | undefined)[]
    /** 像 agent 那样调用一个工具，返回它看到的文字；没做成的前面有 "failed: " */
    call: (name: string, args: unknown) => Promise<string>
    ask: (method: string, params?: Record<string, unknown>) => Promise<unknown>
    /** 这一轮还在不在进行 */
    turn: { running: boolean }
}

/**
 * @param sharing 会话启动时项目有没有共享
 * @param nowSharing 现在有没有，中途可能变过
 */
async function openTools(t: TestContext, botName = 'Frontend', sharing = false, nowSharing = sharing): Promise<Opened> {
    const opened = await openProject(t)
    if (nowSharing) assert.ok((await opened.projects.save({ id: opened.projectId, name: 'Shop', folders: [opened.app], shared: true })).ok)
    const memory = new MemoryStore(opened.projects, async () => YOU)
    const events: Opened['events'] = []
    const written: Opened['written'] = []
    const tools = new ProjectTools({
        projectId: opened.projectId,
        memory,
        docs: opened.store,
        sharing,
        mainFolder: opened.app,
        botName: async () => botName,
        onSaved: (event, change) => {
            events.push(event)
            written.push(change)
        },
    })
    const turn = { running: true }
    const handler = serveTools(tools.tools, () => turn.running)
    const ask = (method: string, params?: Record<string, unknown>): Promise<unknown> => Promise.resolve(handler({ method, params, protocolVersion: '2026-07-28' } as Parameters<typeof handler>[0]))
    const call = async (name: string, args: unknown): Promise<string> => {
        const { result } = (await ask('tools/call', { name, arguments: args })) as { result: { content: { text: string }[]; isError: boolean } }
        return `${result.isError ? 'failed: ' : ''}${result.content[0]?.text}`
    }
    return { ...opened, memory, tools, events, written, call, ask, turn }
}

test('the agent sees five tools that ask for text only and need no approval', async (t) => {
    const { ask } = await openTools(t)
    const { result } = (await ask('tools/list')) as { result: { tools: { name: string; inputSchema: { properties: object; required: string[] }; annotations: object }[] } }
    assert.deepEqual(result.tools.map(({ name }) => name), ['add_memory', 'edit_memory', 'delete_memory', 'create_doc', 'edit_doc'])
    for (const { inputSchema, annotations } of result.tools) {
        assert.deepEqual(Object.keys(inputSchema.properties), inputSchema.required)
        // 少写后两项，Ask me 下 Codex 就会来问，而且看不出要存什么
        assert.deepEqual(annotations, { readOnlyHint: false, destructiveHint: false, openWorldHint: false })
    }
    assert.match(JSON.stringify(await ask('server/discover')), /"supportedVersions":\["2026-07-28"\]/)
    assert.match(JSON.stringify(await ask('resources/list')), /-32601/)
    assert.match(JSON.stringify(await ask('tools/call', { name: 'delete_doc' })), /-32602/)
})

test('a memory the agent adds is saved, shown and known to it', async (t) => {
    const { call, memory, projectId, events, written } = await openTools(t)
    await memory.save(projectId, [{ text: 'Use pnpm.' }], [])
    assert.match(await call('add_memory', { text: 'Prices include tax.' }), /^Saved\.[^]*\[bot: Frontend\] Prices include tax\.$/)
    const { items } = await memory.read(projectId)
    assert.deepEqual(events.map((event) => event.type === 'memory_saved' && event.change), [{ after: items[1], at: 1 }])
    assert.deepEqual(written, [{ what: 'memory', before: '- Use pnpm.', after: formatMemory(items) }])

    await call('edit_memory', { old_text: 'Prices include tax.', text: 'Prices are net.' })
    assert.equal(await call('delete_memory', { text: 'Prices are net.' }), 'Deleted from the project memory.')
    assert.equal(written.at(-1)?.after, '- Use pnpm.')
    assert.equal(new Set(events.map((event) => event.type === 'memory_saved' && event.changeId)).size, 3)
})

test('in a shared project the agent chooses who a new memory is for', async (t) => {
    const { call, ask, memory, projectId, events, written, app } = await openTools(t, 'Frontend', true)
    const { result } = (await ask('tools/list')) as { result: { tools: { name: string; inputSchema: { properties: object; required: string[] } }[] } }
    assert.deepEqual(result.tools.map(({ inputSchema }) => inputSchema.required), [['text', 'place'], ['old_text', 'text', 'place'], ['text', 'place'], ['title', 'text', 'note', 'place'], ['title', 'old_text', 'new_text', 'note', 'cause']])
    await memory.save(projectId, [{ text: 'b' }, { text: 'a' }], [])

    assert.match(await call('add_memory', { text: 'Use pnpm.', place: 'team' }), /^Saved for the team\. The project memory now has this line:\n- [^\n]*\[bot: Frontend\] Use pnpm\.$/)
    // 没写，或者写成了别的，都放自己的
    for (const [index, place] of ['me', 'Team', 'everyone', '', 5, undefined].entries()) {
        assert.match(await call('add_memory', { text: `Fact ${index}.`, place }), /^Saved for this user only\./)
    }
    const { items } = await memory.read(projectId)
    assert.deepEqual(items.filter((item) => item.shared).map(({ text }) => text), ['Use pnpm.'])
    assert.equal(items.length, 9)
    assert.equal((await readdir(path.join(app, '.agents', 'agent-home', 'memory'))).length, 1)

    assert.match(await call('edit_memory', { old_text: 'Use pnpm.', text: 'Use pnpm 12.', place: 'team' }), /^Saved for the team\./)
    assert.equal(await call('delete_memory', { text: 'Fact 0.' }), 'Deleted from the project memory.')
    assert.ok(events.every((event) => event.type === 'memory_saved' && event.sharing))
    // 前一次改完的就是后一次改之前的，最后的和发给 agent 的一字不差，否则它会收到多余的更新
    for (const [index, change] of written.entries()) assert.equal(change?.before, index === 0 ? '- a\n- b' : written[index - 1]?.after)
    assert.equal(written.at(-1)?.after, (await memory.forAgent(projectId)).text)
})

test('what is only about the user never changes or deletes a line of the team', async (t) => {
    const { call, memory, projectId, events } = await openTools(t, 'Frontend', true)
    await call('add_memory', { text: 'Write replies in English.', place: 'team' })
    await call('add_memory', { text: 'Be brief.', place: 'me' })
    const before = await memory.read(projectId)
    // 没写的也不行：说不准时不动团队的
    for (const place of ['me', undefined]) {
        assert.match(await call('edit_memory', { old_text: 'Write replies in English.', text: 'Reply in Chinese.', place }), /^failed: This line is for the whole team[^]*add_memory/)
        assert.match(await call('delete_memory', { text: 'Write replies in English.', place }), /^failed: This line is for the whole team[^]*add_memory/)
    }
    assert.deepEqual(await memory.read(projectId), before)
    assert.equal(events.length, 2)
    // 自己的怎么写都能改
    assert.match(await call('edit_memory', { old_text: 'Be brief.', text: 'Be very brief.', place: 'team' }), /^Saved for this user only\./)
    assert.equal(await call('delete_memory', { text: 'Be very brief.', place: 'me' }), 'Deleted from the project memory.')
    assert.equal(await call('delete_memory', { text: 'Write replies in English.', place: 'team' }), 'Deleted from the project memory.')
})

test('a chat from before the project was shared saves for the user, and the chat still shows the place', async (t) => {
    const { call, ask, memory, projectId, events } = await openTools(t, 'Frontend', false, true)
    assert.doesNotMatch(JSON.stringify(await ask('tools/list')), /"place"/)
    assert.match(await call('add_memory', { text: 'Use pnpm.', place: 'team' }), /^Saved\. The project memory now has this line:/)
    assert.deepEqual((await memory.read(projectId)).items.map(({ shared }) => shared), [undefined])
    assert.ok(events[0]?.type === 'memory_saved' && events[0].sharing)
})

test('a chat in a project that is no longer shared saves for the user', async (t) => {
    const { call, memory, projectId, events } = await openTools(t, 'Frontend', true, false)
    assert.match(await call('add_memory', { text: 'Use pnpm.', place: 'team' }), /^Saved for this user only\./)
    assert.deepEqual((await memory.read(projectId)).items.map(({ shared }) => shared), [undefined])
    assert.ok(events[0]?.type === 'memory_saved' && !('sharing' in events[0]))
})

test('a chat that still works in the old main folder does not write into the new one', async (t) => {
    const { call, memory, projectId, projects, app, root } = await openTools(t, 'Frontend', true)
    assert.match(await call('add_memory', { text: 'Use pnpm.', place: 'team' }), /^Saved for the team\./)
    const other = path.join(root, 'other')
    await mkdir(other)
    // 旧的还在项目里也一样，团队的只看主文件夹
    assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [other, app] })).ok)
    assert.match(await call('add_memory', { text: 'A fact about the old repository.', place: 'team' }), /^Saved for this user only\./)
    assert.deepEqual((await memory.read(projectId)).items.map(({ text, shared }) => [text, shared]), [['A fact about the old repository.', undefined]])
    await assert.rejects(readdir(path.join(other, '.agents')))
    // 换回来就又可以了
    assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [app] })).ok)
    assert.match(await call('add_memory', { text: 'Prices include tax.', place: 'team' }), /^Saved for the team\./)
})

/** 两边各有哪些文档，和各自写了什么 */
async function docsOf({ store, projectId }: Opened): Promise<Record<string, string>> {
    const { items } = await store.list(projectId)
    return Object.fromEntries(await Promise.all(items.map(async (doc) => [`${doc.shared ? 'team' : 'me'}: ${doc.title}`, await store.read(projectId, doc)] as const)))
}

const FOR_TEAM = 'failed: This doc is for the whole team, so it was left as it is. If what you want to save is only about the user, add a line for them with add_memory and the place "me" instead.'

test('what counts when the agent does not answer is one of the words it can choose from', async (t) => {
    const { tools } = await openTools(t, 'Frontend', true)
    const questions = tools.tools.flatMap(({ name, parameters, fallbacks = {} }) => Object.entries(fallbacks).map(([question, word]) => [name, word, parameters[question] ?? ''] as const))
    assert.deepEqual(questions.map(([name]) => name), ['add_memory', 'edit_memory', 'delete_memory', 'create_doc', 'edit_doc'])
    for (const [name, word, question] of questions) assert.ok(question.includes(`"${word}"`), `${name}: ${word}`)
})

test('in a shared project a new doc is for the team, unless the agent says it is only for the user', async (t) => {
    const opened = await openTools(t, 'Frontend', true)
    const { call, ask, store, projectId, events, written, folder, app } = opened
    const { result } = (await ask('tools/list')) as { result: { tools: { name: string; description: string }[] } }
    assert.match(result.tools.find(({ name }) => name === 'create_doc')?.description ?? '', /A doc for the team is kept in the code repository/)
    const create = (title: string, place: unknown): Promise<string> => call('create_doc', { title, text: 'one', note: 'New', place })
    // 写明在哪个文件夹：这一边原来一篇也没有的话，它还没有听说过
    const saved = async (title: string, place: unknown): Promise<string[]> => (await create(title, place)).split('\n')
    const [mine, ours] = [await saved('Mine', 'me'), await saved('Ours 0', 'team')]
    assert.deepEqual(mine.slice(0, 2), ['Saved for this user only. In the list of project docs it is now, after the time it was last changed:', `Only for this user, in the folder ${folder}:`])
    assert.deepEqual(ours.slice(0, 2), ['Saved for the team. In the list of project docs it is now, after the time it was last changed:', `Shared with the team, in the folder ${path.join(app, '.agents', 'agent-home', 'docs')}:`])
    assert.match([mine[2], ours[2], mine.length, ours.length].join(), /^- [^,]* Mine\.md,- [^,]* Ours 0\.md,3,3$/)
    for (const [index, place] of [undefined, 'Me', 'everyone', '', 5].entries()) assert.match(await create(`Ours ${index + 1}`, place), /^Saved for the team\. In the list of project docs it is now, after the time it was last changed:/)
    const { items } = await store.list(projectId)
    assert.deepEqual(items.filter(({ shared }) => !shared).map(({ title }) => title), ['Mine'])
    assert.equal(items.length, 7)
    // 在哪一边写进聊天里
    const { id } = await store.readHistory(projectId, { title: 'Ours 0', shared: true })
    assert.deepEqual(events.slice(0, 2), [
        { type: 'doc_saved', title: 'Mine', created: true, note: 'New', lines: { added: 1, removed: 0 }, historyId: (await store.readHistory(projectId, { title: 'Mine' })).id, version: 1, sharing: true },
        { type: 'doc_saved', title: 'Ours 0', created: true, note: 'New', lines: { added: 1, removed: 0 }, historyId: id, version: 1, sharing: true, shared: true },
    ])
    // 和发给 agent 的一字不差，否则它会收到多余的更新
    for (const [index, change] of written.entries()) assert.equal(change?.before, index === 0 ? '' : written[index - 1]?.after)
    assert.match(await call('edit_doc', { title: 'Ours 1.md', old_text: 'one', new_text: 'two', note: 'c', cause: 'project' }), /^Saved for the team\./)
    assert.match(await call('edit_doc', { title: 'Mine.md', old_text: 'one', new_text: 'two', note: 'c' }), /^Saved for this user only\./)
    assert.equal(written.at(-1)?.after, (await store.forAgent(projectId)).text)
    assert.match(written.at(-1)?.after ?? '', /^Shared with the team, in the folder [^]*\n\nOnly for this user, in the folder /)
})

test('only a change for the whole project gets into a doc of the team', async (t) => {
    const opened = await openTools(t, 'Frontend', true)
    const { call, store, projectId, events, folder } = opened
    const put = async (docs: Record<string, 'me' | 'team'>): Promise<void> => {
        for (const [title, place] of Object.entries(docs)) assert.match(await call('create_doc', { title, text: 'one', note: 'New', place }), /^Saved/)
    }
    await put({ Ours: 'team', Mine: 'me', Both: 'team' })
    await writeFile(path.join(folder, 'Both.md'), 'one')
    const edit = (title: string, text: string, cause?: unknown): Promise<string> => call('edit_doc', { title, old_text: 'one', new_text: text, note: 'c', cause })
    const before = await docsOf(opened)
    // 只有团队的：没有写明、写成了别的，都不让动
    for (const cause of ['preference', 'computer', undefined, 'Project', 'team', 5]) assert.equal(await edit('Ours', 'x', cause), FOR_TEAM)
    assert.deepEqual(await docsOf(opened), before)
    assert.equal(events.length, 3)

    assert.match(await edit('Ours', 'one, by team', 'project'), /^Saved for the team\./)
    // 只有自己的，不管什么原因都改自己的
    assert.match(await edit('Mine', 'one, by team', 'project'), /^Saved for this user only\./)
    assert.match(await edit('Mine', 'one, by me', 'preference'), /^Saved for this user only\./)
    // 两边都有的，按原因来
    assert.match(await edit('Both.md', 'one, by team', 'project'), /^Saved for the team\./)
    assert.match(await edit('Both.md', 'one, by me', 'computer'), /^Saved for this user only\./)
    assert.match(await edit('Both.md', 'one, by nobody'), /^Saved for this user only\./)
    assert.deepEqual(await docsOf(opened), { 'team: Ours': 'one, by team', 'me: Mine': 'one, by me, by team', 'team: Both': 'one, by team', 'me: Both': 'one, by nobody, by me' })
    assert.equal(await edit('Neither', 'x', 'project'), 'failed: There is no project doc with this title.')

    // 同一轮里两篇同名的，各自并成一版
    const versionsOf = async (shared?: true): Promise<number> => (await store.readHistory(projectId, { title: 'Both', shared })).versions.length
    assert.deepEqual([await versionsOf(), await versionsOf(true)], [2, 1])
})

test('a chat from before the project was shared keeps its docs for the user, and is told so without a word about places', async (t) => {
    const opened = await openTools(t, 'Frontend', false, true)
    const { call, ask, store, projectId, events, written } = opened
    assert.doesNotMatch(JSON.stringify(await ask('tools/list')), /"place"|"cause"|code repository/)
    assert.match(await call('create_doc', { title: 'Mine', text: 'one', note: 'New', place: 'team' }), /^Saved\. In the list of project docs it is now, after the time it was last changed:\nOnly for this user, in the folder [^\n]*:\n- [^\n]* Mine\.md$/)
    assert.deepEqual(await docsOf(opened), { 'me: Mine': 'one' })
    assert.ok(events[0]?.type === 'doc_saved' && events[0].sharing && !('shared' in events[0]))
    assert.equal(written.at(-1)?.after, (await store.forAgent(projectId)).text)
    assert.ok((await store.save(projectId, { title: 'Ours', text: 'one', shared: true })).ok)
    assert.equal(
        await call('edit_doc', { title: 'Ours', old_text: 'one', new_text: 'two', note: 'c', cause: 'project' }),
        'failed: This doc is for the whole team, so it was left as it is. If what you want to save is only about the user, add a line for them with add_memory instead.',
    )
    assert.match(await call('edit_doc', { title: 'Mine', old_text: 'one', new_text: 'two', note: 'c' }), /^Saved\. /)
})

test('a chat in a project that is no longer shared writes docs for the user', async (t) => {
    const opened = await openTools(t, 'Frontend', true, false)
    const { call, events, app } = opened
    assert.match(await call('create_doc', { title: 'Plan', text: 'one', note: 'New', place: 'team' }), /^Saved for this user only\./)
    assert.match(await call('edit_doc', { title: 'Plan', old_text: 'one', new_text: 'two', note: 'c', cause: 'project' }), /^Saved for this user only\./)
    assert.deepEqual(await docsOf(opened), { 'me: Plan': 'two' })
    assert.ok(events.every((event) => !('sharing' in event) && !('shared' in event)))
    assert.deepEqual(await readdir(app), [])
})

test('a chat that still works in the old main folder cannot touch the docs of the new one', async (t) => {
    const opened = await openTools(t, 'Frontend', true)
    const { call, store, projectId, projects, app, root } = opened
    const other = path.join(root, 'other')
    await mkdir(other)
    assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [other, app] })).ok)
    assert.ok((await store.save(projectId, { title: 'Theirs', text: 'one', shared: true })).ok)
    for (const cause of ['project', 'preference', undefined]) {
        assert.equal(
            await call('edit_doc', { title: 'Theirs', old_text: 'one', new_text: 'two', note: 'c', cause }),
            'failed: This doc belongs to a repository that this chat does not work in, so it was left as it is. Tell the user.',
        )
    }
    assert.match(await call('create_doc', { title: 'About the old one', text: 'one', note: 'New', place: 'team' }), /^Saved for this user only\./)
    assert.match(await call('edit_doc', { title: 'About the old one', old_text: 'one', new_text: 'two', note: 'c', cause: 'project' }), /^Saved for this user only\./)
    assert.deepEqual(await docsOf(opened), { 'team: Theirs': 'one', 'me: About the old one': 'two' })
    // 换回来就又可以了
    assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [app] })).ok)
    assert.match(await call('create_doc', { title: 'Ours', text: 'one', note: 'New', place: 'team' }), /^Saved for the team\./)
})

test('the agent is not told again about its own change to a doc of the team, unless someone else changed it too', async (t) => {
    const opened = await openTools(t, 'Frontend', true)
    const { call, store, projectId, written, app } = opened
    const file = path.join(app, '.agents', 'agent-home', 'docs', 'Rules.md')
    await call('create_doc', { title: 'Rules', text: 'one', note: 'New', place: 'team' })
    // 切换分支又切回来：文件的时间变了，内容没有变
    await utimes(file, 1_000, 1_000)
    await call('edit_doc', { title: 'Rules', old_text: 'one', new_text: 'two', note: 'c', cause: 'project' })
    assert.equal(written.at(-1)?.after, (await store.forAgent(projectId)).text)
    assert.equal(written.at(-1)?.before, written[0]?.after)

    // 列出来以后、改之前，刚好拉下来了别人改的
    const { listWithFolders } = store
    t.mock.method(store, 'listWithFolders', async (id: string) => {
        const docs = await listWithFolders.call(store, id)
        t.mock.restoreAll()
        await writeFile(file, 'two, by Ann')
        return docs
    })
    assert.match(await call('edit_doc', { title: 'Rules', old_text: 'two', new_text: 'three', note: 'c', cause: 'project' }), /^Saved for the team/)
    assert.equal(await store.read(projectId, { title: 'Rules', shared: true }), 'three, by Ann')
    assert.equal(written.at(-1), undefined)
})

test('when sharing changes right before a doc is saved, what the agent knows is not certain', async (t) => {
    const { call, store, projects, projectId, app, written } = await openTools(t, 'Frontend', true)
    const { listWithFolders } = store
    t.mock.method(store, 'listWithFolders', async (id: string) => {
        const docs = await listWithFolders.call(store, id)
        t.mock.restoreAll()
        assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [app], shared: false })).ok)
        return docs
    })
    assert.match(await call('create_doc', { title: 'Plan', text: 'one', note: 'New', place: 'team' }), /^Saved for this user only\./)
    assert.deepEqual(written, [undefined])
})

test('the agent hears when the memory has grown too long', async (t) => {
    const { call, memory, projectId } = await openTools(t)
    await memory.save(projectId, [{ text: 'x'.repeat(3_990) }], [])
    assert.doesNotMatch(await call('add_memory', { text: '0123456789' }), /characters long/)
    assert.match(await call('add_memory', { text: 'One more.' }), /is 4009 characters long now/)
})

test('what cannot be done is an error for the agent, and nothing is shown', async (t) => {
    const { call, events } = await openTools(t)
    assert.match(await call('edit_memory', { old_text: 'a', text: 'b' }), /^failed: There is no memory/)
    assert.match(await call('edit_doc', { title: 'Plan', old_text: 'a', new_text: 'b', note: 'c' }), /^failed: There is no project doc/)
    assert.equal(await call('add_memory', {}), 'failed: Give text as text.')
    assert.equal(await call('add_memory', { text: 5 }), 'failed: Give text as text.')
    assert.equal(await call('add_memory', undefined), 'failed: Give text as text.')
    assert.deepEqual(events, [])
})

test('a call that arrives after the turn has ended changes nothing', async (t) => {
    const { call, memory, projectId, turn } = await openTools(t)
    turn.running = false
    assert.match(await call('add_memory', { text: 'Use pnpm.' }), /^failed: This turn has already ended/)
    assert.deepEqual((await memory.read(projectId)).items, [])
})

test('a doc the agent writes is saved, shown and known to it', async (t) => {
    const opened = await openTools(t)
    const { call, store, projectId, events, written } = opened
    await save(opened, 'Rules', '$10 or more')
    const before = formatDocs((await store.list(projectId)).items)
    // 没有共享的，一个字都不能变
    assert.match(await call('create_doc', { title: 'Gift cards.md', text: 'one', note: ' How they\nwork ' }), /^Saved\. In the list of project docs it is now:\n- [^\n]* Gift cards\.md$/)
    const { id: historyId } = await store.readHistory(projectId, { title: 'Gift cards' })
    assert.deepEqual(events, [{ type: 'doc_saved', title: 'Gift cards', created: true, note: 'How they work', lines: { added: 1, removed: 0 }, historyId, version: 1 }])
    assert.deepEqual(written, [{ what: 'docs', before, after: formatDocs((await store.list(projectId)).items) }])

    await call('edit_doc', { title: 'Rules.md', old_text: '$10', new_text: '$15', note: 'Raised' })
    assert.equal(written.at(-1)?.after, formatDocs((await store.list(projectId)).items))
})

test('changes to one doc in a turn are one version, in the next turn another', async (t) => {
    const opened = await openTools(t)
    const { call, tools, events } = opened
    await save(opened, 'Rules', 'a\nb')
    const summary = (): unknown => {
        const event = events.at(-1)
        return event?.type === 'doc_saved' && [event.version, event.created, event.note]
    }
    await call('edit_doc', { title: 'Rules.md', old_text: 'a', new_text: 'A', note: 'First' })
    await call('edit_doc', { title: 'Rules.md', old_text: 'b', new_text: 'B', note: 'Second' })
    assert.deepEqual(summary(), [2, false, 'First; Second'])
    tools.startTurn()
    await call('edit_doc', { title: 'Rules', old_text: 'B', new_text: 'C', note: 'Third' })
    assert.deepEqual(summary(), [3, false, 'Third'])

    // 新建以后接着改，还是新建的那一版；用户插进来改过以后就不是了
    await call('create_doc', { title: 'Plan', text: 'a', note: 'New' })
    await call('edit_doc', { title: 'Plan', old_text: 'a', new_text: 'b', note: 'New' })
    assert.deepEqual(summary(), [1, true, 'New'])
    await save(opened, 'Plan', 'b user')
    await call('edit_doc', { title: 'Plan', old_text: 'user', new_text: 'c', note: 'Later' })
    assert.deepEqual(summary(), [3, false, 'Later'])
})

test('a change someone else made to another doc is not counted as known', async (t) => {
    const opened = await openTools(t)
    const { call, store, projectId, written } = opened
    await save(opened, 'Rules', 'a')
    // 列出文档以后、写之前，用户存了另一篇
    const { listWithFolders } = store
    t.mock.method(store, 'listWithFolders', async (id: string) => {
        const docs = await listWithFolders.call(store, id)
        t.mock.restoreAll()
        await save(opened, 'Theirs', 'x')
        return docs
    })
    await call('edit_doc', { title: 'Rules', old_text: 'a', new_text: 'b', note: 'c' })
    assert.doesNotMatch(written.at(-1)?.after ?? '', /Theirs/)
    assert.match(formatDocs((await store.list(projectId)).items), /Theirs/)
})

test('the agent is told again when the user saved the same doc right before its change', async (t) => {
    const opened = await openTools(t)
    const { call, store, projectId, written } = opened
    await save(opened, 'Rules', 'one two')
    const { listWithFolders } = store
    t.mock.method(store, 'listWithFolders', async (id: string) => {
        const docs = await listWithFolders.call(store, id)
        t.mock.restoreAll()
        // 保存得太快的话，修改时间可能还在同一毫秒里
        await new Promise((resolve) => setTimeout(resolve, 5))
        await save(opened, 'Rules', 'one two, by the user')
        return docs
    })
    assert.match(await call('edit_doc', { title: 'Rules', old_text: 'one', new_text: '1', note: 'c' }), /^Saved/)
    assert.equal(await store.read(projectId, { title: 'Rules' }), '1 two, by the user')
    // 说不准它知道的是哪一份，不能当成它已经知道了
    assert.deepEqual(written, [undefined])
})

test('two changes at the same moment are still one version', async (t) => {
    const opened = await openTools(t)
    const { call, store, projectId, events } = opened
    await save(opened, 'Rules', 'one two')
    const edit = (from: string, to: string): Promise<string> => call('edit_doc', { title: 'Rules.md', old_text: from, new_text: to, note: to })
    await Promise.all([edit('one', '1'), edit('two', '2')])
    assert.deepEqual(events.map((event) => event.type === 'doc_saved' && event.version), [2, 2])
    assert.equal(await store.read(projectId, { title: 'Rules' }), '1 2')
    // 前一个没做成，后一个照样要做
    const answers = await Promise.all([edit('nothing', 'x'), edit('1', 'one')])
    assert.deepEqual(answers.map((answer) => answer.startsWith('Saved')), [false, true])
})

test('a problem with showing it does not turn a saved change into a failed one', async (t) => {
    const opened = await openTools(t)
    const { memory, projectId, store } = opened
    const logged = muteConsole(t, 'error')
    const { tools } = new ProjectTools({
        projectId,
        memory,
        docs: store,
        mainFolder: opened.app,
        botName: async () => 'Frontend',
        onSaved: () => {
            throw new Error('The window is gone.')
        },
    })
    const run = (name: string, args: Record<string, string>) => tools.find((tool) => tool.name === name)?.run(args)
    assert.equal((await run('add_memory', { text: 'Use pnpm.' }))?.ok, true)
    assert.equal((await run('create_doc', { title: 'Plan', text: 'a', note: 'b' }))?.ok, true)
    assert.equal((await memory.read(projectId)).items.length, 1)
    assert.equal(logged(), 2)
})

test('a problem with the disk is an error for the agent, not a crash', async (t) => {
    const { call, folder, dataDir, projectId, events } = await openTools(t)
    const logged = muteConsole(t, 'error')
    muteConsole(t, 'warn')
    // 文件的位置上是个文件夹，读和写都会失败
    await mkdir(path.join(dataDir, 'projects', projectId, 'memory.md'))
    assert.match(await call('add_memory', { text: 'Use pnpm.' }), /^failed: This could not be saved because of a problem on this computer/)
    await writeFile(folder, 'not a folder')
    assert.match(await call('create_doc', { title: 'Plan', text: 'a', note: 'b' }), /^failed: This could not be saved/)
    assert.equal(logged(), 2)
    assert.deepEqual(events, [])
})

test('a doc that was saved but not recorded is still shown', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const { call, dataDir, projectId, events } = await openTools(t)
    muteConsole(t, 'warn')
    const histories = path.join(dataDir, 'projects', projectId, 'doc-history')
    await mkdir(histories)
    await chmod(histories, 0o500)
    const answer = await call('create_doc', { title: 'Plan', text: 'a', note: 'b' })
    // 改回来，否则测试结束时删不掉
    await chmod(histories, 0o700)
    assert.match(answer, /^Saved\./)
    assert.deepEqual(events, [{ type: 'doc_saved', title: 'Plan', created: true, note: undefined, lines: undefined, historyId: undefined, version: undefined }])
})

test('only calls to the app’s own tools are recognised', () => {
    assert.deepEqual(toOwnToolCall({ server: 'agent_home', tool: 'edit_doc', arguments: { title: 'Plan' } }), { tool: 'edit_doc', input: { title: 'Plan' } })
    for (const other of [undefined, null, 'agent_home', { server: 'github', tool: 'edit_doc' }, { server: 'agent_home' }, { command: 'ls' }]) assert.equal(toOwnToolCall(other), undefined)
})

test('a failed step says what it was about', async (t) => {
    const { tools } = await openTools(t)
    const describe = (name: string, args: Record<string, string>): string | undefined => tools.tools.find((tool) => tool.name === name)?.describe(args)
    assert.equal(describe('edit_doc', { title: 'Coupon rules.md' }), 'Edit project doc “Coupon rules”')
    assert.equal(describe('create_doc', {}), 'Create project doc “”')
    assert.equal(describe('add_memory', { text: 'x' }), 'Add to the project memory')
})
