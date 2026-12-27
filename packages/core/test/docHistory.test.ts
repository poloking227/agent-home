import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs, { cp, mkdir, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { DocVersion, SaveDocResult } from '../src/doc.ts'
import { readDocs, removeOutside, save, show, showDeleted, showDoc } from './docHelpers.ts'
import { applyFsMocks, muteConsole, openProject, putFiles, type DocWorkspace } from './helpers.ts'

/** 都通过 DocStore 来测，和主进程一样。文档本身怎么存见 docStore.test.ts，怎么比较见 docDiff.test.ts，中途出错见 docFaults.test.ts */

const NOT_KEPT: SaveDocResult = {
    ok: false,
    error: 'This doc could not be saved, because the version it replaces could not be kept in the history first. Check that you can open the .agent-home folder in your home folder, then try again.',
}

const NOT_RESTORED: SaveDocResult = {
    ok: false,
    error: 'This version could not be restored, because the one it replaces could not be kept in the history first. Check that you can open the .agent-home folder in your home folder, then try again.',
}

/** GBK 编码的“金额”和“数额”，不是 UTF-8 的文字 */
const GBK = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
const OTHER_GBK = Buffer.from([0xca, 0xfd, 0xb6, 0xee])

/** history.json 的内容 */
type Stored = { deletedAt?: number | null; versions: DocVersion[] }

async function readStored({ historyFolder }: DocWorkspace, id: string): Promise<Stored> {
    return JSON.parse(await readFile(path.join(historyFolder, id, 'history.json'), 'utf8')) as Stored
}

async function writeStored({ historyFolder }: DocWorkspace, id: string, stored: unknown): Promise<void> {
    await writeFile(path.join(historyFolder, id, 'history.json'), typeof stored === 'string' ? stored : JSON.stringify(stored))
}

/** 只有一篇文档时，它的历史的 id */
async function onlyId({ historyFolder }: DocWorkspace): Promise<string> {
    const [id, ...others] = await readdir(historyFolder)
    assert.ok(id !== undefined && others.length === 0)
    return id
}

/** 让 doc-history 整个用不了：换成一个文件，打不开，也写不进去。返回换回来的函数 */
async function breakHistoryFolder({ historyFolder }: DocWorkspace): Promise<() => Promise<void>> {
    const away = `${historyFolder}-away`
    if (existsSync(historyFolder)) await rename(historyFolder, away)
    await writeFile(historyFolder, 'not a folder')
    return async () => {
        await rm(historyFolder)
        if (existsSync(away)) await rename(away, historyFolder)
    }
}

/** 让叫 name 的文件都写不进去。返回换回来的函数 */
function failWriting(t: TestContext, name: string): () => void {
    const original = fs.rename
    const mocked = t.mock.method(fs, 'rename', async (from: string, to: string) => {
        if (path.basename(to) === name) throw new Error('No space left.')
        return original(from, to)
    })
    applyFsMocks(t)
    return () => {
        mocked.mock.restore()
        syncBuiltinESMExports()
    }
}

/* ---------- 什么时候留版本 ---------- */

test('every save keeps a version', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, historyFolder } = opened
    const first = await save(opened, 'Coupons', '# Rules\n\n- One per order.\n')
    const second = await save(opened, 'Coupons', '# Rules\n\n- Two per order.\n')
    const third = await save(opened, 'Coupon rules', '# Rules\n\n- Two per order.\n', 'Coupons')
    const fourth = await save(opened, 'Coupon rules', '# Rules\n')

    const { id, versions } = await store.readHistory(projectId, { title: 'Coupon rules' })
    assert.deepEqual(versions, [
        { number: 4, savedAt: fourth.updatedAt, by: 'user', title: 'Coupon rules', lines: { added: 0, removed: 2 }, summary: 'Removed “Two per order.”' },
        { number: 3, savedAt: third.updatedAt, by: 'user', title: 'Coupon rules', lines: { added: 0, removed: 0 } },
        { number: 2, savedAt: second.updatedAt, by: 'user', title: 'Coupons', lines: { added: 1, removed: 1 }, summary: 'Two per order.' },
        { number: 1, savedAt: first.updatedAt, by: 'user', title: 'Coupons', lines: { added: 4, removed: 0 }, summary: 'Rules' },
    ])

    // 一篇一个文件夹。history.json 里旧的在前，每一版的内容单独一个文件
    assert.equal(await onlyId(opened), id)
    assert.deepEqual((await readdir(path.join(historyFolder, id))).sort(), ['1.md', '2.md', '3.md', '4.md', 'history.json'])
    assert.deepEqual(await readStored(opened, id), { versions: [...versions].reverse() })
    assert.equal(await readFile(path.join(historyFolder, id, '1.md'), 'utf8'), '# Rules\n\n- One per order.\n')
    assert.equal(await readFile(path.join(historyFolder, id, '4.md'), 'utf8'), '# Rules\n')
})

test('saving without changing anything does not keep another version', async (t) => {
    const opened = await openProject(t)
    await save(opened, 'Notes', 'one\ntwo')
    await save(opened, 'Notes', 'one\ntwo')
    await save(opened, 'Notes', 'one\r\ntwo')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['1 user Notes: one\ntwo'])
    // 改回以前的样子算一次修改
    await save(opened, 'Notes', 'three')
    await save(opened, 'Notes', 'one\ntwo')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['3 user Notes: one\ntwo', '2 user Notes: three', '1 user Notes: one\ntwo'])
})

test('only the user can open the history', async (t) => {
    if (process.platform === 'win32') return t.skip('Windows has no such permissions')
    const opened = await openProject(t)
    await save(opened, 'Notes', 'one')
    const own = path.join(opened.historyFolder, await onlyId(opened))
    for (const folder of [opened.historyFolder, own]) assert.equal((await stat(folder)).mode & 0o777, 0o700)
    for (const file of ['1.md', 'history.json']) assert.equal((await stat(path.join(own, file))).mode & 0o777, 0o600)
})

/** App 会发现文件在外面改过的几种时候。文件里现在是 theirs */
const NOTICED: Record<string, (opened: DocWorkspace) => Promise<unknown>> = {
    'the doc is read': ({ store, projectId }) => store.read(projectId, { title: 'Notes' }),
    'the doc is saved': ({ store, projectId }) => store.save(projectId, { title: 'Notes', text: 'mine' }, { title: 'Notes', text: 'theirs' }),
    'the doc is renamed': ({ store, projectId }) => store.save(projectId, { title: 'Moved', text: 'theirs' }, { title: 'Notes', text: 'theirs' }),
    // 这次没有保存，但是等用户选好留哪一份，它可能又被改掉了
    'a save is refused because of it': ({ store, projectId }) => store.save(projectId, { title: 'Notes', text: 'mine' }, { title: 'Notes', text: 'ours' }),
    'the doc is deleted': ({ store, projectId }) => store.delete(projectId, { title: 'Notes' }),
    'the history is read': ({ store, projectId }) => store.readHistory(projectId, { title: 'Notes' }),
}

for (const [when, act] of Object.entries(NOTICED)) {
    test(`a change made outside is added to the history when ${when}`, async (t) => {
        const opened = await openProject(t)
        await save(opened, 'Notes', 'ours')
        await putFiles(opened.folder, { 'Notes.md': 'theirs' })
        // 可能比前一版还早，比如从备份换回来的，照实记
        await utimes(path.join(opened.folder, 'Notes.md'), 1000, 1000)
        await act(opened)
        const { versions } = await readStored(opened, await onlyId(opened))
        assert.deepEqual(versions[1], { number: 2, savedAt: 1_000_000, by: 'outside', title: 'Notes', lines: { added: 1, removed: 1 }, summary: 'theirs' })
    })

    test(`a doc without a history gets one when ${when}`, async (t) => {
        const opened = await openProject(t)
        await putFiles(opened.folder, { 'Notes.md': 'theirs' })
        await utimes(path.join(opened.folder, 'Notes.md'), 1000, 1000)
        await act(opened)
        const { versions } = await readStored(opened, await onlyId(opened))
        assert.deepEqual(versions[0], { number: 1, savedAt: 1_000_000, by: 'outside', title: 'Notes', lines: { added: 1, removed: 0 }, summary: 'theirs' })
    })
}

test('a change of only the line breaks or the byte order mark is not a version', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder, historyFolder } = opened
    await save(opened, 'Notes', 'one\ntwo')
    for (const content of ['one\r\ntwo', 'one\rtwo', '\ufeffone\ntwo', '\ufeffone\r\ntwo']) {
        await putFiles(folder, { 'Notes.md': content })
        assert.equal((await store.readHistory(projectId, { title: 'Notes' })).versions.length, 1)
    }
    // 真的改了，就连同它们一起原样留下来
    await putFiles(folder, { 'Notes.md': '\ufeffone\r\nthree' })
    const { id, versions } = await store.readHistory(projectId, { title: 'Notes' })
    assert.deepEqual([versions.length, versions[0]?.lines], [2, { added: 1, removed: 1 }])
    assert.equal(await readFile(path.join(historyFolder, id, '2.md'), 'utf8'), '\ufeffone\r\nthree')
})

test('a file that is not text is kept byte for byte, but cannot be compared', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder, historyFolder } = opened
    await save(opened, 'Notes', 'one')
    for (const content of [GBK, GBK, OTHER_GBK]) {
        await putFiles(folder, { 'Notes.md': content })
        await assert.rejects(store.read(projectId, { title: 'Notes' }), /not UTF-8/)
    }
    await putFiles(folder, { 'Notes.md': 'two' })
    const { id, versions } = await store.readHistory(projectId, { title: 'Notes' })
    // 前后有一版不是文字，就没有加减几行，也没有改动的第一行
    assert.deepEqual(
        versions.map(({ savedAt: _, ...version }) => version),
        [
            { number: 4, by: 'outside', title: 'Notes' },
            { number: 3, by: 'outside', title: 'Notes' },
            { number: 2, by: 'outside', title: 'Notes' },
            { number: 1, by: 'user', title: 'Notes', lines: { added: 1, removed: 0 }, summary: 'one' },
        ],
    )
    assert.deepEqual(await readFile(path.join(historyFolder, id, '2.md')), GBK)
    assert.deepEqual(await readFile(path.join(historyFolder, id, '3.md')), OTHER_GBK)
    for (const [from, to] of [
        [1, 2],
        [3, 1],
        [0, 2],
        [2, 3],
    ] as const)
        assert.equal(await store.diff(projectId, id, from, to), null)
    assert.equal((await store.diff(projectId, id, 1, 4))?.length, 2)

    // 删掉以后能原样找回来
    await putFiles(folder, { 'Notes.md': GBK })
    await store.delete(projectId, { title: 'Notes' })
    assert.deepEqual(await readdir(folder), [])
    assert.ok((await store.restore(projectId, id, 5)).ok)
    assert.deepEqual(await readFile(path.join(folder, 'Notes.md')), GBK)
})

test('the list of docs has nothing to do with the history', async (t) => {
    const opened = await openProject(t)
    await putFiles(opened.folder, { 'Notes.md': 'one' })
    assert.deepEqual(await opened.titles(), ['Notes'])
    assert.equal(existsSync(opened.historyFolder), false)
    // 每发一条消息都会列一遍，不能因为历史打不开就列不出来
    await breakHistoryFolder(opened)
    const warnings = muteConsole(t, 'warn')
    assert.deepEqual(await opened.titles(), ['Notes'])
    assert.equal(warnings(), 0)
})

test('the history waits for a save that is on its way', async (t) => {
    const opened = await openProject(t)
    const saving = opened.store.save(opened.projectId, { title: 'Notes', text: 'one' })
    assert.deepEqual(await showDoc(opened, 'Notes'), ['1 user Notes: one'])
    assert.ok((await saving).ok)
})

/* ---------- 认哪一篇 ---------- */

test('a new doc with the title of one deleted in the app starts its own history', async (t) => {
    const opened = await openProject(t)
    await save(opened, 'Notes', 'one')
    await opened.store.delete(opened.projectId, { title: 'Notes' })
    await save(opened, 'Notes', 'two')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['1 user Notes: two'])
    assert.deepEqual(await showDeleted(opened), [['1 user Notes: one']])
    // 再删一次，就有两篇同名的
    await opened.store.delete(opened.projectId, { title: 'Notes' })
    assert.deepEqual((await showDeleted(opened)).sort(), [['1 user Notes: one'], ['1 user Notes: two']])
})

test('a new doc with a title that another one had before it was renamed starts its own history', async (t) => {
    const opened = await openProject(t)
    await save(opened, 'Coupons', 'one')
    await save(opened, 'Coupon rules', 'one', 'Coupons')
    await save(opened, 'Coupons', 'two')
    assert.deepEqual(await showDoc(opened, 'Coupons'), ['1 user Coupons: two'])
    assert.deepEqual(await showDoc(opened, 'Coupon rules'), ['2 user Coupon rules: one', '1 user Coupons: one'])
    assert.deepEqual(await opened.store.listDeleted(opened.projectId), [])
})

test('a doc that comes back after it was deleted outside keeps its history', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    await removeOutside(opened, 'Notes')
    // 文件不在，历史还能看
    assert.deepEqual(await showDoc(opened, 'Notes'), ['1 user Notes: one'])
    // 冲突时点了 Save anyway，就是这样新建一篇
    await save(opened, 'Notes', 'two')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['2 user Notes: two', '1 user Notes: one'])

    await removeOutside(opened, 'Notes')
    await putFiles(folder, { 'Notes.md': 'three' })
    assert.deepEqual(await showDoc(opened, 'Notes'), ['3 outside Notes: three', '2 user Notes: two', '1 user Notes: one'])

    // 和最后一版一样的，不多算一个
    await removeOutside(opened, 'Notes')
    await save(opened, 'Notes', 'three')
    assert.equal((await store.readHistory(projectId, { title: 'Notes' })).versions.length, 3)
    assert.deepEqual(await store.listDeleted(projectId), [])
})

test('a title taken by renaming another doc no longer belongs to the one deleted outside', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    await save(opened, 'Plan', 'old plan')
    const { id } = await store.readHistory(projectId, { title: 'Plan' })
    await removeOutside(opened, 'Plan')
    await save(opened, 'Draft', 'draft')
    await save(opened, 'Plan', 'new plan', 'Draft')
    assert.deepEqual(await showDoc(opened, 'Plan'), ['2 user Plan: new plan', '1 user Draft: draft'])
    assert.equal((await readStored(opened, id)).deletedAt, null)
    // 给界面的没有时间这一项，不是 null
    const deleted = await store.listDeleted(projectId)
    assert.deepEqual(
        deleted.map((doc) => doc.id),
        [id],
    )
    assert.equal('deletedAt' in (deleted[0] ?? {}), false)

    // 从此是两篇：新的那篇在外面删掉再建一次，接的是它自己的
    await removeOutside(opened, 'Plan')
    await save(opened, 'Plan', 'newer plan')
    assert.equal((await store.readHistory(projectId, { title: 'Plan' })).versions.length, 3)
})

test('a title taken by restoring another doc no longer belongs to the one deleted outside', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    await save(opened, 'Plan', 'first')
    const { id: first } = await store.readHistory(projectId, { title: 'Plan' })
    await store.delete(projectId, { title: 'Plan' })
    await save(opened, 'Plan', 'second')
    await save(opened, 'Plan', 'second, longer')
    const { id: second } = await store.readHistory(projectId, { title: 'Plan' })
    await removeOutside(opened, 'Plan')
    assert.ok((await store.restore(projectId, first, 1)).ok)
    assert.equal((await readStored(opened, second)).deletedAt, null)
    assert.deepEqual(await showDoc(opened, 'Plan'), ['1 user Plan: first'])
    assert.deepEqual(
        (await store.listDeleted(projectId)).map((doc) => doc.id),
        [second],
    )
})

test('a refused save does not take the title', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    await save(opened, 'Plan', 'old plan')
    const { id } = await store.readHistory(projectId, { title: 'Plan' })
    await removeOutside(opened, 'Plan')
    await putFiles(opened.folder, { 'Draft.md': 'theirs' })
    const refused = await store.save(projectId, { title: 'Plan', text: 'new' }, { title: 'Draft', text: 'read before' })
    assert.ok(!refused.ok && refused.changed)
    assert.equal('deletedAt' in (await readStored(opened, id)), false)
})

test('titles that differ only in case have different histories', async (t) => {
    const opened = await openProject(t)
    await save(opened, 'notes', 'one')
    await removeOutside(opened, 'notes')
    await save(opened, 'Notes', 'two')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['1 user Notes: two'])
    assert.deepEqual(await showDeleted(opened), [['1 user notes: one']])
    // 只改大小写也是改标题，历史接着用
    await save(opened, 'NOTES', 'two', 'Notes')
    assert.deepEqual(await showDoc(opened, 'NOTES'), ['2 user NOTES: two', '1 user Notes: two'])
})

test('when several histories have the same title, the longest is used and the others can still be found', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, historyFolder } = opened
    for (const text of ['one', 'two', 'three']) await save(opened, 'Notes', text)
    const id = await onlyId(opened)
    // 比如 history.json 坏过，期间另外建了一份，后来又修好了。id 取最小的和最大的，不管文件夹按什么顺序列出来都一样
    const others = ['00000000-0000-4000-8000-000000000000', 'ffffffff-ffff-4fff-bfff-ffffffffffff']
    for (const other of others) {
        await cp(path.join(historyFolder, id), path.join(historyFolder, other), { recursive: true })
        await writeStored(opened, other, { versions: (await readStored(opened, id)).versions.slice(0, 1) })
    }
    assert.equal((await store.readHistory(projectId, { title: 'Notes' })).id, id)
    assert.deepEqual((await store.listDeleted(projectId)).map((doc) => doc.id).sort(), others)
    assert.equal((await store.readHistory(projectId, { title: 'Notes' })).id, id)
})

/* ---------- 不能丢东西 ---------- */

test('a doc whose present text cannot be kept is not replaced, renamed or deleted', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    const repair = await breakHistoryFolder(opened)
    const warnings = muteConsole(t, 'warn')
    for (const title of ['Notes', 'Moved']) assert.deepEqual(await store.save(projectId, { title, text: 'two' }, { title: 'Notes', text: 'one' }), NOT_KEPT)
    assert.equal(warnings(), 2)
    await assert.rejects(store.delete(projectId, { title: 'Notes' }))
    assert.deepEqual(await readdir(folder), ['Notes.md'])
    assert.equal(await readFile(path.join(folder, 'Notes.md'), 'utf8'), 'one')
    // 在别处改过的，先让用户选留哪一份
    const refused = await store.save(projectId, { title: 'Notes', text: 'two' }, { title: 'Notes', text: 'read before' })
    assert.ok(!refused.ok && refused.changed)

    // 照样能看。新建的没有盖掉什么，也能存
    assert.equal(await store.read(projectId, { title: 'Notes' }), 'one')
    assert.ok((await store.save(projectId, { title: 'New', text: 'new' })).ok)
    // 历史和删掉的打不开，不能当成没有
    await assert.rejects(store.readHistory(projectId, { title: 'Notes' }))
    await assert.rejects(store.listDeleted(projectId))
    await assert.rejects(store.restore(projectId, randomUUID(), 1))
    await assert.rejects(store.diff(projectId, randomUUID(), 0, 1))

    await repair()
    await save(opened, 'Notes', 'two')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['2 user Notes: two', '1 user Notes: one'])
    // 那时没记进去的，现在读到就补上
    assert.deepEqual(await showDoc(opened, 'New'), ['1 outside New: new'])
})

test('a doc that is saved but could not be noted is noted when it is read', async (t) => {
    const opened = await openProject(t)
    await save(opened, 'Notes', 'one')
    const repair = failWriting(t, 'history.json')
    const warnings = muteConsole(t, 'warn')
    const saved = await save(opened, 'Notes', 'two')
    assert.equal(await opened.store.read(opened.projectId, { title: 'Notes' }), 'two')
    assert.equal(warnings(), 2)
    // 不能只给以前的：最新的一版会被当成现在的样子
    await assert.rejects(opened.store.readHistory(opened.projectId, { title: 'Notes' }), /No space/)
    repair()
    assert.deepEqual(await showDoc(opened, 'Notes'), ['2 outside Notes: two', '1 user Notes: one'])
    assert.equal((await opened.store.readHistory(opened.projectId, { title: 'Notes' })).versions[0]?.savedAt, saved.updatedAt)
})

test('a history that could not be started leaves nothing behind', async (t) => {
    const opened = await openProject(t)
    await putFiles(opened.folder, { 'Notes.md': 'one' })
    const repair = failWriting(t, 'history.json')
    const warnings = muteConsole(t, 'warn')
    assert.equal(await opened.store.read(opened.projectId, { title: 'Notes' }), 'one')
    assert.equal(warnings(), 1)
    // 没有以前的可以看，就是读不出来
    await assert.rejects(opened.store.readHistory(opened.projectId, { title: 'Notes' }), /No space/)
    assert.deepEqual(await readdir(opened.historyFolder), [])
    repair()
    assert.deepEqual(await showDoc(opened, 'Notes'), ['1 outside Notes: one'])
})

test('a title that could not be taken over is not used', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Plan', 'old plan')
    await removeOutside(opened, 'Plan')
    await save(opened, 'Draft', 'draft')
    failWriting(t, 'history.json')
    muteConsole(t, 'warn')
    assert.deepEqual(await store.save(projectId, { title: 'Plan', text: 'new' }, { title: 'Draft', text: 'draft' }), NOT_KEPT)
    assert.deepEqual(await readdir(folder), ['Draft.md'])
})

test('a deleted doc can still be found when the time could not be noted', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    const repair = failWriting(t, 'history.json')
    const warnings = muteConsole(t, 'warn')
    await store.delete(projectId, { title: 'Notes' })
    assert.equal(warnings(), 1)
    repair()
    assert.deepEqual(await readdir(folder), [])
    // 看起来和在外面删的一样
    const [deleted] = await store.listDeleted(projectId)
    assert.ok(deleted && !('deletedAt' in deleted))
    assert.ok((await store.restore(projectId, deleted.id, 1)).ok)
    assert.equal(await store.read(projectId, { title: 'Notes' }), 'one')
})

/* ---------- 别的程序正好同时在写 ---------- */

/** 每次读完 target（一个文件，或者一个文件夹里有什么）以后马上做一件事，就像别的程序正好在这时候写了东西。一共做 times 次 */
function rightAfterReading(t: TestContext, name: 'readFile' | 'readdir', target: string, act: (time: number) => Promise<void>, times = 1): void {
    const original = fs[name] as (...args: unknown[]) => Promise<unknown>
    let count = 0
    const followed = async (...args: unknown[]): Promise<unknown> => {
        const result = await original(...args)
        if (args[0] === target && count < times) await act(++count)
        return result
    }
    t.mock.method(fs, name, followed as never)
    applyFsMocks(t)
}

test('what another program writes at the same moment is not lost by saving, deleting or restoring', async (t) => {
    const theirs = 'written by another program'
    const versions = [`3 outside Notes: ${theirs}`, '2 user Notes: two', '1 user Notes: one']
    const prepare = async (t: TestContext): Promise<DocWorkspace & { id: string; file: string }> => {
        const opened = await openProject(t)
        for (const text of ['one', 'two']) await save(opened, 'Notes', text)
        const file = path.join(opened.folder, 'Notes.md')
        const id = await onlyId(opened)
        rightAfterReading(t, 'readFile', file, () => writeFile(file, theirs))
        return { ...opened, id, file }
    }
    await t.test('saving asks which one to keep', async (t) => {
        const opened = await prepare(t)
        const saved = await opened.store.save(opened.projectId, { title: 'Notes', text: 'mine' }, { title: 'Notes', text: 'two' })
        assert.ok(!saved.ok && saved.changed)
        assert.equal(await readFile(opened.file, 'utf8'), theirs)
        assert.deepEqual(await showDoc(opened, 'Notes'), versions)
    })
    await t.test('so does saving with a new title', async (t) => {
        const opened = await prepare(t)
        const saved = await opened.store.save(opened.projectId, { title: 'Moved', text: 'mine' }, { title: 'Notes', text: 'two' })
        assert.ok(!saved.ok && saved.changed)
        assert.deepEqual(await readDocs(opened.folder), { Notes: theirs })
    })
    await t.test('deleting keeps it in the history', async (t) => {
        const opened = await prepare(t)
        await opened.store.delete(opened.projectId, { title: 'Notes' })
        assert.deepEqual(await readdir(opened.folder), [])
        assert.deepEqual(await showDeleted(opened), [versions])
    })
    await t.test('restoring keeps it in the history', async (t) => {
        const opened = await prepare(t)
        assert.ok((await opened.store.restore(opened.projectId, opened.id, 1)).ok)
        assert.equal(await readFile(opened.file, 'utf8'), 'one')
        assert.deepEqual(await showDoc(opened, 'Notes'), ['4 user Notes: one (version 1)', ...versions])
    })
})

test('a doc that appears at the same moment is not replaced by creating or restoring one with its title', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Old', 'old')
    const id = await onlyId(opened)
    await store.delete(projectId, { title: 'Old' })
    const before = await showDeleted(opened)
    let title = 'New'
    rightAfterReading(t, 'readdir', folder, async () => writeFile(path.join(folder, `${title}.md`), 'theirs'), 1)
    assert.deepEqual(await store.save(projectId, { title: 'New', text: 'mine' }), { ok: false, error: 'Another doc already has this title.' })

    t.mock.restoreAll()
    title = 'Old'
    rightAfterReading(t, 'readdir', folder, async () => writeFile(path.join(folder, `${title}.md`), 'theirs'), 1)
    assert.deepEqual(await store.restore(projectId, id, 1), { ok: false, error: 'Another doc is called “Old” now. Rename that one first, then restore this one.' })
    assert.deepEqual(await readDocs(folder), { New: 'theirs', Old: 'theirs' })
    // 没有找回来，还在 Deleted docs 里，时间也没变
    assert.deepEqual(await showDeleted(opened), before)
    assert.equal(typeof (await store.listDeleted(projectId))[0]?.deletedAt, 'number')
})

test('a doc that another program keeps writing is left alone after a few tries', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    await save(opened, 'Notes', 'two')
    const id = await onlyId(opened)
    const file = path.join(folder, 'Notes.md')
    rightAfterReading(t, 'readFile', file, (time) => writeFile(file, `theirs ${time}`), 100)
    await assert.rejects(store.restore(projectId, id, 1), /another program/)
    await assert.rejects(store.delete(projectId, { title: 'Notes' }), /another program/)
    t.mock.restoreAll()
    syncBuiltinESMExports()
    // 最后写的还在，也没有留下临时文件
    assert.match(await readFile(file, 'utf8'), /^theirs \d+$/)
    assert.deepEqual(await readdir(folder), ['Notes.md'])
})

/* ---------- 恢复 ---------- */

test('an earlier version can be restored, and so can the one it replaced', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Coupons', 'one')
    await save(opened, 'Coupon rules', 'one\ntwo', 'Coupons')
    const { id } = await store.readHistory(projectId, { title: 'Coupon rules' })
    // 标题不变，用现在的
    const restored = await store.restore(projectId, id, 1)
    assert.ok(restored.ok)
    assert.deepEqual((await store.list(projectId)).items, [restored.doc])
    assert.equal(await readFile(path.join(folder, 'Coupon rules.md'), 'utf8'), 'one')
    const { versions } = await store.readHistory(projectId, { title: 'Coupon rules' })
    assert.deepEqual(versions[0], {
        number: 3,
        savedAt: restored.doc.updatedAt,
        by: 'user',
        title: 'Coupon rules',
        lines: { added: 0, removed: 1 },
        summary: 'Removed “two”',
        restored: 1,
    })
    assert.ok((await store.restore(projectId, id, 2)).ok)
    assert.deepEqual(await showDoc(opened, 'Coupon rules'), [
        '4 user Coupon rules: one\ntwo (version 2)',
        '3 user Coupon rules: one (version 1)',
        '2 user Coupon rules: one\ntwo',
        '1 user Coupons: one',
    ])
})

test('restoring what the doc already is changes nothing', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    for (const text of ['one', 'two', 'one']) await save(opened, 'Notes', text)
    const { id } = await store.readHistory(projectId, { title: 'Notes' })
    const file = path.join(folder, 'Notes.md')
    // 只有 BOM 不同的也算一样
    await writeFile(file, '\ufeffone')
    await utimes(file, 1000, 1000)
    for (const number of [1, 3]) assert.deepEqual(await store.restore(projectId, id, number), { ok: true, doc: { title: 'Notes', updatedAt: 1_000_000 } })
    assert.equal(await readFile(file, 'utf8'), '\ufeffone')
    assert.equal((await store.readHistory(projectId, { title: 'Notes' })).versions.length, 3)
})

test('a change made outside is kept before an earlier version replaces it', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    const { id } = await store.readHistory(projectId, { title: 'Notes' })
    await putFiles(folder, { 'Notes.md': GBK })
    assert.ok((await store.restore(projectId, id, 1)).ok)
    assert.equal(await readFile(path.join(folder, 'Notes.md'), 'utf8'), 'one')
    assert.deepEqual(await readFile(path.join(opened.historyFolder, id, '2.md')), GBK)

    // 在外面正好改成了要恢复的那一版：也先记下来，但是不用再恢复了
    await putFiles(folder, { 'Notes.md': GBK })
    assert.ok((await store.restore(projectId, id, 2)).ok)
    const { versions } = await store.readHistory(projectId, { title: 'Notes' })
    assert.deepEqual(
        versions.map(({ number, by, restored }) => [number, by, restored]),
        [
            [4, 'outside', undefined],
            [3, 'user', 1],
            [2, 'outside', undefined],
            [1, 'user', undefined],
        ],
    )

    // 存不进历史就不换，要说明原因
    await putFiles(folder, { 'Notes.md': 'theirs' })
    const repair = failWriting(t, 'history.json')
    const warnings = muteConsole(t, 'warn')
    assert.deepEqual(await store.restore(projectId, id, 1), NOT_RESTORED)
    assert.equal(warnings(), 1)
    assert.equal(await readFile(path.join(folder, 'Notes.md'), 'utf8'), 'theirs')
    repair()
    assert.ok((await store.restore(projectId, id, 1)).ok)
    assert.deepEqual((await showDoc(opened, 'Notes')).slice(0, 2), ['6 user Notes: one (version 1)', '5 outside Notes: theirs'])
})

test('a deleted doc can be restored, and its history goes on', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    await save(opened, 'Notes', 'two')
    const { id } = await store.readHistory(projectId, { title: 'Notes' })
    const before = await readStored(opened, id)
    for (const remove of [() => store.delete(projectId, { title: 'Notes' }), () => removeOutside(opened, 'Notes')]) {
        await remove()
        const restored = await store.restore(projectId, id, 2)
        assert.ok(restored.ok)
        assert.deepEqual((await store.list(projectId)).items, [restored.doc])
        assert.equal(await readFile(path.join(folder, 'Notes.md'), 'utf8'), 'two')
        // 和最后一版一样，不多算一个版本。删掉的时间也去掉了
        assert.deepEqual(await readStored(opened, id), before)
        assert.deepEqual(await store.listDeleted(projectId), [])
    }

    await store.delete(projectId, { title: 'Notes' })
    assert.ok((await store.restore(projectId, id, 1)).ok)
    await save(opened, 'Notes', 'three')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['4 user Notes: three', '3 user Notes: one (version 1)', '2 user Notes: two', '1 user Notes: one'])
})

test('a deleted doc is not restored over another one with its title', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    const { id } = await store.readHistory(projectId, { title: 'Notes' })
    await store.delete(projectId, { title: 'Notes' })
    const before = await store.listDeleted(projectId)
    const taken = { ok: false, error: 'Another doc is called “Notes” now. Rename that one first, then restore this one.' }
    // 大小写不同的，和不是文档的东西，一样会被盖掉
    for (const name of ['Notes.md', 'notes.md', 'NOTES.MD']) {
        await putFiles(folder, { [name]: 'mine' })
        assert.deepEqual(await store.restore(projectId, id, 1), taken)
        assert.deepEqual(await readDocs(folder), { [name.replace(/\.md$/, '')]: 'mine' })
        await rm(path.join(folder, name))
    }
    await mkdir(path.join(folder, 'Notes.md'))
    assert.deepEqual(await store.restore(projectId, id, 1), taken)
    assert.deepEqual(await store.listDeleted(projectId), before)

    // 在外面删的也一样：原来的位置上有了别的东西
    await rm(path.join(folder, 'Notes.md'), { recursive: true })
    assert.ok((await store.restore(projectId, id, 1)).ok)
    await removeOutside(opened, 'Notes')
    await putFiles(folder, { 'notes.md': 'mine' })
    assert.deepEqual(await store.restore(projectId, id, 1), taken)
})

test('a doc whose title breaks the rules can still be restored', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    const long = 'a'.repeat(100)
    await putFiles(folder, { [`${long}.md`]: 'one', ' Notes .md': 'one' })
    for (const title of [long, ' Notes ']) {
        const { id } = await store.readHistory(projectId, { title })
        await store.delete(projectId, { title })
        const restored = await store.restore(projectId, id, 1)
        assert.ok(restored.ok)
        assert.equal(restored.doc.title, title)
        assert.equal(await store.read(projectId, { title }), 'one')
    }
})

test('a doc that could not be restored is still deleted, at the same time as before', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    await store.delete(projectId, { title: 'Notes' })
    const before = await store.listDeleted(projectId)
    const id = await onlyId(opened)
    const repair = failWriting(t, 'Notes.md')
    await assert.rejects(store.restore(projectId, id, 1), /No space/)
    assert.deepEqual(await readdir(folder), [])
    assert.deepEqual(await store.listDeleted(projectId), before)
    repair()
    assert.ok((await store.restore(projectId, id, 1)).ok)
})

test('a restored doc stays with its history even when the new version could not be noted', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    await save(opened, 'Notes', 'one')
    await save(opened, 'Notes', 'two')
    await store.delete(projectId, { title: 'Notes' })
    const id = await onlyId(opened)
    const repair = failWriting(t, '3.md')
    const warnings = muteConsole(t, 'warn')
    assert.ok((await store.restore(projectId, id, 1)).ok)
    assert.equal(warnings(), 1)
    repair()
    assert.deepEqual(await showDoc(opened, 'Notes'), ['3 outside Notes: one', '2 user Notes: two', '1 user Notes: one'])
    assert.deepEqual(await store.listDeleted(projectId), [])
})

test('what no longer exists cannot be restored', async (t) => {
    const opened = await openProject(t)
    const { store, projects, projectId, folder, historyFolder } = opened
    await save(opened, 'Notes', 'one')
    await save(opened, 'Notes', 'two')
    const id = await onlyId(opened)
    const noVersion = { ok: false, error: 'This version no longer exists.' }
    for (const number of [0, 3, -1, 1.5, Number.NaN]) assert.deepEqual(await store.restore(projectId, id, number), noVersion)
    // 有记录，但是内容的文件没有了
    await rm(path.join(historyFolder, id, '1.md'))
    assert.deepEqual(await store.restore(projectId, id, 1), noVersion)
    for (const other of [randomUUID(), '../..', '']) assert.deepEqual(await store.restore(projectId, other, 1), { ok: false, error: 'The history of this doc no longer exists.' })
    assert.equal(await readFile(path.join(folder, 'Notes.md'), 'utf8'), 'two')
    await projects.delete(projectId)
    for (const project of [projectId, '../..']) assert.deepEqual(await store.restore(project, id, 1), { ok: false, error: 'This project no longer exists.' })
})

/* ---------- 比较 ---------- */

test('any two versions can be compared, in either direction', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    for (const text of ['', 'one\ntwo', 'one\nthree']) await save(opened, 'Notes', text)
    const id = await onlyId(opened)
    const whole = (text: string) => [{ text, changed: false }]
    const same = { before: 1, after: 1, parts: whole('one') }
    assert.deepEqual(await store.diff(projectId, id, 2, 3), [same, { before: 2, parts: whole('two') }, { after: 2, parts: whole('three') }])
    assert.deepEqual(await store.diff(projectId, id, 3, 2), [same, { before: 2, parts: whole('three') }, { after: 2, parts: whole('two') }])
    // 0 是空白，得到的就是全文
    assert.deepEqual(await store.diff(projectId, id, 0, 2), [
        { after: 1, parts: whole('one') },
        { after: 2, parts: whole('two') },
    ])
    assert.deepEqual(await store.diff(projectId, id, 0, 1), [])
    assert.deepEqual(await store.diff(projectId, id, 1, 1), [])

    for (const [from, to] of [
        [1, 0],
        [1, 4],
        [4, 1],
        [-1, 1],
        [0, 1.5],
    ] as const)
        await assert.rejects(store.diff(projectId, id, from, to), /This version no longer exists/)
    for (const other of [randomUUID(), '../..', '']) await assert.rejects(store.diff(projectId, other, 0, 1), /The history of this doc no longer exists/)
    // 删掉的也能看
    await store.delete(projectId, { title: 'Notes' })
    assert.equal((await store.diff(projectId, id, 0, 3))?.length, 2)
})

/* ---------- 删掉的 ---------- */

test('deleting notes the time, and the versions stay', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    assert.deepEqual(await store.listDeleted(projectId), [])
    await save(opened, 'Notes', 'one')
    await save(opened, 'Notes', 'two')
    const history = await store.readHistory(projectId, { title: 'Notes' })
    const start = Date.now()
    await store.delete(projectId, { title: 'Notes' })
    const [deleted, ...others] = await store.listDeleted(projectId)
    assert.ok(deleted?.deletedAt !== undefined && deleted.deletedAt >= start && deleted.deletedAt <= Date.now())
    assert.deepEqual([deleted, others], [{ ...history, deletedAt: deleted.deletedAt }, []])
    // 按标题就找不到了，要从删掉的里面看
    await assert.rejects(store.readHistory(projectId, { title: 'Notes' }), /This doc no longer exists/)
})

test('the docs deleted last come first, and those without a time come last', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    /** 每一篇每次是什么时候改的、最后是什么时候删的。没有删掉的时间，就是在外面删的 */
    const docs: Record<string, { saved: number[]; deletedAt?: number | null }> = {
        A: { saved: [9_000], deletedAt: 1_000 },
        B: { saved: [1_000], deletedAt: 3_000 },
        // 看最后一次改的，不看第一次的
        C: { saved: [9_000, 5_000] },
        D: { saved: [4_000, 7_000], deletedAt: null },
        E: { saved: [6_000] },
        F: { saved: [8_000], deletedAt: 2_000 },
    }
    for (const [title, { saved, deletedAt }] of Object.entries(docs)) {
        for (const time of saved) {
            await putFiles(folder, { [`${title}.md`]: `${title} at ${time}` })
            await utimes(path.join(folder, `${title}.md`), time / 1000, time / 1000)
            await store.read(projectId, { title })
        }
        const { id } = await store.readHistory(projectId, { title })
        await removeOutside(opened, title)
        await writeStored(opened, id, { ...(await readStored(opened, id)), deletedAt })
    }
    await save(opened, 'Still here', 'one')
    const deleted = await store.listDeleted(projectId)
    assert.deepEqual(
        deleted.map((doc) => doc.versions[0]?.title),
        ['B', 'F', 'A', 'D', 'E', 'C'],
    )
    assert.deepEqual(
        deleted.map((doc) => doc.deletedAt),
        [3_000, 2_000, 1_000, undefined, undefined, undefined],
    )
})

test('a deleted doc can be deleted forever, with everything in its history', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, historyFolder } = opened
    await save(opened, 'Secret', 'password')
    const secret = await onlyId(opened)
    await save(opened, 'Notes', 'one')
    const { id: notes } = await store.readHistory(projectId, { title: 'Notes' })
    // 还在的不能这样删。要报错，不能悄悄忽略：用户会以为已经删干净了
    await assert.rejects(store.deleteForever(projectId, secret), /still there/)
    assert.deepEqual(await showDoc(opened, 'Secret'), ['1 user Secret: password'])

    await store.delete(projectId, { title: 'Secret' })
    // 写到一半留下的也要删干净
    await writeFile(path.join(historyFolder, secret, '2.md.tmp'), 'password')
    await store.deleteForever(projectId, secret)
    assert.deepEqual(await readdir(historyFolder), [notes])
    assert.deepEqual(await store.listDeleted(projectId), [])
    // 已经没有了，再删一次不是错误
    await store.deleteForever(projectId, secret)

    // 在外面删的也可以
    await removeOutside(opened, 'Notes')
    await store.deleteForever(projectId, notes)
    assert.deepEqual(await readdir(historyFolder), [])
})

test('deleting forever still works when the project file is broken, and never reaches outside', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder, historyFolder } = opened
    await save(opened, 'Notes', 'one')
    const id = await onlyId(opened)
    await store.delete(projectId, { title: 'Notes' })
    await writeFile(path.join(path.dirname(folder), 'project.json'), '{"id"')
    // id 指向别处，那里正好也有一份看起来像历史的
    await cp(path.join(historyFolder, id), path.join(folder, 'trap'), { recursive: true })
    for (const outside of ['../docs/trap', '../docs', '..', '.', '']) await store.deleteForever(projectId, outside)
    assert.deepEqual((await readdir(path.join(folder, 'trap'))).sort(), ['1.md', 'history.json'])
    await store.deleteForever(projectId, id)
    assert.deepEqual(await readdir(historyFolder), [])
})

/* ---------- 被手动改过，或者不完整 ---------- */

test('a history that is damaged is skipped, and the doc gets a new one', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Other', 'other')
    await save(opened, 'Notes', 'one')
    await save(opened, 'Notes', 'two')
    const { id, versions } = await store.readHistory(projectId, { title: 'Notes' })
    const [second, first] = versions
    const good = await readStored(opened, id)
    /** 只改第二版里的一项 */
    const change = (part: object): object => ({ versions: [first, { ...second, ...part }] })
    const damaged: Record<string, unknown> = {
        'cut off': JSON.stringify(good).slice(0, -5),
        empty: '',
        'not an object': null,
        'a list': [],
        'no versions': {},
        'an empty list of versions': { versions: [] },
        'versions that are not a list': { versions: { 0: first, 1: second, length: 2 } },
        'a version that is not an object': { versions: [first, null] },
        'a version missing': { versions: [second] },
        'versions in the wrong order': { versions: [second, first] },
        'a number that is text': change({ number: '2' }),
        'a time that is text': change({ savedAt: '2026-12-24' }),
        'a time that is not a date': change({ savedAt: 1e20 }),
        'no time': change({ savedAt: undefined }),
        'someone unknown': change({ by: 'bot' }),
        'no title': change({ title: undefined }),
        'lines that are not numbers': change({ lines: { added: '1', removed: 1 } }),
        'lines for only one side': change({ lines: { added: 1 } }),
        'negative lines': change({ lines: { added: 1, removed: -1 } }),
        'half a line': change({ lines: { added: 0.5, removed: 1 } }),
        'lines that are not an object': change({ lines: null }),
        'a summary that is not text': change({ summary: 1 }),
        'a version restored from nowhere': change({ restored: 0 }),
        'a version restored from itself': change({ restored: 2 }),
        'a version restored from text': change({ restored: '1' }),
        'a deletion time that is text': { ...good, deletedAt: 'yesterday' },
        'a deletion time that is not a date': { ...good, deletedAt: -1e20 },
        // 当成自己的会把团队的放错地方，所以整份都不用
        'a repository that is not text': { ...good, sharedIn: true },
        'no repository, but not left out': { ...good, sharedIn: null },
    }
    const warnings = muteConsole(t, 'warn')
    for (const [what, content] of Object.entries(damaged)) {
        await writeStored(opened, id, content)
        const before = warnings()
        const fresh = await store.readHistory(projectId, { title: 'Notes' })
        assert.equal(warnings(), before + 1, what)
        assert.notEqual(fresh.id, id, what)
        assert.deepEqual(await show(opened, fresh), ['1 outside Notes: two'], what)
        // 照样能存、能删，别的文档不受影响
        await save(opened, 'Notes', 'three')
        await store.delete(projectId, { title: 'Notes' })
        assert.deepEqual(await showDoc(opened, 'Other'), ['1 user Other: other'], what)
        // 指名要看、要删的是坏的那一份时要报错，不能当成已经没有了
        await assert.rejects(store.diff(projectId, id, 0, 1), what)
        await assert.rejects(store.deleteForever(projectId, id), what)
        await store.deleteForever(projectId, fresh.id)
        await putFiles(folder, { 'Notes.md': 'two' })
    }

    // 没有加减几行、没有说明，或者有更新的版本加的东西，都不算坏
    await writeStored(opened, id, { ...change({ lines: undefined, summary: undefined, restored: 1, note: 'added by a newer version' }), color: 'red' })
    assert.equal((await store.readHistory(projectId, { title: 'Notes' })).id, id)
    await writeStored(opened, id, good)
    assert.deepEqual(await store.readHistory(projectId, { title: 'Notes' }), { id, versions })
})

test('a title in a history never leads to a file outside the folder', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, folder } = opened
    await save(opened, 'Notes', 'one')
    const { id, versions } = await store.readHistory(projectId, { title: 'Notes' })
    await removeOutside(opened, 'Notes')
    const warnings = muteConsole(t, 'warn')
    const titles = ['../outside', '..', '.', '', 'sub/Notes', '/Notes', '.hidden', 'a\nb', 'a\u2028b', 'a\u0000b']
    if (process.platform === 'win32') titles.push('..\\outside', 'C:Notes')
    for (const title of titles) {
        await writeStored(opened, id, { versions: [{ ...versions[0], title }], deletedAt: 1 })
        assert.deepEqual(await store.listDeleted(projectId), [], JSON.stringify(title))
        assert.equal((await store.restore(projectId, id, 1)).ok, false)
    }
    assert.equal(warnings(), titles.length * 2)
    assert.deepEqual(await readdir(folder), [])
    assert.deepEqual((await readdir(path.dirname(folder))).sort(), ['doc-history', 'docs', 'project.json'])
})

test('what does not belong in the history folder is left alone', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, historyFolder } = opened
    await save(opened, 'Notes', 'one')
    const id = await onlyId(opened)
    // 新建历史时被强制退出留下的：有内容，还没有 history.json
    const unfinished = randomUUID()
    await putFiles(path.join(historyFolder, unfinished), { '1.md': 'unfinished' })
    await cp(path.join(historyFolder, id), path.join(historyFolder, `${id} copy`), { recursive: true })
    await writeFile(path.join(historyFolder, '.DS_Store'), '')
    const warnings = muteConsole(t, 'warn')
    assert.equal((await store.readHistory(projectId, { title: 'Notes' })).id, id)
    assert.deepEqual(await store.listDeleted(projectId), [])
    await store.deleteForever(projectId, unfinished)
    assert.equal(warnings(), 0)
    assert.equal((await readdir(historyFolder)).length, 4)
})

test('a version that was left without a record does not count, and the next one replaces it', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, historyFolder } = opened
    await save(opened, 'Notes', 'one')
    const id = await onlyId(opened)
    await writeFile(path.join(historyFolder, id, '2.md'), 'left behind')
    await assert.rejects(store.diff(projectId, id, 0, 2), /This version no longer exists/)
    assert.equal((await store.restore(projectId, id, 2)).ok, false)
    await save(opened, 'Notes', 'two')
    assert.deepEqual(await showDoc(opened, 'Notes'), ['2 user Notes: two', '1 user Notes: one'])
})

test('a version whose file is missing does not get in the way of new ones', async (t) => {
    const opened = await openProject(t)
    const { store, projectId, historyFolder } = opened
    await save(opened, 'Notes', 'one')
    await save(opened, 'Notes', 'two')
    const id = await onlyId(opened)
    await rm(path.join(historyFolder, id, '2.md'))
    // 说不准现在的在不在历史里，所以再记一次。没有上一版可以比
    const { versions } = await store.readHistory(projectId, { title: 'Notes' })
    assert.deepEqual(versions.map(({ savedAt: _, ...version }) => version)[0], { number: 3, by: 'outside', title: 'Notes' })
    assert.equal((await store.readHistory(projectId, { title: 'Notes' })).versions.length, 3)
    await assert.rejects(store.diff(projectId, id, 1, 2), /This version no longer exists/)

    // 打不开的也一样，比如变成了文件夹
    await rm(path.join(historyFolder, id, '3.md'))
    await mkdir(path.join(historyFolder, id, '3.md'))
    const warnings = muteConsole(t, 'warn')
    await save(opened, 'Notes', 'three')
    assert.equal(warnings(), 1)
    assert.deepEqual(
        (await store.readHistory(projectId, { title: 'Notes' })).versions.map(({ number, by }) => `${number} ${by}`),
        ['5 user', '4 outside', '3 outside', '2 user', '1 user'],
    )
})

test('the history is gone together with its project', async (t) => {
    const opened = await openProject(t)
    const { store, projects, projectId, dataDir } = opened
    await save(opened, 'Notes', 'one')
    const id = await onlyId(opened)
    await projects.delete(projectId)
    for (const project of [projectId, '../..']) {
        await assert.rejects(store.readHistory(project, { title: 'Notes' }), /This project no longer exists/)
        await assert.rejects(store.listDeleted(project), /This project no longer exists/)
        await assert.rejects(store.diff(project, id, 0, 1), /This project no longer exists/)
        await store.deleteForever(project, id)
    }
    assert.deepEqual(await readdir(path.join(dataDir, 'projects')), [])
})

test('a link in the docs folder has no history, and is not restored over', async (t) => {
    if (process.platform === 'win32') return t.skip('creating a link to a file needs more permissions on Windows')
    const opened = await openProject(t)
    const { store, projectId, folder, app } = opened
    await save(opened, 'Notes', 'one')
    const id = await onlyId(opened)
    await store.delete(projectId, { title: 'Notes' })
    const secret = path.join(app, 'secret.md')
    await writeFile(secret, 'secret')
    await symlink(secret, path.join(folder, 'Notes.md'))
    await assert.rejects(store.readHistory(projectId, { title: 'Notes' }), /This doc no longer exists/)
    assert.equal((await store.restore(projectId, id, 1)).ok, false)
    assert.equal(await readFile(secret, 'utf8'), 'secret')
})
