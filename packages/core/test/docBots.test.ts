import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { BotDocResult } from '../src/doc.ts'
import { removeOutside, save, showDoc } from './docHelpers.ts'
import { openProject, putFiles, type DocWorkspace } from './helpers.ts'

/** bot 用工具新建和修改文档 */

const BOT = { bot: 'Frontend', note: 'Kept it right' }
type Done = Extract<BotDocResult, { ok: true }>
function done(result: BotDocResult): Done & Required<Pick<Done, 'historyId' | 'version'>> {
    assert.ok(result.ok && result.historyId !== undefined && result.version, JSON.stringify(result))
    return { ...result, historyId: result.historyId, version: result.version }
}
const mergeInto = ({ historyId, version }: ReturnType<typeof done>) => ({ ...BOT, merge: new Map([[historyId, version]]) })
const errorOf = (result: BotDocResult): string => (result.ok ? '' : result.error)

async function openWith(t: TestContext, text: string): Promise<DocWorkspace> {
    const opened = await openProject(t)
    await save(opened, 'Rules', text)
    return opened
}

test('a bot creates a doc, and the history says who and why', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    const { doc, version } = done(await store.create(projectId, { title: ' Gift cards ', text: 'one\ntwo' }, BOT))
    assert.equal(await readFile(path.join(folder, 'Gift cards.md'), 'utf8'), 'one\ntwo')
    assert.deepEqual(version, { number: 1, savedAt: doc.updatedAt, by: 'bot', bot: 'Frontend', note: 'Kept it right', title: 'Gift cards', lines: { added: 2, removed: 0 }, summary: 'one' })
    // 从磁盘上重新读出来也要认得
    assert.deepEqual((await store.readHistory(projectId, { title: 'Gift cards' })).versions, [version])
})

test('a bot cannot create a doc over another one, or with a title that cannot be a file name', async (t) => {
    const { store, projectId, folder } = await openWith(t, 'mine')
    assert.equal(errorOf(await store.create(projectId, { title: 'RULES', text: 'x' }, BOT)), 'Another doc already has this title.')
    assert.match(errorOf(await store.create(projectId, { title: '../Rules', text: 'x' }, BOT)), /cannot contain/)
    assert.equal(await readFile(path.join(folder, 'Rules.md'), 'utf8'), 'mine')
})

test('a bot changes one place and leaves the rest', async (t) => {
    const opened = await openWith(t, '$10 or more.\nOnce per customer.\n')
    const { store, projectId } = opened
    const { version } = done(await store.edit(projectId, 'Rules', '$10', '$15', BOT))
    assert.deepEqual([version.number, version.by, version.lines], [2, 'bot', { added: 1, removed: 1 }])
    assert.deepEqual(await showDoc(opened, 'Rules'), ['2 bot Rules: $15 or more.\nOnce per customer.\n', '1 user Rules: $10 or more.\nOnce per customer.\n'])
    // 照抄列表里的文件名也可以
    done(await store.edit(projectId, 'Rules.md', '$15', '$20', BOT))
})

test('signs that mean something in a replacement are only text', async (t) => {
    const { store, projectId } = await openWith(t, 'price: X')
    done(await store.edit(projectId, 'Rules', 'X', "$& $1 $$ $'", BOT))
    assert.equal(await store.read(projectId, { title: 'Rules' }), "price: $& $1 $$ $'")
})

test('a bot is told why a place cannot be changed', async (t) => {
    const opened = await openWith(t, 'aaa and b')
    const { store, projectId, folder } = opened
    const attempt = async (oldText: string, newText: string, title = 'Rules'): Promise<string> => errorOf(await store.edit(projectId, title, oldText, newText, BOT))
    assert.match(await attempt('c', 'd'), /not in this doc/)
    // 重叠的也算两处：aaa 里有两个 aa
    assert.match(await attempt('aa', 'd'), /more than once/)
    assert.match(await attempt('b', 'b'), /nothing to change/)
    assert.match(await attempt('', 'd'), /only be empty when the doc is empty/)
    assert.match(await attempt('b', 'd', 'Rule'), /no project doc/)
    assert.match(await attempt('b', 'd', '../../project'), /no project doc/)
    await putFiles(folder, { 'Gbk.md': Buffer.from([0xbd, 0xf0]) })
    assert.match(await attempt('b', 'd', 'Gbk'), /not UTF-8/)
    assert.deepEqual(await showDoc(opened, 'Rules'), ['1 user Rules: aaa and b'])
})

test('a file name copied from the list means that file, even if another doc is called like it', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    // 列表里写成 Plan.md 和 Plan.md.md
    await save(opened, 'Plan', 'same')
    await save(opened, 'Plan.md', 'same')
    done(await store.edit(projectId, 'Plan.md', 'same', 'first', BOT))
    done(await store.edit(projectId, 'Plan.md.md', 'same', 'second', BOT))
    assert.deepEqual([await store.read(projectId, { title: 'Plan' }), await store.read(projectId, { title: 'Plan.md' })], ['first', 'second'])
    // 只有它的话，当成标题也找得到
    await store.delete(projectId, { title: 'Plan' })
    done(await store.edit(projectId, 'Plan.md', 'second', 'third', BOT))
})

test('a change says when the text it replaced was written', async (t) => {
    const { store, projectId } = await openWith(t, 'a')
    const [before] = (await store.list(projectId)).items
    const edited = done(await store.edit(projectId, 'Rules', 'a', 'b', BOT))
    assert.equal(edited.replacedAt, before?.updatedAt)
    assert.equal(done(await store.create(projectId, { title: 'New', text: 'a' }, BOT)).replacedAt, undefined)
})

test('an empty doc can be filled', async (t) => {
    const { store, projectId } = await openWith(t, '')
    done(await store.edit(projectId, 'Rules', '', 'new', BOT))
    assert.equal(await store.read(projectId, { title: 'Rules' }), 'new')
})

test('a doc with Windows line breaks can be changed across lines', async (t) => {
    const { store, projectId, folder } = await openProject(t)
    await putFiles(folder, { 'Rules.md': '\ufeffone\r\ntwo\r\nthree' })
    done(await store.edit(projectId, 'Rules', 'one\ntwo', '1\r\n2', BOT))
    assert.equal(await store.read(projectId, { title: 'Rules' }), '1\n2\nthree')
    // 存好以后都是 \n 了，agent 照抄的可能还是原来的
    done(await store.edit(projectId, 'Rules', '2\r\nthree', '3', BOT))
    assert.equal(await store.read(projectId, { title: 'Rules' }), '1\n3')
})

test('several changes in one turn are one version, compared with the one before', async (t) => {
    const opened = await openWith(t, 'a\nb\nc')
    const { store, projectId } = opened
    const first = done(await store.edit(projectId, 'Rules', 'a', 'A', { ...BOT, note: 'Fixed a' }))
    const second = done(await store.edit(projectId, 'Rules', 'b', 'B', { ...mergeInto(first), note: 'Fixed b' }))
    const third = done(await store.edit(projectId, 'Rules', 'B', 'B!', { ...mergeInto(second), note: 'Fixed b' }))
    assert.deepEqual([third.version.number, third.version.lines, third.version.note], [2, { added: 2, removed: 2 }, 'Fixed a; Fixed b'])
    assert.deepEqual(await showDoc(opened, 'Rules'), ['2 bot Rules: A\nB!\nc', '1 user Rules: a\nb\nc'])

    // 下一轮另外算一版
    done(await store.edit(projectId, 'Rules', 'c', 'C', BOT))
    assert.equal((await showDoc(opened, 'Rules')).length, 3)
})

test('creating a doc and changing it in the same turn is one version', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    const created = done(await store.create(projectId, { title: 'Rules', text: 'a' }, BOT))
    const { version } = done(await store.edit(projectId, 'Rules', 'a', 'a\nb', mergeInto(created)))
    assert.deepEqual([version.number, version.lines], [1, { added: 2, removed: 0 }])
    assert.deepEqual(await showDoc(opened, 'Rules'), ['1 bot Rules: a\nb'])
})

test('what someone else wrote in between is never merged away', async (t) => {
    const opened = await openWith(t, 'a')
    const { store, projectId, folder } = opened
    const first = done(await store.edit(projectId, 'Rules', 'a', 'a b', BOT))
    await save(opened, 'Rules', 'a b user')
    const second = done(await store.edit(projectId, 'Rules', 'user', 'c', mergeInto(first)))
    assert.deepEqual(await showDoc(opened, 'Rules'), ['4 bot Rules: a b c', '3 user Rules: a b user', '2 bot Rules: a b', '1 user Rules: a'])

    await writeFile(path.join(folder, 'Rules.md'), 'a b c outside')
    done(await store.edit(projectId, 'Rules', 'outside', 'd', mergeInto(second)))
    assert.deepEqual((await showDoc(opened, 'Rules')).slice(0, 2), ['6 bot Rules: a b c d', '5 outside Rules: a b c outside'])
})

test('a version of another history is not merged into', async (t) => {
    const opened = await openWith(t, 'a')
    const { store, projectId } = opened
    const first = done(await store.edit(projectId, 'Rules', 'a', 'b', BOT))
    // 用户把它删掉，又新建了一篇同名的，刚好也有两版
    await store.delete(projectId, { title: 'Rules' })
    await save(opened, 'Rules', '1')
    await save(opened, 'Rules', '2')
    done(await store.edit(projectId, 'Rules', '2', '3', mergeInto(first)))
    assert.deepEqual(await showDoc(opened, 'Rules'), ['3 bot Rules: 3', '2 user Rules: 2', '1 user Rules: 1'])
})

test('a doc is found by its history after it was renamed, deleted or deleted forever', async (t) => {
    const opened = await openProject(t)
    const { store, projectId } = opened
    const { historyId } = done(await store.create(projectId, { title: 'Rules', text: 'a' }, BOT))
    assert.deepEqual(await store.find(projectId, historyId), { title: 'Rules', deleted: false })
    await save(opened, 'Coupon rules', 'a', 'Rules')
    assert.deepEqual(await store.find(projectId, historyId), { title: 'Coupon rules', deleted: false })
    await removeOutside(opened, 'Coupon rules')
    assert.deepEqual(await store.find(projectId, historyId), { title: 'Coupon rules', deleted: true })
    await store.deleteForever(projectId, historyId)
    assert.equal(await store.find(projectId, historyId), null)
    assert.equal(await store.find(projectId, '../..'), null)
})
