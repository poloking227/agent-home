import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { MemoryStore } from '../src/memoryStore.ts'
import { createProject, createWorkspace, type Workspace } from './helpers.ts'

const TIME = new Date(2026, 11, 24, 15, 30).getTime()
const CENTS = { text: 'Amounts are stored in cents.', updatedAt: TIME }
const PNPM = { text: 'Use pnpm.', updatedAt: TIME }

type Opened = Workspace & { projectId: string; store: MemoryStore; file: string }

async function openProject(t: TestContext): Promise<Opened> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    return { ...workspace, projectId, store: new MemoryStore(workspace.projects), file: path.join(workspace.dataDir, 'projects', projectId, 'memory.md') }
}

test('a new project has no memory', async (t) => {
    const { store, projectId } = await openProject(t)
    assert.deepEqual(await store.read(projectId), [])
})

test('memories are saved as plain lines and read back in order', async (t) => {
    const { store, projectId, file } = await openProject(t)
    assert.deepEqual(await store.save(projectId, [CENTS, { text: ' Use\npnpm. ', updatedAt: TIME + 1_000 }], []), { ok: true, items: [CENTS, PNPM] })
    assert.equal(await readFile(file, 'utf8'), '- 2026-12-24 15:30 Amounts are stored in cents.\n- 2026-12-24 15:30 Use pnpm.\n')
    assert.deepEqual(await store.read(projectId), [CENTS, PNPM])

    assert.deepEqual(await store.save(projectId, [], [CENTS, PNPM]), { ok: true, items: [] })
    assert.deepEqual(await store.read(projectId), [])
})

test('a change made elsewhere is not overwritten', async (t) => {
    const { store, projectId, file } = await openProject(t)
    await store.save(projectId, [CENTS], [])
    await writeFile(file, 'Written by hand.\n')
    const saved = await store.save(projectId, [CENTS, PNPM], [CENTS])
    assert.ok(!saved.ok && saved.changed)
    assert.equal(await readFile(file, 'utf8'), 'Written by hand.\n')

    // 重新读过以后就能保存
    assert.ok((await store.save(projectId, [{ text: 'Written by hand.' }, PNPM], await store.read(projectId))).ok)
})

test('a file that cannot be read is an error, not an empty memory', async (t) => {
    const { store, projectId, file } = await openProject(t)
    // GBK 编码的"金额"，按 UTF-8 读出来是乱码
    const gbk = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
    await writeFile(file, gbk)
    await assert.rejects(store.read(projectId))
    await assert.rejects(store.save(projectId, [PNPM], []))
    assert.deepEqual(await readFile(file), gbk)
})

test('a folder in place of the file is an error too', async (t) => {
    const { store, projectId, file } = await openProject(t)
    await mkdir(file)
    await assert.rejects(store.read(projectId))
})

test('the byte order mark some editors add is not part of the text', async (t) => {
    const { store, projectId, file } = await openProject(t)
    await writeFile(file, '\ufeff- Use pnpm.\r\n')
    assert.deepEqual(await store.read(projectId), [{ text: 'Use pnpm.' }])
})

test('a new chat that starts right after saving gets the new memory', async (t) => {
    const { store, projectId } = await openProject(t)
    const saving = store.save(projectId, [CENTS], [])
    assert.deepEqual(await store.read(projectId), [CENTS])
    await saving
})

test('memory cannot be saved into a deleted project', async (t) => {
    const { store, projects, projectId, dataDir } = await openProject(t)
    await projects.delete(projectId)
    await assert.rejects(store.read(projectId), /no longer exists/)
    assert.deepEqual(await store.save(projectId, [CENTS], []), { ok: false, error: 'This project no longer exists.' })
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
    await assert.rejects(store.read('../..'), /no longer exists/)
})
