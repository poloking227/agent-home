import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { createProject, createWorkspace, muteConsole } from './helpers.ts'

test('nothing saved yet is an empty list, not an error', async (t) => {
    const { projects } = await createWorkspace(t)
    assert.deepEqual(await projects.list(), [])
})

test('a project can be saved, read and changed', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app } = workspace
    const id = await createProject(workspace)
    assert.deepEqual(await projects.get(id), { id, name: 'Shop', folders: [app] })

    assert.deepEqual(await projects.save({ id, name: '  Store ', folders: [app] }), { ok: true, project: { id, name: 'Store', folders: [app] } })
    assert.deepEqual(await projects.list(), [{ id, name: 'Store', folders: [app] }])
})

test('an empty name falls back to the main folder', async (t) => {
    const workspace = await createWorkspace(t)
    const id = await createProject(workspace, '  ')
    assert.equal((await workspace.projects.get(id))?.name, 'app')
})

test('a project with a folder problem is not saved', async (t) => {
    const { projects, app, root } = await createWorkspace(t)
    assert.deepEqual(await projects.save({ name: 'x', folders: [] }), { ok: false, error: 'Add at least one folder.' })
    const saved = await projects.save({ name: 'x', folders: [app, path.join(root, 'gone')] })
    assert.equal(saved.ok, false)
    assert.deepEqual(await projects.list(), [])
})

test('older projects come first', async (t) => {
    const { projects, dataDir, app } = await createWorkspace(t)
    const stored = [
        { id: '00000000-0000-0000-0000-000000000001', name: 'new', createdAt: '2026-12-02T00:00:00.000Z' },
        { id: '00000000-0000-0000-0000-000000000002', name: 'old', createdAt: '2026-12-01T00:00:00.000Z' },
    ]
    for (const project of stored) {
        await mkdir(path.join(dataDir, 'projects', project.id), { recursive: true })
        await writeFile(path.join(dataDir, 'projects', project.id, 'project.json'), JSON.stringify({ ...project, folders: [app] }))
    }
    assert.deepEqual(
        (await projects.list()).map((project) => project.name),
        ['old', 'new'],
    )
})

test('a broken project file only hides that project', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, dataDir, app } = workspace
    const good = await createProject(workspace)
    const createdAt = '2026-12-01T00:00:00.000Z'
    const broken = [
        // 写到一半
        '{"id"',
        // 相对路径：不知道相对于哪里
        (id: string) => JSON.stringify({ id, name: 'x', folders: ['app'], createdAt }),
        // 文件夹被复制过，里面的 id 是另一个项目的
        () => JSON.stringify({ id: good, name: 'x', folders: [app], createdAt }),
    ]
    for (const content of broken) {
        const id = await createProject(workspace)
        await writeFile(path.join(dataDir, 'projects', id, 'project.json'), typeof content === 'string' ? content : content(id))
    }
    const warnings = muteConsole(t, 'warn')
    assert.deepEqual(
        (await projects.list()).map((project) => project.id),
        [good],
    )
    assert.equal(warnings(), broken.length)
})

test('ids that are not ours never reach the file system', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app, dataDir } = workspace
    const id = await createProject(workspace)
    await writeFile(path.join(app, 'index.ts'), '')

    // id 来自网页。拼进路径的话，'../..' 会删到数据目录外面，空的会删掉所有项目
    for (const bad of ['../..', '..', '.', '', `${id}/..`, `${id}/`]) {
        await projects.delete(bad)
        assert.equal(await projects.get(bad), undefined)
        assert.equal(projects.folderOf(bad), undefined)
    }
    assert.deepEqual(await readdir(app), ['index.ts'])
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [id])
})

test('deleting a project keeps the folders of the user', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app, dataDir } = workspace
    const id = await createProject(workspace)
    await writeFile(path.join(app, 'index.ts'), '')
    await projects.delete(id)
    assert.deepEqual(await readdir(app), ['index.ts'])
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
})

test('a project deleted while it is being changed stays deleted', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app, dataDir } = workspace
    const id = await createProject(workspace)
    const [, saved, worked] = await Promise.all([
        projects.delete(id),
        projects.save({ id, name: 'Store', folders: [app] }),
        projects.withProject(id, (folder) => mkdir(path.join(folder, 'bots'), { recursive: true })),
    ])
    assert.deepEqual(saved, { ok: false, error: 'This project no longer exists.' })
    assert.equal(worked, undefined)
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
})

test('changes to one project run one at a time, and a failure does not block the next', async (t) => {
    const { projects } = await createWorkspace(t)
    const steps: string[] = []
    const work =
        (name: string, fail = false) =>
        async () => {
            steps.push(`${name} starts`)
            await new Promise((resolve) => setImmediate(resolve))
            steps.push(`${name} ends`)
            if (fail) throw new Error(name)
        }
    await Promise.allSettled([projects.exclusive('a', work('first', true)), projects.exclusive('a', work('second'))])
    assert.deepEqual(steps, ['first starts', 'first ends', 'second starts', 'second ends'])
})

test('saving leaves no temporary files behind', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app, dataDir } = workspace
    const id = await createProject(workspace)
    await Promise.all(['a', 'b', 'c'].map((name) => projects.save({ id, name, folders: [app] })))
    // 不检查最后留下的是哪个名字：save 先检查文件夹再排队，同时发起时谁先写入不一定
    assert.ok(await projects.get(id))
    assert.deepEqual(await readdir(path.join(dataDir, 'projects', id)), ['project.json'])
})
