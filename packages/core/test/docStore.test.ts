import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import fs, { mkdir, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { SaveDocResult } from '../src/doc.ts'
import { DocStore, isDoc } from '../src/docStore.ts'
import { ProjectStore } from '../src/projectStore.ts'
import { createProject, createWorkspace, muteConsole, type Workspace } from './helpers.ts'

const TAKEN: SaveDocResult = { ok: false, error: 'Another doc already has this title.' }
const CHANGED: SaveDocResult = { ok: false, changed: true, error: 'This doc was changed outside Agent Home after you opened it. Saving now replaces that version.' }
const DELETED: SaveDocResult = { ok: false, changed: true, error: 'This doc was deleted outside Agent Home after you opened it. Saving now creates it again.' }

type Opened = Workspace & {
    projectId: string
    store: DocStore
    /** 文档所在的文件夹，一开始不存在 */
    folder: string
    titles: () => Promise<string[]>
}

async function openProject(t: TestContext): Promise<Opened> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new DocStore(workspace.projects)
    const folder = path.join(workspace.dataDir, 'projects', projectId, 'docs')
    return { ...workspace, projectId, store, folder, titles: async () => (await store.list(projectId)).map((doc) => doc.title) }
}

/** 直接写进文件夹里，和用户自己放进去的一样 */
async function putFiles(folder: string, files: Record<string, string | Uint8Array>): Promise<void> {
    await mkdir(folder, { recursive: true })
    for (const [name, content] of Object.entries(files)) await writeFile(path.join(folder, name), content)
}

/** 用 t.mock 换掉 fs 的函数以后调用，测试结束时恢复。docStore.ts 里 import 进来的名字不会自己跟着换 */
function applyFsMocks(t: TestContext): void {
    syncBuiltinESMExports()
    t.after(() => {
        t.mock.restoreAll()
        syncBuiltinESMExports()
    })
}

test('a new project has no docs', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    assert.deepEqual(await store.list(projectId), [])
    assert.equal(existsSync(folder), false)
})

test('a doc can be created, read, changed and deleted', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    const created = await store.save(projectId, { title: ' Coupon rules ', text: '# Rules\n' })
    assert.ok(created.ok)
    assert.equal(created.doc.title, 'Coupon rules')
    assert.equal(await readFile(path.join(folder, 'Coupon rules.md'), 'utf8'), '# Rules\n')
    assert.deepEqual(await store.list(projectId), [created.doc])
    assert.equal(await store.read(projectId, 'Coupon rules'), '# Rules\n')

    const changed = await store.save(projectId, { title: 'Coupon rules', text: '' }, { title: 'Coupon rules', text: '# Rules\n' })
    assert.ok(changed.ok)
    assert.deepEqual(await store.list(projectId), [changed.doc])
    // 空的也是一篇文档，不能当成不存在
    assert.equal(await store.read(projectId, 'Coupon rules'), '')

    await store.delete(projectId, 'Coupon rules')
    assert.deepEqual(await readdir(folder), [])
    await assert.rejects(store.read(projectId, 'Coupon rules'), /This doc no longer exists/)
    // 已经没有了，再删一次不是错误
    await store.delete(projectId, 'Coupon rules')
})

test('only the user can open the files', async (t) => {
    if (process.platform === 'win32') return t.skip('Windows has no such permissions')
    const { store, projectId, folder } = await openProject(t)
    await store.save(projectId, { title: 'Notes', text: '' })
    assert.equal((await stat(folder)).mode & 0o777, 0o700)
    assert.equal((await stat(path.join(folder, 'Notes.md'))).mode & 0o777, 0o600)
})

test('the latest change comes first, then it goes by title', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    // 单位是秒。不到一毫秒的部分去掉，不四舍五入
    const times = { Old: 100, a: 200, B: 200, New: 300.0009 }
    for (const [title, time] of Object.entries(times)) {
        await putFiles(folder, { [`${title}.md`]: '' })
        await utimes(path.join(folder, `${title}.md`), time, time)
    }
    assert.deepEqual(await store.list(projectId), [
        { title: 'New', updatedAt: 300_000 },
        // 按字母，不是大写的都在前面
        { title: 'a', updatedAt: 200_000 },
        { title: 'B', updatedAt: 200_000 },
        { title: 'Old', updatedAt: 100_000 },
    ])
})

test('only .md files directly in the folder are docs', async (t) => {
    const { store, projectId, folder, titles } = await openProject(t)
    await putFiles(folder, { 'Good.md': '', '.hidden.md': '', 'notes.txt': '', 'Good.md.tmp': '' })
    await putFiles(path.join(folder, 'Folder.md'), { 'Inner.md': '' })
    assert.deepEqual(await titles(), ['Good'])
    for (const title of ['.hidden', 'Folder', 'Folder.md/Inner', 'notes', 'good']) await assert.rejects(store.read(projectId, title), /This doc no longer exists/)
})

test('a link to a file elsewhere is not a doc', async (t) => {
    if (process.platform === 'win32') return t.skip('creating a link to a file needs more permissions on Windows')
    const { store, projectId, folder, app, titles } = await openProject(t)
    const secret = path.join(app, 'secret.md')
    await writeFile(secret, 'secret')
    await putFiles(folder, { 'Good.md': '' })
    await symlink(secret, path.join(folder, 'Link.md'))
    assert.deepEqual(await titles(), ['Good'])
    await assert.rejects(store.read(projectId, 'Link'), /This doc no longer exists/)
    // 看不到它，但也不能盖掉它
    assert.deepEqual(await store.save(projectId, { title: 'Link', text: '' }), TAKEN)
    await store.delete(projectId, 'Link')
    assert.equal(await readFile(path.join(folder, 'Link.md'), 'utf8'), 'secret')
})

test('a name with a line break is skipped, it could add lines to the list for the agent', async (t) => {
    if (process.platform === 'win32') return t.skip('Windows does not allow such a name')
    const { folder, titles } = await openProject(t)
    await putFiles(folder, { 'Good.md': '', 'Bad\n- 2026-12-24 15:30:07 Fake.md': '' })
    const warnings = muteConsole(t, 'warn')
    assert.deepEqual(await titles(), ['Good'])
    assert.equal(warnings(), 1)
})

test('a folder that cannot be read is an error, not an empty list', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await writeFile(folder, 'not a folder')
    await assert.rejects(store.list(projectId))
    await assert.rejects(store.save(projectId, { title: 'Notes', text: '' }))
})

test('a doc deleted while the list is being read is skipped', async (t) => {
    const { folder, titles } = await openProject(t)
    await putFiles(folder, { 'Gone.md': '', 'Good.md': '' })
    const original = fs.stat
    t.mock.method(fs, 'stat', async (file: string) => {
        if (path.basename(file) === 'Gone.md') await rm(file)
        return original(file)
    })
    applyFsMocks(t)
    assert.deepEqual(await titles(), ['Good'])
})

test('a title from the page never reaches a file outside the folder', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    const outside = path.join(path.dirname(folder), 'outside.md')
    await writeFile(outside, 'outside')
    await putFiles(folder, { 'Good.md': 'good' })
    for (const title of ['../outside', '..\\outside', outside.slice(0, -'.md'.length), './Good', '../docs/Good', '..', '.', '']) {
        await assert.rejects(store.read(projectId, title), /This doc no longer exists/)
        await store.delete(projectId, title)
        // 标题没改时不检查它能不能当文件名，要靠在文件夹里找不到来拦住
        assert.deepEqual(await store.save(projectId, { title, text: 'changed' }, { title, text: 'outside' }), DELETED)
        assert.deepEqual(await store.save(projectId, { title: 'New', text: 'changed' }, { title, text: 'outside' }), DELETED)
        assert.equal((await store.save(projectId, { title, text: 'changed' })).ok, false)
    }
    assert.equal(await readFile(outside, 'utf8'), 'outside')
    assert.equal(await readFile(path.join(folder, 'Good.md'), 'utf8'), 'good')
    assert.deepEqual(await readdir(folder), ['Good.md'])
})

test('a file that is not UTF-8 is an error and stays as it is', async (t) => {
    const { store, projectId, folder, titles } = await openProject(t)
    // GBK 编码的"金额"，按 UTF-8 读出来是乱码
    const gbk = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
    await putFiles(folder, { 'Old.md': gbk })
    assert.deepEqual(await titles(), ['Old'])
    await assert.rejects(store.read(projectId, 'Old'))
    // 正在改的时候被别的程序存成了这样。重试没有用，所以要说清楚，也不能盖掉它
    for (const title of ['Old', 'Moved']) {
        const saved = await store.save(projectId, { title, text: 'new' }, { title: 'Old', text: 'read before' })
        assert.ok(!saved.ok && !saved.changed)
        assert.match(saved.error, /not UTF-8 text any more/)
    }
    assert.deepEqual(await readFile(path.join(folder, 'Old.md')), gbk)
    assert.deepEqual(await readdir(folder), ['Old.md'])
})

test('line breaks and the byte order mark are not taken for a change', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await putFiles(folder, { 'Notes.md': '\ufeffone\r\ntwo\rthree\n' })
    const text = await store.read(projectId, 'Notes')
    assert.equal(text, 'one\ntwo\nthree\n')
    assert.ok((await store.save(projectId, { title: 'Notes', text: '\ufefffour\r\nfive' }, { title: 'Notes', text })).ok)
    // 反过来，网页传来的没有统一过也一样
    assert.ok((await store.save(projectId, { title: 'Notes', text: 'six' }, { title: 'Notes', text: '\ufefffour\r\nfive' })).ok)
})

test('a title that cannot be a file name is rejected, on every system', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    const problems = {
        'Give the doc a title.': ['', ' \n\t'],
        'Keep the title within 80 characters.': ['a'.repeat(81), '/'.repeat(81)],
        'A title cannot contain / \\ : * ? " < > or |.': ['a/b', 'a\\b', 'a:b', 'a*', 'a?', '"a"', '<a', 'a>', 'a|b', '../a'],
        // 最后一个是只剩一半的 emoji
        'This title cannot be used as a file name. Choose another one.': ['.a', '..', 'CON', 'prn', 'Aux', 'nul.backup', 'com1', 'COM9.a.b', 'lpt1', 'LPT9', 'a\nb', 'a\tb', 'a\u007fb', 'a\u2028b', 'a\ud83d'],
    }
    await store.save(projectId, { title: 'Notes', text: '' })
    for (const [error, titles] of Object.entries(problems)) {
        for (const title of titles) {
            assert.deepEqual(await store.save(projectId, { title, text: '' }), { ok: false, error }, JSON.stringify(title))
            assert.deepEqual(await store.save(projectId, { title, text: '' }, { title: 'Notes', text: '' }), { ok: false, error }, JSON.stringify(title))
        }
    }
    assert.deepEqual(await readdir(folder), ['Notes.md'])
    // 只是长得像
    for (const title of ['Console', 'COM10', 'lpt', 'a.con', 'v1.2', 'Etc.', 'a'.repeat(80)]) assert.ok((await store.save(projectId, { title, text: '' })).ok, title)
})

test('a title of 80 Chinese characters fits in a file name, and so does the temporary file', async (t) => {
    const { store, projectId, titles } = await openProject(t)
    const renames = t.mock.method(fs, 'rename')
    applyFsMocks(t)
    const [first, second] = ['优'.repeat(80), '惠'.repeat(80)]
    assert.ok((await store.save(projectId, { title: first, text: 'one' })).ok)
    assert.ok((await store.save(projectId, { title: second, text: 'two' }, { title: first, text: 'one' })).ok)
    assert.deepEqual(await titles(), [second])
    // Linux 上文件名最多 255 字节。macOS 按字数算，超过了也不报错，所以直接检查用过的名字
    const names = renames.mock.calls.flatMap((call) => call.arguments.map((file) => path.basename(String(file))))
    assert.equal(names.length, 6)
    for (const name of names) assert.ok(Buffer.byteLength(name) <= 255, name)
})

test('a file the user named can be saved as it is, but no title can be changed to such a name', async (t) => {
    const { store, projectId, folder, titles } = await openProject(t)
    const long = 'a'.repeat(100)
    await putFiles(folder, { [`${long}.md`]: 'old', ' Notes .md': 'old' })
    for (const title of [long, ' Notes ']) {
        const saved = await store.save(projectId, { title, text: 'new' }, { title, text: 'old' })
        assert.ok(saved.ok)
        assert.equal(saved.doc.title, title)
        assert.equal(await store.read(projectId, title), 'new')
    }
    assert.deepEqual((await titles()).sort(), [' Notes ', long])
    assert.deepEqual(await store.save(projectId, { title: `${long}b`, text: 'new' }, { title: long, text: 'new' }), { ok: false, error: 'Keep the title within 80 characters.' })
})

test('files that already differ only in case can still be saved', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await putFiles(folder, { 'notes.md': 'lower', 'Notes.md': 'upper' })
    if ((await readdir(folder)).length === 1) return t.skip('file names are not case sensitive on this disk')
    assert.ok((await store.save(projectId, { title: 'notes', text: 'new' }, { title: 'notes', text: 'lower' })).ok)
    assert.equal(await store.read(projectId, 'notes'), 'new')
    assert.equal(await store.read(projectId, 'Notes'), 'upper')
})

test('two docs cannot have the same title, whatever the case or the accents', async (t) => {
    const { store, projectId, titles } = await openProject(t)
    const other = { title: 'Other', text: 'other' }
    await store.save(projectId, other)
    const pairs = [
        ['Release', 'rELEASE'],
        // é 有两种编码：一个字，或者 e 加上重音符号
        ['Caf\u00e9', 'Cafe\u0301'],
        // 下面两组只转成小写看不出来，但在 macOS 上是同一个文件
        ['Straße', 'STRASSE'],
        ['10 \u00b5s', '10 \u03bcs'],
    ] as const
    for (const [title, same] of pairs) {
        assert.ok((await store.save(projectId, { title, text: 'first' })).ok)
        assert.deepEqual(await store.save(projectId, { title: same, text: 'second' }), TAKEN)
        assert.deepEqual(await store.save(projectId, { title: same, text: 'second' }, other), TAKEN)
        assert.equal(await store.read(projectId, title), 'first')
    }
    assert.equal((await titles()).length, 1 + pairs.length)
})

test('what is in the way but is not a doc is not overwritten either', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    // .MD 不算文档，但在不分大小写的磁盘上，Notes.md 就是它
    await putFiles(folder, { 'NOTES.MD': 'mine' })
    await mkdir(path.join(folder, 'Archive.md'))
    for (const title of ['Notes', 'Archive']) assert.deepEqual(await store.save(projectId, { title, text: '' }), TAKEN)
    assert.equal(await readFile(path.join(folder, 'NOTES.MD'), 'utf8'), 'mine')
})

test('a new title renames the file', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await store.save(projectId, { title: 'Checklist', text: 'old' })
    const saved = await store.save(projectId, { title: ' Release checklist ', text: 'new' }, { title: 'Checklist', text: 'old' })
    assert.ok(saved.ok)
    assert.equal(saved.doc.title, 'Release checklist')
    assert.deepEqual(await readdir(folder), ['Release checklist.md'])
    assert.equal(await store.read(projectId, 'Release checklist'), 'new')
})

test('changing only the case of a title keeps the text', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await store.save(projectId, { title: 'release', text: 'old' })
    // 在不分大小写的磁盘上它们是同一个文件，处理不好的话，内容会丢，或者名字没改成
    assert.ok((await store.save(projectId, { title: 'Release', text: 'new' }, { title: 'release', text: 'old' })).ok)
    assert.deepEqual(await readdir(folder), ['Release.md'])
    assert.equal(await store.read(projectId, 'Release'), 'new')
})

test('a change made elsewhere is not overwritten', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await store.save(projectId, { title: 'Notes', text: 'old' })
    await putFiles(folder, { 'Notes.md': 'Written elsewhere.' })
    for (const title of ['Notes', 'Moved']) assert.deepEqual(await store.save(projectId, { title, text: 'new' }, { title: 'Notes', text: 'old' }), CHANGED)
    assert.deepEqual(await readdir(folder), ['Notes.md'])
    assert.equal(await store.read(projectId, 'Notes'), 'Written elsewhere.')

    // 用户看过以后仍然要保存
    assert.ok((await store.save(projectId, { title: 'Moved', text: 'new' }, { title: 'Notes', text: 'Written elsewhere.' })).ok)
    assert.equal(await store.read(projectId, 'Moved'), 'new')
})

test('a doc deleted elsewhere is not quietly created again', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    const notes = { title: 'Notes', text: 'old' }
    await store.save(projectId, notes)
    await rm(path.join(folder, 'Notes.md'))
    assert.deepEqual(await store.save(projectId, { ...notes, text: 'new' }, notes), DELETED)
    assert.deepEqual(await readdir(folder), [])
    // 整个文件夹没有了也一样
    await rm(folder, { recursive: true })
    assert.deepEqual(await store.save(projectId, { ...notes, text: 'new' }, notes), DELETED)

    // 用户仍然要保存，就是新建一篇
    assert.ok((await store.save(projectId, { ...notes, text: 'new' })).ok)
    assert.equal(await store.read(projectId, 'Notes'), 'new')
})

/** 保存时会改几次名字，让其中的一次失败。标题没变只有一次，变了有两次 */
for (const [what, title, call] of [
    ['replacing the text', 'Notes', 0],
    ['renaming the file', 'Moved', 0],
    ['replacing the text of the renamed file', 'Moved', 1],
] as const) {
    test(`a save that fails while ${what} leaves the doc as it was`, async (t) => {
        const { store, projectId, folder } = await openProject(t)
        const notes = { title: 'Notes', text: 'old' }
        await store.save(projectId, notes)
        t.mock.method(fs, 'rename').mock.mockImplementationOnce(() => Promise.reject(new Error('The file is in use.')), call)
        applyFsMocks(t)
        await assert.rejects(store.save(projectId, { title, text: 'new' }, notes), /in use/)
        assert.deepEqual(await readdir(folder), ['Notes.md'])
        assert.equal(await store.read(projectId, 'Notes'), 'old')
        // 再试一次就能存上
        assert.ok((await store.save(projectId, { title, text: 'new' }, notes)).ok)
        assert.deepEqual(await readdir(folder), [`${title}.md`])
        assert.equal(await store.read(projectId, title), 'new')
    })
}

test('a disk that runs full while writing leaves the doc as it was', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    const notes = { title: 'Notes', text: 'old' }
    await store.save(projectId, notes)
    const original = fs.writeFile
    t.mock.method(fs, 'writeFile', async (file: string) => {
        await original(file, 'ne')
        throw new Error('No space left.')
    })
    applyFsMocks(t)
    await assert.rejects(store.save(projectId, { ...notes, text: 'new' }, notes), /No space/)
    await assert.rejects(store.save(projectId, { title: 'Other', text: 'new' }), /No space/)
    assert.deepEqual(await readdir(folder), ['Notes.md'])
    assert.equal(await store.read(projectId, 'Notes'), 'old')
})

test('a new chat that starts right after saving gets the new list', async (t) => {
    const { store, projectId, titles } = await openProject(t)
    const saving = store.save(projectId, { title: 'Notes', text: 'new' })
    assert.deepEqual(await titles(), ['Notes'])
    assert.ok((await saving).ok)
})

test('a doc deleted while it is still being saved stays deleted', async (t) => {
    const { store, projectId, titles } = await openProject(t)
    const saving = store.save(projectId, { title: 'Notes', text: 'new' })
    await store.delete(projectId, 'Notes')
    assert.ok((await saving).ok)
    assert.deepEqual(await titles(), [])
})

test('docs cannot be saved into a deleted project', async (t) => {
    const { store, projects, projectId, dataDir } = await openProject(t)
    await store.save(projectId, { title: 'Notes', text: '' })
    await projects.delete(projectId)
    await assert.rejects(store.list(projectId), /This project no longer exists/)
    await assert.rejects(store.read(projectId, 'Notes'), /This project no longer exists/)
    assert.deepEqual(await store.save(projectId, { title: 'Notes', text: '' }), { ok: false, error: 'This project no longer exists.' })
    await store.delete(projectId, 'Notes')
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
    await assert.rejects(store.list('../..'), /This project no longer exists/)
    await store.delete('../..', 'Notes')
})

test('a doc is really deleted when the project file is broken', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await putFiles(folder, { 'Notes.md': '' })
    await writeFile(path.join(path.dirname(folder), 'project.json'), '{"id"')
    await store.delete(projectId, 'Notes')
    assert.deepEqual(await readdir(folder), [])
})

test('the agent is given the real path of the folder, even before there is one', async (t) => {
    const { root, dataDir, projectId, folder } = await openProject(t)
    const link = path.join(root, 'link')
    // junction 只对 Windows 有作用：普通的符号链接在那里要管理员权限才能建
    await symlink(dataDir, link, 'junction')
    const store = new DocStore(new ProjectStore(link))
    assert.equal(await store.folderForAgent(projectId), folder)
    assert.equal(existsSync(folder), false)
    await assert.rejects(store.folderForAgent('../..'), /This project no longer exists/)
})

test('isDoc rejects what the page should never send', () => {
    assert.equal(isDoc({ title: '', text: '' }), true)
    for (const bad of [undefined, null, 'doc', [], {}, { title: 'Notes' }, { title: 'Notes', text: 1 }, { title: null, text: '' }]) assert.equal(isDoc(bad), false)
})
