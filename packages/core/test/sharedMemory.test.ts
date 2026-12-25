import assert from 'node:assert/strict'
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { formatMemory, type Memory, type MemoryChange, type MoveMemoryResult } from '../src/memory.ts'
import { formatForAgent, MemoryStore, type ChangeMemoryResult } from '../src/memoryStore.ts'
import { createProject, createWorkspace, muteConsole, openShared, putFiles, YOU, type SharedWorkspace } from './helpers.ts'

/** 和团队共享的项目的记忆。每个文件怎么读怎么写在 teamMemory.test.ts 里 */

const TIME = new Date(2026, 11, 24, 15, 30).getTime()
const MINE: Memory = { text: 'Reply in Chinese.', updatedAt: TIME }
const ANN = '---\nupdated: 2026-12-20T09:00+01:00\nby: Ann\n---\nUse pnpm.\n'
const ANN_BOT = '---\nupdated: 2026-12-21T09:00+01:00\nby: Ann\nbot: Reviewer\n---\nPrices include tax.\n'
const HAND = 'Ship on Fridays.\r\n'

/** 自己有一条，团队有三条：Ann 写的、她的 bot 写的、手动写的 */
async function openFilled(t: TestContext): Promise<SharedWorkspace & { items: Memory[] }> {
    const opened = await openShared(t)
    await writeFile(opened.own, '- 2026-12-24 15:30 Reply in Chinese.\n')
    await putFiles(opened.team, { 'a.md': ANN, 'b.md': ANN_BOT, 'c.md': HAND })
    return { ...opened, items: (await opened.store.read(opened.projectId)).items }
}

/** 团队的文件夹里现在有什么，文件名和内容 */
async function readTeam({ team }: SharedWorkspace): Promise<Record<string, string>> {
    const names = await readdir(team).catch(() => [])
    return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await readFile(path.join(team, name), 'utf8')] as const)))
}

const textsOf = (items: Memory[]): string[] => items.map(({ text, shared }) => `${shared ? 'team' : 'me'}: ${text}`)
const show = async ({ store, projectId }: SharedWorkspace): Promise<string[]> => textsOf((await store.read(projectId)).items)

/** 改成了的，没改成就报错 */
function done(result: ChangeMemoryResult | MoveMemoryResult): MemoryChange {
    assert.ok(result.ok, JSON.stringify(result))
    return result.change
}

function find(items: Memory[], text: string): Memory {
    const found = items.find((item) => item.text === text)
    assert.ok(found, text)
    return found
}

test('both places are read, first your own', async (t) => {
    const { items, store, projectId } = await openFilled(t)
    assert.deepEqual(items, [
        MINE,
        { text: 'Use pnpm.', updatedAt: Date.UTC(2026, 11, 20, 8), shared: true, file: 'a.md', person: 'Ann' },
        { text: 'Prices include tax.', updatedAt: Date.UTC(2026, 11, 21, 8), by: 'Reviewer', shared: true, file: 'b.md', person: 'Ann' },
        { text: 'Ship on Fridays.', shared: true, file: 'c.md' },
    ])
    assert.deepEqual(await store.read(projectId), { items, sharing: true })
})

test('saving writes the files that changed and does not touch a byte of the others', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, items, team, own } = opened
    const unchanged = async (): Promise<unknown[]> => Promise.all([own, path.join(team, 'b.md'), path.join(team, 'c.md')].map(async (file) => [await readFile(file, 'utf8'), (await stat(file)).ino, (await stat(file)).mtimeMs]))
    const before = await unchanged()
    const [mine, ann, ...rest] = items
    assert.ok(mine && ann)
    // 界面改了 Ann 的一条，又加了一条
    const saved = await store.save(projectId, [mine, { ...ann, text: ' Use\npnpm 12. ', updatedAt: TIME + 1_000 }, ...rest, { text: 'Amounts are in cents.', updatedAt: TIME, shared: true }], items)
    assert.ok(saved.ok)
    assert.deepEqual(await unchanged(), before)
    const added = find(saved.items, 'Amounts are in cents.')
    assert.deepEqual(find(saved.items, 'Use pnpm 12.'), { text: 'Use pnpm 12.', updatedAt: TIME, shared: true, file: 'a.md' })
    assert.deepEqual(saved.items, (await store.read(projectId)).items)
    const files = await readTeam(opened)
    // 改过的就是你写的了
    assert.match(files['a.md'] ?? '', /^---\nupdated: 2026-12-24T15:30[+-]\d{2}:\d{2}\nby: poloking\n---\nUse pnpm 12\.\n$/)
    assert.match(files[added.file ?? ''] ?? '', /by: poloking\n---\nAmounts are in cents\.\n$/)
    assert.equal(Object.keys(files).length, 4)

    // 删掉的和清空了文字的，文件也没有了
    const now = saved.items
    const kept = now.filter((item) => item !== added).map((item) => (item.file === 'a.md' ? { ...item, text: ' ' } : item))
    assert.ok((await store.save(projectId, kept, now)).ok)
    assert.deepEqual(await readTeam(opened), { 'b.md': ANN_BOT, 'c.md': HAND })
})

test('only your own changed: nothing in the repository is touched', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, items } = opened
    assert.ok((await store.save(projectId, [...items, { text: 'Be brief.', updatedAt: TIME }], items)).ok)
    assert.deepEqual(await readTeam(opened), { 'a.md': ANN, 'b.md': ANN_BOT, 'c.md': HAND })
    assert.deepEqual(await show(opened), ['me: Reply in Chinese.', 'me: Be brief.', 'team: Use pnpm.', 'team: Prices include tax.', 'team: Ship on Fridays.'])
})

test('a memory moved to the other side keeps its time and its bot, and can be moved back', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, items, own } = opened
    // 团队的都挪成自己的
    const asMine = items.map(({ text, updatedAt, by }) => ({ text, ...(updatedAt !== undefined && { updatedAt }), ...(by !== undefined && { by }) }))
    const first = await store.save(projectId, asMine, items)
    assert.deepEqual(first, { ok: true, items: asMine })
    assert.deepEqual(await readTeam(opened), {})
    assert.equal(await readFile(own, 'utf8'), `${formatMemory(asMine)}\n`)
    // 撤销：把挪之前的放回来，文件名、时间和谁写的都和原来一样
    assert.deepEqual(await store.save(projectId, items, asMine), { ok: true, items })
    assert.deepEqual(Object.keys(await readTeam(opened)), ['a.md', 'b.md', 'c.md'])

    // 自己的挪给团队，算你写的
    const shared = await store.save(projectId, items.map((item) => ({ ...item, shared: true as const })), items)
    assert.ok(shared.ok)
    const moved = find(shared.items, MINE.text)
    assert.deepEqual(moved, { ...MINE, shared: true, file: moved.file })
    assert.match((await readTeam(opened))[moved.file ?? ''] ?? '', /\nby: poloking\n---\nReply in Chinese\.\n$/)
    assert.equal(await readFile(own, 'utf8'), '')
})

test('what changed on either side since it was read is not overwritten', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, items, own, team } = opened
    const outside: (() => Promise<void>)[] = [
        () => writeFile(own, '- By hand.\n'),
        () => writeFile(path.join(team, 'a.md'), ANN.replace('pnpm', 'npm')),
        () => writeFile(path.join(team, 'a.md'), ANN.replace('09:00', '09:01')),
        () => writeFile(path.join(team, 'd.md'), 'Just pulled.'),
        () => rm(path.join(team, 'b.md')),
        () => writeFile(path.join(team, 'c.md'), '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n'),
    ]
    for (const change of outside) {
        await change()
        const before = [await readFile(own, 'utf8'), await readTeam(opened)]
        for (const next of [[], items, [...items, { text: 'New.' }]]) {
            const saved = await store.save(projectId, next, items)
            assert.ok(!saved.ok && saved.changed, change.toString())
        }
        assert.deepEqual([await readFile(own, 'utf8'), await readTeam(opened)], before)
        await writeFile(own, '- 2026-12-24 15:30 Reply in Chinese.\n')
        await rm(path.join(team, 'd.md'), { force: true })
        await putFiles(team, { 'a.md': ANN, 'b.md': ANN_BOT, 'c.md': HAND })
    }
    assert.ok((await store.save(projectId, items, items)).ok)
})

test('a file with a problem is shown, kept as it is, and never told to an agent', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, team } = opened
    const conflict = '---\nby: Ann\n---\n<<<<<<< HEAD\nOne.\n=======\nTwo.\n>>>>>>> main\n'
    const gbk = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
    await putFiles(team, { 'a.md': conflict, 'c.md': gbk })
    const { items } = await store.read(projectId)
    assert.deepEqual(items.map(({ problem }) => problem), [undefined, 'conflict', undefined, 'unreadable'])
    assert.equal((await store.forAgent(projectId)).text, `- ${formatMemory(items.filter((item) => item.by)).slice(2)}\n- 2026-12-24 15:30 Reply in Chinese.`)

    // 原样带回来的不写。界面就算漏掉了，也不能删
    const [mine, first, bots, last] = items
    assert.ok(mine && first && bots && last)
    for (const next of [[mine, first, last], [mine]]) {
        const now = (await store.read(projectId)).items
        assert.ok((await store.save(projectId, next, now)).ok)
        assert.deepEqual(await readFile(path.join(team, 'a.md'), 'utf8'), conflict)
        assert.deepEqual(await readFile(path.join(team, 'c.md')), gbk)
    }
    const now = (await store.read(projectId)).items
    assert.deepEqual(now, [mine, first, last])
    for (const bad of [{ text: 'Fixed.', shared: true, file: 'a.md' }, { ...first, file: 'z.md' }] as Memory[]) assert.equal((await store.save(projectId, [mine, bad, last], now)).ok, false)
    // bot 也动不了
    for (const result of [await store.edit(projectId, '', 'x', 'Frontend'), await store.remove(projectId, '')]) assert.match(JSON.stringify(result), /no memory with this text/)
    assert.deepEqual(await readFile(path.join(team, 'a.md'), 'utf8'), conflict)
})

test('when the shared memory cannot be read, your own still works and nothing is written there', async (t) => {
    const opened = await openShared(t)
    const { store, projectId, app, root } = opened
    const warnings = muteConsole(t, 'warn')
    const outside = path.join(root, 'outside')
    await putFiles(path.join(outside, 'agent-home', 'memory'), { 'a.md': 'A secret.' })
    await symlink(outside, path.join(app, '.agents'), 'junction')
    assert.deepEqual(await store.read(projectId), { items: [], sharing: true, sharedFailed: true })
    assert.deepEqual(await store.save(projectId, [MINE], []), { ok: true, items: [MINE] })
    assert.deepEqual(await store.forAgent(projectId), { text: '- 2026-12-24 15:30 Reply in Chinese.', sharing: true, sharedFailed: true })
    assert.ok((await store.add(projectId, 'Be brief.', 'Frontend', 'me')).ok)
    assert.match(JSON.stringify(await store.add(projectId, 'Use pnpm.', 'Frontend', { team: app })), /could not be read, so nothing was saved/)

    const { items } = await store.read(projectId)
    const team: Memory = { text: 'Use pnpm.', updatedAt: TIME, shared: true }
    const known = { ...team, file: 'a.md' }
    const attempts: [Memory[], Memory[]][] = [
        [[...items, team], items],
        [items, [...items, known]],
        [[...items, known], [...items, known]],
    ]
    for (const [next, previous] of attempts) {
        const saved = await store.save(projectId, next, previous)
        assert.ok(!saved.ok && saved.changed)
    }
    // 不能说成"后来又变了"：不知道变没变
    await assert.rejects(store.undo(projectId, { after: known, at: 0 }), /leads outside/)
    await assert.rejects(store.move(projectId, { after: known, at: 0 }), /leads outside/)
    await assert.rejects(store.move(projectId, { after: items[1], at: 1 }), /could not be read/)
    assert.deepEqual((await store.read(projectId)).items, items)
    assert.deepEqual(await readdir(path.join(outside, 'agent-home', 'memory')), ['a.md'])
    assert.ok(warnings() > 0)
})

test('a folder without permission counts as unreadable, not as empty', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const { store, projectId, team, items } = await openFilled(t)
    muteConsole(t, 'warn')
    await chmod(team, 0)
    const read = await store.read(projectId)
    const saved = await store.save(projectId, [MINE], items)
    // 改回来，否则测试结束时删不掉
    await chmod(team, 0o700)
    assert.deepEqual(read, { items: [MINE], sharing: true, sharedFailed: true })
    assert.ok(!saved.ok && saved.changed)
})

test('a project that is not shared never touches the repository', async (t) => {
    const opened = await openFilled(t)
    const { projects, projectId, store, app, items, dataDir } = opened
    assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [app], shared: false })).ok)
    assert.deepEqual(await store.read(projectId), { items: [MINE], sharing: false })
    const attempts: [Memory[], Memory[]][] = [
        [items, [MINE]],
        [items, items],
        [[MINE], items],
    ]
    for (const [next, previous] of attempts) assert.equal((await store.save(projectId, next, previous)).ok, false)
    assert.ok((await store.save(projectId, [MINE, { text: 'Use pnpm.' }], [MINE])).ok)
    const added = await store.add(projectId, 'Be brief.', 'Frontend', { team: app })
    assert.ok(added.ok && !added.sharing && !added.change.after?.shared)
    assert.deepEqual(await readTeam(opened), { 'a.md': ANN, 'b.md': ANN_BOT, 'c.md': HAND })
    // 团队的那几条还在，重新打开就都回来了；删除项目也不动它们
    assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [app], shared: true })).ok)
    assert.equal((await store.read(projectId)).items.length, 6)
    await projects.delete(projectId)
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
    assert.deepEqual(await readTeam(opened), { 'a.md': ANN, 'b.md': ANN_BOT, 'c.md': HAND })
})

test('a bot adds to the place it chose', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: TIME + 42_000 })
    const opened = await openFilled(t)
    const { store, projectId, app, items } = opened
    const mine = await store.add(projectId, 'Be brief.', 'Frontend')
    assert.deepEqual(mine, {
        ok: true,
        change: { after: { text: 'Be brief.', updatedAt: TIME, by: 'Frontend' }, at: 1 },
        before: items,
        items: [MINE, { text: 'Be brief.', updatedAt: TIME, by: 'Frontend' }, ...items.slice(1)],
        sharing: true,
    })
    const added = await store.add(projectId, 'Amounts are in cents.', 'Frontend', { team: app })
    assert.ok(added.ok)
    const { after } = added.change
    assert.deepEqual(after, { text: 'Amounts are in cents.', updatedAt: TIME, by: 'Frontend', shared: true, file: after?.file })
    assert.match(after?.file ?? '', /^2026-12-24-[0-9a-f]{6}\.md$/)
    assert.deepEqual(added.items, (await store.read(projectId)).items)
    assert.match((await readTeam(opened))[after?.file ?? ''] ?? '', /by: poloking\nbot: Frontend\n---\nAmounts are in cents\.\n$/)
    // 两边一起看有没有重复
    for (const [text, place] of [['Use pnpm.', 'me'], [MINE.text, { team: app }]] as const) assert.match(JSON.stringify(await store.add(projectId, text, 'Frontend', place)), /already says this/)
})

test('a chat that works in the main folder writes to the team, also when the project gets there through a link', async (t) => {
    const opened = await openShared(t)
    const { store, projectId, projects, app, root, team } = opened
    const link = path.join(root, 'link')
    await symlink(app, link, 'junction')
    // 恢复的会话存的是真实路径，项目里存的是用户选的那个
    assert.ok((await projects.save({ id: projectId, name: 'Shop', folders: [link] })).ok)
    for (const [index, folder] of [app, link].entries()) {
        assert.equal(done(await store.add(projectId, `Fact ${index}.`, 'Frontend', { team: folder })).after?.shared, true, folder)
    }
    assert.equal((await readdir(team)).length, 2)
    // 别的文件夹，和已经没有了的，仍然不算
    for (const folder of [root, path.join(root, 'gone')]) {
        assert.equal(done(await store.add(projectId, `From ${folder}.`, 'Frontend', { team: folder })).after?.shared, undefined, folder)
    }
})

test('a bot changes what any bot wrote, on the side where it is, but nothing a person wrote', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, items } = opened
    assert.match(JSON.stringify(await store.remove(projectId, 'Use pnpm.')), /A teammate of the user wrote this memory/)
    assert.match(JSON.stringify(await store.edit(projectId, 'Ship on Fridays.', 'x', 'Frontend')), /The user wrote this memory/)
    assert.match(JSON.stringify(await store.edit(projectId, MINE.text, 'x', 'Frontend')), /The user wrote this memory/)
    assert.match(JSON.stringify(await store.edit(projectId, 'Prices include tax.', MINE.text, 'Frontend')), /already says this/)

    const edited = done(await store.edit(projectId, 'Prices include tax.', 'Prices are net.', 'Frontend'))
    assert.deepEqual(edited.before, find(items, 'Prices include tax.'))
    // 文件名不变，现在是你的 bot 写的了
    assert.deepEqual(edited.after, { text: 'Prices are net.', updatedAt: edited.after?.updatedAt, by: 'Frontend', shared: true, file: 'b.md' })
    assert.deepEqual(find((await store.read(projectId)).items, 'Prices are net.'), edited.after)
    done(await store.remove(projectId, 'Prices are net.'))
    assert.deepEqual(await readTeam(opened), { 'a.md': ANN, 'c.md': HAND })
})

test('undoing a change to the shared memory restores the file, the time and who wrote it', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, items, projects, app } = opened
    const changes = [
        () => store.add(projectId, 'Amounts are in cents.', 'Frontend', { team: app }),
        () => store.edit(projectId, 'Prices include tax.', 'Prices are net.', 'Frontend'),
        () => store.remove(projectId, 'Prices include tax.'),
    ]
    for (const shared of [true, false]) {
        for (const change of changes) {
            const made = done(await change())
            // 中间关掉了共享，也照样能撤销
            await projects.save({ id: projectId, name: 'Shop', folders: [app], shared })
            assert.deepEqual(await store.undo(projectId, made), { ok: true })
            await projects.save({ id: projectId, name: 'Shop', folders: [app], shared: true })
            assert.deepEqual((await store.read(projectId)).items, items)
            const files = await readTeam(opened)
            assert.deepEqual(Object.keys(files), ['a.md', 'b.md', 'c.md'])
            assert.match(files['b.md'] ?? '', /\nby: Ann\nbot: Reviewer\n---\nPrices include tax\.\n$/)
        }
    }
})

test('a shared memory that changed since is left alone', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, app, team } = opened
    const added = done(await store.add(projectId, 'One.', 'Frontend', { team: app }))
    const file = path.join(team, added.after?.file ?? '')
    const text = await readFile(file, 'utf8')
    for (const now of [text.replace('One', 'Two'), text.replace('bot: Frontend\n', ''), '<<<<<<< a\n>>>>>>> b\n']) {
        await writeFile(file, now)
        for (const result of [await store.undo(projectId, added), await store.move(projectId, added)]) assert.ok(!result.ok && result.changed)
        assert.equal(await readFile(file, 'utf8'), now)
    }
    // 用户改了 git 名字，内容没有变
    await writeFile(file, text.replace(YOU, 'Old name'))
    assert.deepEqual(await store.undo(projectId, added), { ok: true })

    // 删掉的又有了：用 git 找回来了，或者别人又写了一条一样的
    const removed = done(await store.remove(projectId, 'Prices include tax.'))
    await writeFile(path.join(team, 'b.md'), 'Something else.')
    assert.equal((await store.undo(projectId, removed)).ok, false)
    await rm(path.join(team, 'b.md'))
    await writeFile(path.join(team, 'z.md'), 'Prices include tax.')
    assert.equal((await store.undo(projectId, removed)).ok, false)
    await rm(path.join(team, 'z.md'))
    assert.deepEqual(await store.undo(projectId, removed), { ok: true })
})

test('what a bot saved can be moved to the other side and back', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId } = opened
    const before = await store.read(projectId)
    const added = done(await store.add(projectId, 'Amounts are in cents.', 'Frontend'))
    const text = (await store.forAgent(projectId)).text

    const toTeam = done(await store.move(projectId, added))
    assert.deepEqual(toTeam.after, { ...added.after, shared: true, file: toTeam.after?.file })
    assert.match((await readTeam(opened))[toTeam.after?.file ?? ''] ?? '', /by: poloking\nbot: Frontend/)
    // 放在哪一边和 agent 没有关系
    assert.equal((await store.forAgent(projectId)).text, text)
    assert.ok(!(await store.undo(projectId, added)).ok)

    const back = done(await store.move(projectId, toTeam))
    assert.deepEqual(back, added)
    assert.deepEqual(await readTeam(opened), { 'a.md': ANN, 'b.md': ANN_BOT, 'c.md': HAND })
    const again = done(await store.move(projectId, back))
    assert.deepEqual(await store.undo(projectId, again), { ok: true })
    assert.deepEqual(await store.read(projectId), before)
})

test('undoing an edit after moving it puts the line back where it came from', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId } = opened
    done(await store.add(projectId, 'Be brief.', 'Frontend'))
    const last = await store.read(projectId)
    assert.ok((await store.save(projectId, [...last.items, { text: 'Last.', updatedAt: TIME }], last.items)).ok)
    const before = await store.read(projectId)

    // 自己的改过以后挪给了团队
    const mine = done(await store.move(projectId, done(await store.edit(projectId, 'Be brief.', 'Be very brief.', 'Frontend'))))
    assert.ok(!mine.before?.shared && mine.after?.shared)
    assert.deepEqual(await store.undo(projectId, mine), { ok: true })
    assert.deepEqual(await store.read(projectId), before)

    // 团队的改过以后挪成了自己的
    const ours = done(await store.move(projectId, done(await store.edit(projectId, 'Prices include tax.', 'Prices are net.', 'Frontend'))))
    assert.ok(ours.before?.shared && !ours.after?.shared)
    assert.deepEqual(Object.keys(await readTeam(opened)), ['a.md', 'c.md'])
    // 又挪回去的，还是原来的文件
    const again = done(await store.move(projectId, ours))
    assert.equal(again.after?.file, 'b.md')
    assert.deepEqual(await store.undo(projectId, done(await store.move(projectId, again))), { ok: true })
    assert.deepEqual(await store.read(projectId), before)
})

test('undoing does not overwrite a file that came back', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, team } = opened
    const moved = done(await store.move(projectId, done(await store.edit(projectId, 'Prices include tax.', 'Prices are net.', 'Frontend'))))
    // 在 git 里撤销了删除
    await writeFile(path.join(team, 'b.md'), ANN_BOT)
    const result = await store.undo(projectId, moved)
    assert.ok(!result.ok && result.changed)
    assert.deepEqual(await readTeam(opened), { 'a.md': ANN, 'b.md': ANN_BOT, 'c.md': HAND })
    assert.ok((await show(opened)).includes('me: Prices are net.'))
})

test('nothing can be moved to a team that is not there any more, but out of it', async (t) => {
    const opened = await openFilled(t)
    const { store, projectId, projects, app } = opened
    const mine = done(await store.add(projectId, 'Be brief.', 'Frontend'))
    const ours = done(await store.add(projectId, 'Amounts are in cents.', 'Frontend', { team: app }))
    const removed = done(await store.remove(projectId, 'Prices include tax.'))
    await projects.save({ id: projectId, name: 'Shop', folders: [app], shared: false })
    const refused = await store.move(projectId, mine)
    assert.ok(!refused.ok && refused.notSharing && !refused.changed)
    assert.ok(!(await store.move(projectId, removed)).ok)
    done(await store.move(projectId, ours))
    assert.deepEqual(await show(opened), ['me: Reply in Chinese.', 'me: Be brief.', 'me: Amounts are in cents.'])
    assert.deepEqual(await readTeam(opened), { 'a.md': ANN, 'c.md': HAND })
    await projects.delete(projectId)
    assert.equal((await store.move(projectId, mine)).ok, false)
})

test('the agent gets one list by time, whichever side a line is on', async (t) => {
    const { store, projectId } = await openFilled(t)
    const { items } = await store.read(projectId)
    const line = (text: string): string => formatMemory([find(items, text)])
    assert.deepEqual(await store.forAgent(projectId), { text: ['Ship on Fridays.', 'Use pnpm.', 'Prices include tax.', MINE.text].map(line).join('\n'), sharing: true })

    // 时间相同的按文字排
    const same: Memory[] = ['b', 'a', 'c', 'B'].map((text) => ({ text, updatedAt: TIME }))
    const text = formatForAgent(same, true)
    assert.equal(text, ['B', 'a', 'b', 'c'].map((item) => `- 2026-12-24 15:30 ${item}`).join('\n'))
    for (const moved of same) {
        const others = same.filter((item) => item !== moved)
        assert.equal(formatForAgent([...others, { ...moved, shared: true, file: 'x.md' }], true), text)
    }
    // 没有共享的，就是 memory.md 里的顺序
    assert.equal(formatForAgent(same, false), formatMemory(same))
})

test('the git name is asked in the main folder', async (t) => {
    const { projects, projectId, app } = await openShared(t)
    const asked: string[] = []
    const store = new MemoryStore(projects, async (folder) => {
        asked.push(folder)
        return undefined
    })
    const added = done(await store.add(projectId, 'Use pnpm.', 'Frontend', { team: app }))
    assert.deepEqual(asked, [app])
    assert.equal(added.after?.person, undefined)
})

test('two bots that write to the team at the same moment both get through', async (t) => {
    const opened = await openShared(t)
    const { store, projectId, team, app } = opened
    await Promise.all(Array.from({ length: 20 }, (_, index) => store.add(projectId, `Fact ${index}.`, 'Frontend', index % 2 ? { team: app } : 'me')))
    assert.equal((await store.read(projectId)).items.length, 20)
    assert.equal((await readdir(team)).length, 10)
    await mkdir(path.join(team, 'folder.md'))
    assert.equal((await store.read(projectId)).items.length, 20)
})

/** 没有选过要不要共享，因为队友共享了才自动用上的项目。团队只有一条，是 Ann 的 bot 写的 */
async function openFollower(t: TestContext): Promise<SharedWorkspace> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const team = path.join(workspace.app, '.agents', 'agent-home', 'memory')
    await putFiles(team, { 'b.md': ANN_BOT })
    return { ...workspace, projectId, team, store: new MemoryStore(workspace.projects, async () => YOU), own: path.join(workspace.dataDir, 'projects', projectId, 'memory.md') }
}

test('a project that only followed the team keeps sharing after its last shared memory is gone', async (t) => {
    const { store, projectId, projects } = await openFollower(t)
    const { items } = await store.read(projectId)
    const removed = await store.save(projectId, [], items)
    assert.ok(removed.ok)
    assert.equal((await store.read(projectId)).sharing, true)
    assert.equal((await projects.get(projectId))?.shared, true)
    // 在页面上点了 Undo
    assert.deepEqual(await store.save(projectId, items, removed.items), { ok: true, items })
})

test('the same when a bot deleted the last one', async (t) => {
    const { store, projectId, app } = await openFollower(t)
    done(await store.remove(projectId, 'Prices include tax.'))
    assert.equal(done(await store.add(projectId, 'Use pnpm.', 'Frontend', { team: app })).after?.shared, true)
})

test('reading, or changing only your own, does not count as choosing to share', async (t) => {
    const { store, projectId, projects, team } = await openFollower(t)
    const { items } = await store.read(projectId)
    assert.ok((await store.save(projectId, [...items, MINE], items)).ok)
    done(await store.add(projectId, 'Say it short.', 'Frontend', 'me'))
    // 队友又都删掉了，拉下来以后就和没有共享过一样
    await rm(team, { recursive: true })
    assert.equal((await projects.get(projectId))?.shared, false)
})

test('a project that only followed the team is told when the folder cannot be opened', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    muteConsole(t, 'warn')
    const { store, projectId, projects, team } = await openFollower(t)
    for (const folder of [team, path.dirname(team)]) {
        await chmod(folder, 0o000)
        const memory = await store.read(projectId)
        await chmod(folder, 0o700)
        // 当成没有共享的话，已有的会话会听说团队的都没有了
        assert.deepEqual(memory, { items: [], sharing: true, sharedFailed: true })
    }
    assert.equal((await store.read(projectId)).sharedFailed, undefined)
    // 窗口里先不先勾上，仍然只看读不读得到
    await chmod(team, 0o000)
    assert.equal((await projects.get(projectId))?.shared, true)
    await chmod(team, 0o700)
})

test('a shared memory that memory.md cannot hold as it is stays with the team', async (t) => {
    const opened = await openShared(t)
    const { store, projectId, team } = opened
    // 都是没有时间的：memory.md 靠时间认出后面是正文，是哪个 bot 写的也写在时间后面
    const files = { 'a.md': '-\n', 'b.md': '2026-01-01 10:00 Release day.\n', 'c.md': '---\nby: Ann\nbot: Reviewer\n---\nPrices include tax.\n' }
    await putFiles(team, files)
    const { items } = await store.read(projectId)
    assert.equal(items.length, 3)
    for (const [index, item] of items.entries()) {
        const { shared: _shared, file: _file, person: _person, ...own } = item
        const saved = await store.save(projectId, items.map((other, at) => (at === index ? own : other)), items)
        assert.ok(!saved.ok && !saved.changed, item.text)
        // 聊天里挪也一样。没有变过，不能说成变过了
        assert.deepEqual(await store.move(projectId, { after: item, at: 0 }), { ok: false, error: 'This memory cannot be written to memory.md as it is.' })
        assert.deepEqual(await readTeam(opened), files)
        assert.deepEqual((await store.read(projectId)).items, items)
    }
    // 有时间的写什么都行
    await putFiles(team, { 'a.md': '---\nupdated: 2026-12-20T09:00+01:00\nbot: Reviewer\n---\n2026-01-01 10:00 -\n' })
    const [first, ...rest] = (await store.read(projectId)).items
    assert.ok(first)
    const { shared: _shared, file: _file, ...own } = first
    const saved = await store.save(projectId, [own, ...rest], [first, ...rest])
    assert.deepEqual(saved.ok && saved.items[0], own)
})

test('a bot that copies the whole line changes that one, also when another has the same text', async (t) => {
    const { store, projectId, team, own } = await openShared(t)
    const start = async (): Promise<string[]> => {
        await writeFile(own, '- 2026-12-01 10:00 [bot: Frontend] Use npm.\n')
        await putFiles(team, { 'a.md': '---\nupdated: 2026-12-20T10:00Z\nby: Ann\nbot: Reviewer\n---\nUse npm.\n' })
        return (await store.forAgent(projectId)).text.split('\n')
    }
    const [mine = '', ours = ''] = await start()
    assert.match(mine, /Frontend/)
    done(await store.edit(projectId, ours, 'Use pnpm.', 'Frontend'))
    assert.deepEqual(await show({ store, projectId } as SharedWorkspace), ['me: Use npm.', 'team: Use pnpm.'])
    await start()
    done(await store.remove(projectId, ` ${ours} `))
    assert.deepEqual(await show({ store, projectId } as SharedWorkspace), ['me: Use npm.'])
    await start()
    done(await store.remove(projectId, mine))
    assert.deepEqual(await show({ store, projectId } as SharedWorkspace), ['team: Use npm.'])
})

test('a file that came back is not replaced by the one that is put back', async (t) => {
    const opened = await openShared(t)
    const { store, projectId, team } = opened
    await putFiles(team, { 'a.md': ANN })
    const { items } = await store.read(projectId)
    const removed = await store.save(projectId, [], items)
    assert.ok(removed.ok)
    // 队友的新版拉下来了，页面也读到了，这时再点 Undo
    const newer = ANN.replace('pnpm', 'pnpm 12')
    await putFiles(team, { 'a.md': newer })
    const now = (await store.read(projectId)).items
    for (const next of [[...items, ...now], [...now, ...items]]) {
        const saved = await store.save(projectId, next, now)
        assert.ok(!saved.ok && saved.changed)
    }
    assert.deepEqual(await readTeam(opened), { 'a.md': newer })
})

test('undoing never deletes a file with a problem', async (t) => {
    const opened = await openShared(t)
    const { store, projectId, team } = opened
    const conflict = '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n'
    await putFiles(team, { 'a.md': conflict })
    const [item] = (await store.read(projectId)).items
    assert.ok(item)
    for (const result of [await store.undo(projectId, { after: item, at: 0 }), await store.move(projectId, { after: item, at: 0 })]) assert.ok(!result.ok)
    assert.deepEqual(await readTeam(opened), { 'a.md': conflict })
})
