import assert from 'node:assert/strict'
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { followsTeam, hasSharedContent, locate } from '../src/teamFolder.ts'
import { createProject, createWorkspace, putFiles } from './helpers.ts'

/** 主文件夹里有没有团队的内容，记忆和文档都要看。文件夹怎么找在 teamMemory.test.ts 里 */

type Opened = { main: string; root: string; memory: string; docs: string; check: () => Promise<[found: boolean, follows: boolean]> }

async function openFolders(t: TestContext): Promise<Opened> {
    const { app, root } = await createWorkspace(t)
    const folder = path.join(app, '.agents', 'agent-home')
    return { main: app, root, memory: path.join(folder, 'memory'), docs: path.join(folder, 'docs'), check: async () => [await hasSharedContent(app), await followsTeam(app)] }
}

const cannotLock = process.platform === 'win32' || process.getuid?.() === 0

test('either memory or docs is content of the team', async (t) => {
    const { memory, docs, check } = await openFolders(t)
    assert.deepEqual(await check(), [false, false])
    for (const folder of [memory, docs]) {
        await putFiles(folder, { 'a.md': '' })
        assert.deepEqual(await check(), [true, true], folder)
        await rm(folder, { recursive: true })
    }
})

test('only files that can be a doc count', async (t) => {
    const { docs, check, root } = await openFolders(t)
    await putFiles(docs, { '.hidden.md': '', 'notes.txt': '', [`.${'x'.repeat(8)}.tmp`]: '' })
    await mkdir(path.join(docs, 'Folder.md'))
    if (process.platform !== 'win32') {
        await putFiles(docs, { 'Bad\nname.md': '' })
        await writeFile(path.join(root, 'secret.md'), '')
        await symlink(path.join(root, 'secret.md'), path.join(docs, 'Link.md'))
    }
    assert.deepEqual(await check(), [false, false])
    await putFiles(docs, { '优惠券规则.md': '' })
    assert.deepEqual(await check(), [true, true])
})

test('a problem with one of them does not hide what the other has', { skip: cannotLock }, async (t) => {
    for (const [broken, other] of [['memory', 'docs'], ['docs', 'memory']] as const) {
        const opened = await openFolders(t)
        const { check, root } = opened
        await putFiles(opened[broken], { 'a.md': '' })
        await chmod(opened[broken], 0)
        // 只有它，又打不开：算共享着，之后会说读不出来
        const alone = await check()
        await putFiles(opened[other], { 'a.md': '' })
        const both = await check()
        await chmod(opened[broken], 0o700)
        assert.deepEqual([alone, both], [[false, true], [true, true]], broken)

        // 链接指到仓库外面的不算，也不影响另一样，不管另一样是有、没有还是打不开
        await rm(opened[broken], { recursive: true })
        await putFiles(path.join(root, 'outside'), { 'a.md': '' })
        await symlink(path.join(root, 'outside'), opened[broken])
        assert.deepEqual(await check(), [true, true], broken)
        await chmod(opened[other], 0)
        const locked = await check()
        await chmod(opened[other], 0o700)
        assert.deepEqual(locked, [false, true], broken)
        await rm(opened[other], { recursive: true })
        assert.deepEqual(await check(), [false, false], broken)
    }
})

test('a project shares when the repository has only docs of the team', async (t) => {
    const workspace = await createWorkspace(t)
    const id = await createProject(workspace)
    const { projects, app } = workspace
    assert.equal((await projects.get(id))?.shared, false)
    await putFiles(path.join(app, '.agents', 'agent-home', 'docs'), { 'Rules.md': '' })
    assert.equal((await projects.get(id))?.shared, true)
})

test('the real path of the main folder is given together with the folder', async (t) => {
    const { main, root, docs } = await openFolders(t)
    await symlink(main, path.join(root, 'link'), 'junction')
    assert.deepEqual(await locate(path.join(root, 'link'), 'docs'), { root: main, folder: docs, exists: false })
    await mkdir(docs, { recursive: true })
    assert.deepEqual(await locate(path.join(root, 'link'), 'docs'), { root: main, folder: docs, exists: true })
})
