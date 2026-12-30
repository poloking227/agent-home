import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { findDataFolder } from '../src/dataFolder.ts'
import { applyFsMocks, createWorkspace, muteConsole, putFiles } from './helpers.ts'

const PROJECT = path.join('projects', '1', 'project.json')

/** root 当作用户目录 */
async function createHome(t: TestContext): Promise<{ home: string; folder: string; old: string }> {
    const { root } = await createWorkspace(t)
    return { home: root, folder: path.join(root, '.hutling'), old: path.join(root, '.agent-home') }
}

/** 接下来每次改名都换成 rename */
function replaceRename(t: TestContext, rename: () => void): void {
    t.mock.method(fs, 'renameSync', rename)
    applyFsMocks(t)
}

test('the first time there is nothing to move, and nothing is created', async (t) => {
    const { home, folder } = await createHome(t)
    assert.equal(findDataFolder(home), folder)
    assert.deepEqual((await readdir(home)).filter((name) => name.startsWith('.')), [])
})

test('data saved under the old name moves to the new one, once', async (t) => {
    const { home, folder, old } = await createHome(t)
    await putFiles(path.join(old, 'projects', '1'), { 'project.json': 'Shop', 'memory.md': 'Use pnpm.' })

    assert.equal(findDataFolder(home), folder)
    assert.equal(await readFile(path.join(folder, PROJECT), 'utf8'), 'Shop')
    assert.equal(await readFile(path.join(folder, 'projects', '1', 'memory.md'), 'utf8'), 'Use pnpm.')
    assert.equal(fs.existsSync(old), false)

    assert.equal(findDataFolder(home), folder)
    assert.equal(await readFile(path.join(folder, PROJECT), 'utf8'), 'Shop')
})

test('with both folders, the new one is used and the old one is left alone', async (t) => {
    const { home, folder, old } = await createHome(t)
    await putFiles(path.join(old, 'projects', '1'), { 'project.json': 'old' })
    await putFiles(path.join(folder, 'projects', '1'), { 'project.json': 'new' })

    assert.equal(findDataFolder(home), folder)
    assert.equal(await readFile(path.join(old, PROJECT), 'utf8'), 'old')
    assert.equal(await readFile(path.join(folder, PROJECT), 'utf8'), 'new')
})

test('when it cannot be renamed, the old folder is still used, and it is tried again next time', async (t) => {
    const { home, folder, old } = await createHome(t)
    await putFiles(path.join(old, 'projects', '1'), { 'project.json': 'Shop' })
    const warnings = muteConsole(t, 'warn')
    await t.test('a file in it is open in another program', (inner) => {
        replaceRename(inner, () => {
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
        })
        assert.equal(findDataFolder(home), old)
        assert.equal(warnings(), 1)
        assert.equal(fs.existsSync(folder), false)
    })

    assert.equal(findDataFolder(home), folder)
    assert.equal(await readFile(path.join(folder, PROJECT), 'utf8'), 'Shop')
})

test('when another window has just renamed it, the new folder is used', async (t) => {
    const { home, folder, old } = await createHome(t)
    await mkdir(old)
    const rename = fs.renameSync
    replaceRename(t, () => {
        rename(old, folder)
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    })
    assert.equal(findDataFolder(home), folder)
})
