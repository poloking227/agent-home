import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Memory, MemoryChange } from '../src/memory.ts'
import { MemoryStore, type ChangeMemoryResult } from '../src/memoryStore.ts'
import { createProject, createWorkspace, type Workspace } from './helpers.ts'

const TIME = new Date(2026, 11, 24, 15, 30).getTime()
const CENTS = { text: 'Amounts are stored in cents.', updatedAt: TIME }
const PNPM = { text: 'Use pnpm.', updatedAt: TIME }

type Opened = Workspace & { projectId: string; store: MemoryStore; file: string }

/** 没有共享的项目。共享的在 sharedMemory.test.ts 里 */
async function openProject(t: TestContext): Promise<Opened> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new MemoryStore(workspace.projects, () => assert.fail('A project that is not shared has no need for the git name.'))
    return { ...workspace, projectId, store, file: path.join(workspace.dataDir, 'projects', projectId, 'memory.md') }
}

/** 只要那些条目。没有共享的项目，界面看到的一定是没有共享 */
async function readItems(store: MemoryStore, projectId: string): Promise<Memory[]> {
    const { items, ...rest } = await store.read(projectId)
    assert.deepEqual(rest, { sharing: false })
    return items
}

test('a new project has no memory', async (t) => {
    const { store, projectId } = await openProject(t)
    assert.deepEqual(await readItems(store, projectId), [])
})

test('memories are saved as plain lines and read back in order', async (t) => {
    const { store, projectId, file } = await openProject(t)
    assert.deepEqual(await store.save(projectId, [CENTS, { text: ' Use\npnpm. ', updatedAt: TIME + 1_000 }], []), { ok: true, items: [CENTS, PNPM] })
    assert.equal(await readFile(file, 'utf8'), '- 2026-12-24 15:30 Amounts are stored in cents.\n- 2026-12-24 15:30 Use pnpm.\n')
    assert.deepEqual(await readItems(store, projectId), [CENTS, PNPM])

    assert.deepEqual(await store.save(projectId, [], [CENTS, PNPM]), { ok: true, items: [] })
    assert.deepEqual(await readItems(store, projectId), [])
})

test('a change made elsewhere is not overwritten', async (t) => {
    const { store, projectId, file } = await openProject(t)
    await store.save(projectId, [CENTS], [])
    await writeFile(file, 'Written by hand.\n')
    const saved = await store.save(projectId, [CENTS, PNPM], [CENTS])
    assert.ok(!saved.ok && saved.changed)
    assert.equal(await readFile(file, 'utf8'), 'Written by hand.\n')

    // 重新读过以后就能保存
    assert.ok((await store.save(projectId, [{ text: 'Written by hand.' }, PNPM], await readItems(store, projectId))).ok)
})

test('a file that cannot be read is an error, not an empty memory', async (t) => {
    const { store, projectId, file } = await openProject(t)
    // GBK 编码的"金额"，按 UTF-8 读出来是乱码
    const gbk = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
    await writeFile(file, gbk)
    await assert.rejects(readItems(store, projectId))
    await assert.rejects(store.save(projectId, [PNPM], []))
    assert.deepEqual(await readFile(file), gbk)
})

test('a folder in place of the file is an error too', async (t) => {
    const { store, projectId, file } = await openProject(t)
    await mkdir(file)
    await assert.rejects(readItems(store, projectId))
})

test('the byte order mark some editors add is not part of the text', async (t) => {
    const { store, projectId, file } = await openProject(t)
    await writeFile(file, '\ufeff- Use pnpm.\r\n')
    assert.deepEqual(await readItems(store, projectId), [{ text: 'Use pnpm.' }])
})

test('a new chat that starts right after saving gets the new memory', async (t) => {
    const { store, projectId } = await openProject(t)
    const saving = store.save(projectId, [CENTS], [])
    assert.deepEqual(await readItems(store, projectId), [CENTS])
    await saving
})

test('memory cannot be saved into a deleted project', async (t) => {
    const { store, projects, projectId, dataDir } = await openProject(t)
    await projects.delete(projectId)
    await assert.rejects(readItems(store, projectId), /no longer exists/)
    assert.deepEqual(await store.save(projectId, [CENTS], []), { ok: false, error: 'This project no longer exists.' })
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
    await assert.rejects(store.read('../..'), /no longer exists/)
})

/** 正在写的这一分钟，和写进文件的一样精确 */
const thisMinute = (): number => Math.floor(Date.now() / 60_000) * 60_000
/** 改成了的，没改成就报错 */
function done(result: ChangeMemoryResult): MemoryChange {
    assert.ok(result.ok, JSON.stringify(result))
    return result.change
}

test('a bot adds a memory at the end, with its name', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: TIME + 42_000 })
    const { store, projectId, file } = await openProject(t)
    await store.save(projectId, [CENTS], [])
    const added = await store.add(projectId, ' Prices\ninclude tax. ', 'Frontend')
    const item = { text: 'Prices include tax.', updatedAt: TIME, by: 'Frontend' }
    assert.deepEqual(added, { ok: true, change: { after: item, at: 1 }, before: [CENTS], items: [CENTS, item], sharing: false })
    assert.equal(await readFile(file, 'utf8'), '- 2026-12-24 15:30 Amounts are stored in cents.\n- 2026-12-24 15:30 [bot: Frontend] Prices include tax.\n')
})

test('a bot cannot add nothing, something too long, or the same thing twice', async (t) => {
    const { store, projectId } = await openProject(t)
    await store.save(projectId, [CENTS], [])
    for (const [text, reason] of [[' \n ', /empty/], ['x'.repeat(501), /within 500 characters/], [CENTS.text, /already says this/]] as const) {
        const result = await store.add(projectId, text, 'Frontend')
        assert.match(result.ok ? '' : result.error, reason)
    }
    assert.ok((await store.add(projectId, 'x'.repeat(500), 'Frontend')).ok)
    assert.equal((await readItems(store, projectId)).length, 2)
})

test('a bot changes and deletes what a bot wrote, but not what the user wrote', async (t) => {
    const { store, projectId } = await openProject(t)
    await store.save(projectId, [CENTS], [])
    done(await store.add(projectId, 'Prices include tax.', 'Frontend'))
    for (const result of [await store.edit(projectId, CENTS.text, 'Amounts are in dollars.', 'Frontend'), await store.remove(projectId, CENTS.text)]) {
        assert.match(result.ok ? '' : result.error, /The user wrote this/)
    }
    // 别的 bot 写的也能改，改完算它的
    const before = (await readItems(store, projectId))[1]
    assert.deepEqual(done(await store.edit(projectId, 'Prices include tax.', 'Prices do not include tax.', 'Reviewer')), { before, after: { text: 'Prices do not include tax.', updatedAt: thisMinute(), by: 'Reviewer' }, at: 1 })
    done(await store.remove(projectId, 'Prices do not include tax.'))
    assert.deepEqual(await readItems(store, projectId), [CENTS])
    assert.match(JSON.stringify(await store.remove(projectId, 'Prices do not include tax.')), /no memory with this text/)
})

test('a bot may copy the whole line, with its time and name', async (t) => {
    const { store, projectId, file } = await openProject(t)
    done(await store.add(projectId, 'Prices include tax.', 'Frontend'))
    done(await store.edit(projectId, (await readFile(file, 'utf8')).trim(), 'Use pnpm.', 'Frontend'))
    assert.equal((await readItems(store, projectId))[0]?.text, 'Use pnpm.')
})

test('a memory the user changed belongs to the user', async (t) => {
    const { store, projectId } = await openProject(t)
    done(await store.add(projectId, 'Prices include tax.', 'Frontend'))
    const written = await readItems(store, projectId)
    // 界面保存时，改过的那条没有 by
    assert.ok((await store.save(projectId, [{ text: 'All prices include tax.', updatedAt: TIME }], written)).ok)
    assert.match(JSON.stringify(await store.remove(projectId, 'All prices include tax.')), /The user wrote this/)
})

test('undoing puts everything back, with the time and the name it had', async (t) => {
    const { store, projectId } = await openProject(t)
    const first = { text: 'Prices include tax.', updatedAt: TIME, by: 'Frontend' }
    const items = [first, CENTS, PNPM]
    assert.ok((await store.save(projectId, items, [])).ok)
    const changes = [
        () => store.add(projectId, 'Ship on Fridays.', 'Reviewer'),
        () => store.edit(projectId, first.text, 'Prices do not include tax.', 'Reviewer'),
        () => store.remove(projectId, first.text),
    ]
    for (const change of changes) {
        const made = done(await change())
        assert.notDeepEqual(await readItems(store, projectId), items)
        assert.deepEqual(await store.undo(projectId, made), { ok: true })
        assert.deepEqual(await readItems(store, projectId), items)
    }
})

test('undoing still finds the memory after others were added or deleted', async (t) => {
    const { store, projectId } = await openProject(t)
    await store.save(projectId, [CENTS, PNPM], [])
    const added = done(await store.add(projectId, 'Prices include tax.', 'Frontend'))
    const now = await readItems(store, projectId)
    await store.save(projectId, now.slice(1), now)
    assert.deepEqual(await store.undo(projectId, added), { ok: true })
    assert.deepEqual(await readItems(store, projectId), [PNPM])

    // 删掉的那条原来的位置已经没有了，放在最后
    done(await store.add(projectId, 'Prices include tax.', 'Frontend'))
    const removed = done(await store.remove(projectId, 'Prices include tax.'))
    await store.save(projectId, [], [PNPM])
    assert.deepEqual(await store.undo(projectId, removed), { ok: true })
    assert.deepEqual((await readItems(store, projectId)).map(({ text }) => text), ['Prices include tax.'])
})

test('a memory that changed since is left alone', async (t) => {
    const { store, projectId } = await openProject(t)
    const added = done(await store.add(projectId, 'Prices include tax.', 'Frontend'))
    const edited = done(await store.edit(projectId, 'Prices include tax.', 'Prices are net.', 'Frontend'))
    const removed = done(await store.remove(projectId, 'Prices are net.'))
    await store.save(projectId, [{ text: 'Prices are net.', updatedAt: TIME }], [])
    for (const change of [added, edited, removed]) {
        const result = await store.undo(projectId, change)
        assert.ok(!result.ok && result.changed)
    }
    assert.deepEqual(await readItems(store, projectId), [{ text: 'Prices are net.', updatedAt: TIME }])
})

test('two bots that write at the same moment both get through', async (t) => {
    const { store, projectId } = await openProject(t)
    await Promise.all(Array.from({ length: 20 }, (_, index) => store.add(projectId, `Fact ${index}.`, 'Frontend')))
    assert.equal((await readItems(store, projectId)).length, 20)
})

test('a bot cannot write into a deleted project or over a file that cannot be read', async (t) => {
    const { store, projects, projectId, file } = await openProject(t)
    const gbk = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
    await writeFile(file, gbk)
    await assert.rejects(store.add(projectId, 'Use pnpm.', 'Frontend'))
    assert.deepEqual(await readFile(file), gbk)
    await projects.delete(projectId)
    assert.deepEqual(await store.add(projectId, 'Use pnpm.', 'Frontend'), { ok: false, error: 'This project no longer exists.' })
})
