import assert from 'node:assert/strict'
import fs from 'node:fs'
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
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

/** 这个测试里，把 fs 的一个函数换掉 */
function replace(t: TestContext, name: 'renameSync' | 'statSync', implementation: (file: string) => unknown): void {
    t.mock.method(fs, name, implementation as () => undefined)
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

test('a new folder without any data does not hide the old one', async (t) => {
    const { home, folder, old } = await createHome(t)
    await putFiles(path.join(old, 'projects', '1'), { 'project.json': 'Shop' })
    muteConsole(t, 'warn')
    // 空的能直接换掉，Windows 上不行；里面有别的东西的哪里都不行。换不掉就接着用旧的
    const cases: Record<string, string>[] = [{}, { 'notes.txt': 'mine' }]
    for (const files of cases) {
        await putFiles(folder, files)
        assert.equal(await readFile(path.join(findDataFolder(home), PROJECT), 'utf8'), 'Shop')
        if (!fs.existsSync(old)) await rename(folder, old)
    }
    assert.equal(await readFile(path.join(folder, 'notes.txt'), 'utf8'), 'mine')
})

test('something else that has the old name is left alone', async (t) => {
    const { home, folder, old } = await createHome(t)
    await writeFile(old, 'a file of the user')
    assert.equal(findDataFolder(home), folder)
    assert.equal(await readFile(old, 'utf8'), 'a file of the user')

    await rm(old)
    await putFiles(old, { 'notes.txt': 'mine' })
    assert.equal(findDataFolder(home), folder)
    assert.deepEqual(await readdir(old), ['notes.txt'])

    await putFiles(old, { projects: 'not a folder' })
    assert.equal(findDataFolder(home), folder)
    assert.deepEqual((await readdir(old)).sort(), ['notes.txt', 'projects'])
})

test('a folder that cannot be opened is not mistaken for one without data', async (t) => {
    const { home, folder, old } = await createHome(t)
    await putFiles(path.join(old, 'projects', '1'), { 'project.json': 'Shop' })
    const { statSync } = fs
    replace(t, 'statSync', (file) => {
        if (file.startsWith(old)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        return statSync(file)
    })
    // 打不开也能改名。读项目时会说明打不开，不会像第一次用那样是空的
    assert.equal(findDataFolder(home), folder)
    assert.equal(await readFile(path.join(folder, PROJECT), 'utf8'), 'Shop')
})

test('when it cannot be renamed, the old folder is still used, and it is tried again next time', async (t) => {
    const { home, folder, old } = await createHome(t)
    await putFiles(path.join(old, 'projects', '1'), { 'project.json': 'Shop' })
    const warnings = muteConsole(t, 'warn')
    await t.test('a file in it is open in another program', (inner) => {
        replace(inner, 'renameSync', () => {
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
    await putFiles(path.join(old, 'projects', '1'), { 'project.json': 'Shop' })
    const { renameSync } = fs
    replace(t, 'renameSync', () => {
        renameSync(old, folder)
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    })
    assert.equal(findDataFolder(home), folder)
})
