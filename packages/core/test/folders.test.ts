import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { checkFolders, isInside, isSameFolder } from '../src/folders.ts'
import { createWorkspace } from './helpers.ts'

test('isInside compares whole folder names, not text prefixes', () => {
    const app = path.resolve('/work/app')
    assert.equal(isInside(path.join(app, 'src'), app), true)
    assert.equal(isInside(path.join(app, '..config'), app), true)
    assert.equal(isInside(app, app), false)
    assert.equal(isInside(path.resolve('/work'), app), false)
    assert.equal(isInside(path.resolve('/work/app-old'), app), false)
})

test('separate folders are fine', async (t) => {
    const { root, dataDir, app } = await createWorkspace(t)
    const api = path.join(root, 'app-api')
    await mkdir(api)
    assert.deepEqual(await checkFolders([app, api], dataDir), [null, null])
})

test('nested folders are reported on the one added later', async (t) => {
    const { dataDir, app } = await createWorkspace(t)
    const src = path.join(app, 'src')
    await mkdir(src)
    const message = 'src is inside app, which is also in this project. Remove one of them.'
    assert.deepEqual(await checkFolders([app, src], dataDir), [null, message])
    assert.deepEqual(await checkFolders([src, app], dataDir), [null, message])
})

test('the same folder reached through a link counts as a duplicate', async (t) => {
    const { root, dataDir, app } = await createWorkspace(t)
    const link = path.join(root, 'link')
    // junction 只对 Windows 有作用：普通的符号链接在那里要管理员权限才能建
    await symlink(app, link, 'junction')
    assert.deepEqual(await checkFolders([app, link], dataDir), [null, 'link is already in this project.'])
})

test('the same folder in different letter case counts as a duplicate', async (t) => {
    const { root, dataDir, app } = await createWorkspace(t)
    const upper = path.join(root, 'APP')
    // 要看磁盘，不能看系统：macOS 的磁盘也可以格式化成区分大小写的，那时 APP 是另一个文件夹
    if (!existsSync(upper)) return t.skip('file names are case sensitive on this disk')
    assert.deepEqual(await checkFolders([app, upper], dataDir), [null, 'APP is already in this project.'])
})

test('missing folders, files and relative paths are rejected', async (t) => {
    const { root, dataDir } = await createWorkspace(t)
    const file = path.join(root, 'notes.txt')
    await writeFile(file, '')
    for (const problem of await checkFolders([path.join(root, 'gone'), file, 'app'], dataDir)) assert.match(problem ?? '', /could not be found/)
})

test('folders must not overlap the data folder, even before it exists', async (t) => {
    const { root, dataDir } = await createWorkspace(t)
    assert.match((await checkFolders([root], dataDir))[0] ?? '', /contains the folder where Agent Home keeps its own data/)

    const inside = path.join(dataDir, 'projects')
    await mkdir(inside, { recursive: true })
    for (const problem of await checkFolders([dataDir, inside], dataDir)) assert.match(problem ?? '', /is where Agent Home keeps its own data/)
    assert.match((await checkFolders([root], dataDir))[0] ?? '', /contains the folder where Agent Home keeps its own data/)
})

test('two ways to write the same folder are the same folder', async (t) => {
    const { root, app } = await createWorkspace(t)
    const link = path.join(root, 'link')
    await symlink(app, link, 'junction')
    assert.equal(await isSameFolder(app, link), true)
    assert.equal(await isSameFolder(link, app + path.sep), true)
    assert.equal(await isSameFolder(app, root), false)
    // 找不到的，只有写法一样才算
    const gone = path.join(root, 'gone')
    assert.equal(await isSameFolder(gone, gone), true)
    for (const other of [app, path.join(root, 'also gone'), '', 'gone']) assert.equal(await isSameFolder(gone, other), false)
})
