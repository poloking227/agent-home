import assert from 'node:assert/strict'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { createProject, createWorkspace, muteConsole, putFiles } from './helpers.ts'

test('nothing saved yet is an empty list, not an error', async (t) => {
    const { projects } = await createWorkspace(t)
    assert.deepEqual(await projects.list(), [])
})

test('a project can be saved, read and changed', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app } = workspace
    const id = await createProject(workspace)
    assert.deepEqual(await projects.get(id), { id, name: 'Shop', folders: [app], shared: false })

    assert.deepEqual(await projects.save({ id, name: '  Store ', folders: [app], shared: false }), { ok: true, project: { id, name: 'Store', folders: [app], shared: false } })
    assert.deepEqual(await projects.list(), [{ id, name: 'Store', folders: [app], shared: false }])
})

test('an empty name falls back to the main folder', async (t) => {
    const workspace = await createWorkspace(t)
    const id = await createProject(workspace, '  ')
    assert.equal((await workspace.projects.get(id))?.name, 'app')
})

test('a project with a folder problem is not saved', async (t) => {
    const { projects, app, root } = await createWorkspace(t)
    assert.deepEqual(await projects.save({ name: 'x', folders: [], shared: false }), { ok: false, error: 'Add at least one folder.' })
    const saved = await projects.save({ name: 'x', folders: [app, path.join(root, 'gone')], shared: false })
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

test('a project shares when the user chose so, or when the team already does', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app, dataDir } = workspace
    const team = path.join(app, '.agents', 'agent-home', 'memory')
    const id = await createProject(workspace)
    const file = path.join(dataDir, 'projects', id, 'project.json')
    const stored = async (): Promise<unknown> => (JSON.parse(await readFile(file, 'utf8')) as { shared?: unknown }).shared
    const isShared = async (): Promise<boolean | undefined> => {
        assert.deepEqual(await projects.list(), [await projects.get(id)])
        return (await projects.get(id))?.shared
    }
    /** 在设置窗口里保存，返回存下来的 */
    const choose = async (shared: boolean): Promise<unknown> => {
        assert.deepEqual(await projects.save({ id, name: 'Shop', folders: [app], shared }), { ok: true, project: { id, name: 'Shop', folders: [app], shared } })
        assert.equal(await isShared(), shared)
        return stored()
    }

    /** 在设置窗口里只改名字，没有点过勾，返回存下来的 */
    const rename = async (name: string): Promise<unknown> => {
        const shared = await isShared()
        assert.deepEqual(await projects.save({ id, name, folders: [app] }), { ok: true, project: { id, name, folders: [app], shared } })
        return stored()
    }

    // 没有点过：队友共享以后自动用上
    assert.deepEqual(Object.keys(JSON.parse(await readFile(file, 'utf8')) as object), ['id', 'name', 'folders', 'createdAt'])
    assert.equal(await isShared(), false)
    assert.equal(await rename('Store'), undefined)
    await putFiles(team, { 'a.md': 'Use pnpm.' })
    assert.equal(await isShared(), true)
    // 窗口开着时内容刚好拉下来了，或者又没有了，只改了名字的话都不算选过
    assert.equal(await rename('Shop'), undefined)
    assert.equal(await isShared(), true)

    // 有内容还是不要，就记下来，以后内容没了又有了也一样
    assert.equal(await choose(false), false)
    await rm(team, { recursive: true })
    assert.equal(await rename('Shop'), false)
    await putFiles(team, { 'a.md': 'Use pnpm.' })
    assert.equal(await isShared(), false)

    // 勾上以后，还没有内容时也是共享着的
    assert.equal(await choose(true), true)
    await rm(team, { recursive: true })
    assert.equal(await rename('Shop'), true)
    // 又去掉了，是明确选过不用的：还没有内容也要记下来，否则队友一共享就又自动打开了
    assert.equal(await choose(false), false)
    await putFiles(team, { 'a.md': 'Use pnpm.' })
    assert.equal(await isShared(), false)

    // 新建时也一样，没点过的跟着团队
    for (const shared of [true, false, undefined]) {
        const saved = await projects.save({ name: 'New', folders: [app], shared })
        assert.ok(saved.ok && saved.project.shared === (shared ?? true))
        assert.equal((await projects.get(saved.project.id))?.shared, shared ?? true)
    }
    // 改设定从不动团队的文件
    assert.deepEqual(await readdir(team), ['a.md'])
})

test('sharing can be turned off while the folder of the team cannot be opened', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app } = workspace
    const team = path.join(app, '.agents', 'agent-home', 'memory')
    const id = await createProject(workspace)
    await putFiles(team, { 'a.md': 'Use pnpm.' })
    await chmod(team, 0o000)
    const before = (await projects.get(id))?.shared
    const saved = await projects.save({ id, name: 'Shop', folders: [app], shared: false })
    const created = await projects.save({ name: 'New', folders: [app], shared: false })
    // 改回来，否则测试结束时删不掉
    await chmod(team, 0o700)
    assert.equal(before, true)
    assert.ok(saved.ok && created.ok)
    for (const { project } of [saved, created]) assert.equal((await projects.get(project.id))?.shared, false)
})

test('a project file from before sharing, or with a broken choice, counts as not chosen', async (t) => {
    const workspace = await createWorkspace(t)
    const { projects, app, dataDir } = workspace
    const id = await createProject(workspace)
    const file = path.join(dataDir, 'projects', id, 'project.json')
    const old = JSON.parse(await readFile(file, 'utf8')) as object
    for (const extra of [{}, { shared: 'yes' }, { shared: null }, { shared: 1 }]) {
        await writeFile(file, JSON.stringify({ ...old, ...extra }))
        assert.deepEqual(await projects.get(id), { id, name: 'Shop', folders: [app], shared: false })
    }
    await putFiles(path.join(app, '.agents', 'agent-home', 'memory'), { 'a.md': 'Use pnpm.' })
    assert.equal((await projects.get(id))?.shared, true)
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
        projects.save({ id, name: 'Store', folders: [app], shared: false }),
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
    await Promise.all(['a', 'b', 'c'].map((name) => projects.save({ id, name, folders: [app], shared: false })))
    // 不检查最后留下的是哪个名字：save 先检查文件夹再排队，同时发起时谁先写入不一定
    assert.ok(await projects.get(id))
    assert.deepEqual(await readdir(path.join(dataDir, 'projects', id)), ['project.json'])
})
