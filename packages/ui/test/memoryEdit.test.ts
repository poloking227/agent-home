import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Memory } from '@agent-home/core'
import {
    afterLoad,
    afterSave,
    applyEdit,
    canSave,
    editOf,
    findSame,
    findSaved,
    follow,
    formatDate,
    hasChanges,
    memoryLength,
    moveAt,
    newEdit,
    putBack,
    rankOf,
    relocate,
    without,
    writerOf,
} from '../src/memory/memoryEdit.ts'
import type { MemoryEdit } from '../src/memory/memoryEdit.ts'

const NOW = new Date(2026, 11, 24, 15, 30).getTime()
const A: Memory = { text: 'Use pnpm.', updatedAt: 1 }
const B: Memory = { text: 'Amounts are stored in cents.', updatedAt: 2 }
const C: Memory = { text: 'Written by hand.' }

test('a new memory goes to the end, a changed one stays where it is', () => {
    assert.deepEqual(applyEdit([A, B], { at: 2, text: ' Prices\n include tax. ' }, NOW), [A, B, { text: 'Prices include tax.', updatedAt: NOW }])
    assert.deepEqual(applyEdit([A, B], { at: 0, original: A.text, text: 'Use pnpm only.' }, NOW), [{ text: 'Use pnpm only.', updatedAt: NOW }, B])
})

test('saving without a change keeps the time', () => {
    const items = [A, B]
    assert.equal(applyEdit(items, { at: 0, original: A.text, text: `${A.text} ` }, NOW), items)
})

test('every kind of line break counts as a space, as it does when the file is written', () => {
    const items = [{ text: 'A B', updatedAt: 1 }]
    for (const text of ['A\nB', 'A\r\nB', 'A\u2028B', 'A\u2029B']) assert.equal(applyEdit(items, { at: 0, original: 'A B', text }, NOW), items, JSON.stringify(text))
})

test('only real changes stop you from editing something else', () => {
    assert.equal(hasChanges({ at: 0, original: A.text, text: `${A.text}\n` }), false)
    assert.equal(hasChanges({ at: 0, original: A.text, text: '' }), true)
    assert.equal(hasChanges({ at: 2, text: ' ' }), false)
    assert.equal(hasChanges({ at: 2, text: 'x' }), true)
    assert.equal(canSave({ at: 0, original: A.text, text: ' \n' }), false)
})

test('the memory being edited is found again when the list changes', () => {
    const edit = { at: 1, original: B.text, text: 'Changed' }
    assert.deepEqual(relocate(edit, [A, B, C]), edit)
    assert.deepEqual(relocate(edit, [B]), { ...edit, at: 0 })
    assert.deepEqual(relocate(edit, [C, A, B]), { ...edit, at: 2 })
    // 已经不在了，写好的文字当作新加的
    assert.deepEqual(relocate(edit, [A, C]), { at: 2, text: 'Changed' })
    assert.deepEqual(relocate({ at: 1, text: 'New' }, [A, B, C]), { at: 3, text: 'New' })
})

test('what is typed while saving is kept, as a change to the memory just saved', () => {
    const changed = [{ text: 'Use pnpm only.', updatedAt: NOW }, B]
    assert.equal(afterSave({ at: 0, original: A.text, text: 'Use pnpm only.' }, changed, 0, changed), undefined)
    assert.equal(afterSave({ at: 0, original: A.text, text: 'Use pnpm only.\n' }, changed, 0, changed), undefined)
    assert.deepEqual(afterSave({ at: 0, original: A.text, text: 'Use pnpm only. Always.' }, changed, 0, changed), { at: 0, original: 'Use pnpm only.', text: 'Use pnpm only. Always.' })

    const added = [A, B, { text: 'New', updatedAt: NOW }]
    assert.equal(afterSave({ at: 2, text: 'New' }, added, 2, added), undefined)
    assert.deepEqual(afterSave({ at: 2, text: 'New one' }, added, 2, added), { at: 2, original: 'New', text: 'New one' })
})

test('deleting or restoring one of several equal memories does not move the edit to another', () => {
    const items = [1, 2, 3].map((updatedAt) => ({ text: 'Same', updatedAt }))
    const edit = { at: 1, original: 'Same', text: 'Changed' }
    /** 存好以后读回来的不是同一个对象，在真实的 App 里它们隔着 IPC */
    const change = (from: MemoryEdit, before: Memory[], sent: Memory[]) => follow(from, before, sent, structuredClone(sent))
    assert.deepEqual(change(edit, items, without(items, 0)), { ...edit, at: 0 })
    assert.deepEqual(change(edit, items, without(items, 2)), edit)
    assert.deepEqual(change({ ...edit, at: 0 }, without(items, 0), items), edit)
    assert.deepEqual(change(edit, without(items, 2), items), edit)
    // 正在写的那条自己被删掉了，写好的文字不能丢，也不能变成在改别的一条；新加的始终在最后
    assert.deepEqual(change(edit, items, without(items, 1)), { at: 2, text: 'Changed' })
    assert.deepEqual(change({ at: 3, text: 'New' }, items, without(items, 0)), { at: 2, text: 'New' })
})

test('undo puts a deleted memory back in its place', () => {
    const items = [A, B, C]
    assert.deepEqual(putBack(without(items, 1), B, 1), items)
    assert.deepEqual(putBack(without(items, 2), C, 2), items)
    assert.deepEqual(putBack([], A, 0), [A])
})

test('dates always show the year', () => {
    assert.equal(formatDate(NOW), 'Dec 24, 2026')
    assert.equal(memoryLength([A, C]), A.text.length + C.text.length)
})

test('a memory a bot wrote becomes the user’s once the user changes it', () => {
    const items = [{ text: 'Use pnpm.', updatedAt: 1, by: 'Frontend' }]
    assert.deepEqual(applyEdit(items, { at: 0, original: 'Use pnpm.', text: 'Always use pnpm.' }, 2), [{ text: 'Always use pnpm.', updatedAt: 2 }])
    // 没有改动就还是 bot 的
    assert.equal(applyEdit(items, { at: 0, original: 'Use pnpm.', text: 'Use pnpm.' }, 2), items)
})

/* ---------- 和团队共享的项目，分两组 ---------- */

const LI: Memory = { text: 'Amounts are stored in cents.', updatedAt: 1, person: 'Li Wei', by: 'Reviewer', shared: true, file: '1.md' }
const US: Memory = { text: 'Use pnpm.', updatedAt: 2, shared: true, file: '2.md' }
const ME: Memory = { text: 'Reply in Chinese.', updatedAt: 3, by: 'Frontend' }
const PORT: Memory = { text: 'The shop runs on port 4100.', updatedAt: 4 }

/** 假装是 core：给团队新加的起文件名（排在最前面，和加的位置不一样），两组分开排。shared 表示团队的排在前面，先后由 core 定，两种都要对 */
function store(sent: Memory[], first: 'shared' | 'own' = 'shared'): Memory[] {
    const named = structuredClone(sent).map((item, index) => (item.shared && !item.file ? { ...item, file: `0-${index}.md` } : item))
    const shared = named.filter((item) => item.shared).sort((a, b) => (a.file ?? '').localeCompare(b.file ?? ''))
    const own = named.filter((item) => !item.shared)
    return first === 'shared' ? [...shared, ...own] : [...own, ...shared]
}

const texts = (items: Memory[], shared: boolean) => items.filter((item) => Boolean(item.shared) === shared).map(({ text }) => text)

test('a new memory goes to the group it was added in', () => {
    const edit = { ...newEdit([LI, ME], 'shared'), text: 'New' }
    assert.deepEqual(edit, { at: 2, text: 'New', shared: true })
    assert.deepEqual(applyEdit([LI, ME], edit, NOW).at(-1), { text: 'New', updatedAt: NOW, shared: true })
    assert.deepEqual(applyEdit([LI, ME], { ...newEdit([LI, ME], 'own'), text: 'New' }, NOW).at(-1), { text: 'New', updatedAt: NOW })
})

test('changing a shared memory keeps its file, and makes it the user’s', () => {
    const edit = { ...editOf(LI, 1), text: 'Amounts are in cents.' }
    assert.deepEqual(applyEdit([ME, LI], edit, NOW), [ME, { text: 'Amounts are in cents.', updatedAt: NOW, shared: true, file: '1.md' }])
    assert.deepEqual(applyEdit([ME, LI], { ...editOf(ME, 0), text: 'Reply in English.' }, NOW), [{ text: 'Reply in English.', updatedAt: NOW }, LI])
})

test('what is typed while saving goes to the memory just saved, wherever it ended up', () => {
    for (const first of ['shared', 'own'] as const) {
        const items = store([LI, US, ME, PORT], first)
        for (const side of ['shared', 'own'] as const) {
            const edit = { ...newEdit(items, side), text: 'New' }
            const sent = applyEdit(items, edit, NOW)
            const saved = store(sent, first)
            assert.equal(afterSave(edit, sent, sent.length - 1, saved), undefined)
            const next = afterSave({ ...edit, text: 'New one' }, sent, sent.length - 1, saved)
            assert.equal(next?.original, 'New')
            assert.equal(next?.text, 'New one')
            assert.equal(saved[next?.at ?? -1]?.text, 'New')
            assert.equal(next?.shared, side === 'shared' ? true : undefined)
            // 接着存，改的是同一条，不会再多出一条
            const again = applyEdit(saved, next!, NOW)
            assert.deepEqual([...texts(again, true), ...texts(again, false)].sort(), [LI, US, ME, PORT].map(({ text }) => text).concat('New one').sort())
        }
    }
})

test('a new shared memory with the same text as another is told apart', () => {
    const items = [LI, US, ME]
    const edit = { ...newEdit(items, 'shared'), text: US.text }
    const sent = applyEdit(items, edit, NOW)
    const saved = store(sent)
    assert.equal(saved[findSaved(sent, sent.length - 1, saved)]?.updatedAt, NOW)
    // 自己的里也有一样的字，不能认错组
    const own = store([US, { text: US.text, updatedAt: 9 }], 'own')
    assert.deepEqual(relocate(editOf(US, 0), own), editOf(US, 1))
    assert.deepEqual(relocate({ at: 0, original: US.text, text: 'x' }, store([US, { text: US.text, updatedAt: 9 }])), { at: 1, original: US.text, text: 'x' })
})

test('moving a memory changes sides, and nothing else about it', () => {
    assert.deepEqual(moveAt([LI, ME], 1), [LI, { ...ME, shared: true }])
    // 文件名和人的名字只有团队的才有
    assert.deepEqual(moveAt([LI, ME], 0), [{ text: LI.text, updatedAt: 1, by: 'Reviewer' }, ME])
})

test('undoing a move puts the memory back as it was, in its place', () => {
    for (const first of ['shared', 'own'] as const) {
        const items = store([LI, US, ME, PORT], first)
        items.forEach((item, at) => {
            const sent = moveAt(items, at)
            const saved = store(sent, first)
            const movedTo = saved[findSaved(sent, at, saved)]!
            assert.deepEqual([movedTo.text, movedTo.updatedAt, movedTo.by, movedTo.shared], [item.text, item.updatedAt, item.by, item.shared ? undefined : true])

            // 这期间 bot 又记了两条，每组一条
            const later = store([...saved, { text: 'Bot, shared', updatedAt: 8, shared: true }, { text: 'Bot, own', updatedAt: 8 }], first)
            const from = findSame(later, movedTo)
            const back = store(putBack(without(later, from), item, rankOf(items, at)), first)
            assert.deepEqual(texts(back, false), [ME.text, PORT.text, 'Bot, own'])
            assert.deepEqual(back.find(({ text }) => text === item.text), item)
            assert.equal(back.length, 6)
        })
    }
})

test('a moved memory that has changed since is not found, so it is not undone', () => {
    const movedTo = { ...ME, shared: true as const, file: '3.md' }
    assert.equal(findSame([LI, movedTo], movedTo), 1)
    assert.equal(findSame([LI, { ...movedTo, text: 'Reply in English.' }], movedTo), -1)
    assert.equal(findSame([LI, { ...movedTo, updatedAt: 9 }], movedTo), -1)
    // 同样的字在另一边，不是它
    assert.equal(findSame([LI, ME], movedTo), -1)
})

test('undoing a delete works in both groups', () => {
    for (const first of ['shared', 'own'] as const) {
        const items = store([LI, US, ME, PORT], first)
        items.forEach((item, at) => {
            const saved = store(without(items, at), first)
            assert.deepEqual(store(putBack(saved, item, rankOf(items, at)), first), items)
        })
    }
})

test('the memory being edited stays the same one while others are moved, deleted and put back', () => {
    // 两组里各有两条一样的字
    const twin = (updatedAt: number, file?: string): Memory => ({ text: 'Same', updatedAt, ...(file && { shared: true, file }) })
    for (const first of ['shared', 'own'] as const) {
        const items = store([twin(1, '1.md'), twin(2, '2.md'), twin(3), twin(4)], first)
        items.forEach((item, at) => {
            const edit = { ...editOf(item, at), text: 'Changed' }
            const check = (next: MemoryEdit, saved: Memory[], label: string) => {
                assert.deepEqual([saved[next.at]?.updatedAt, next.text, next.shared, next.original], [item.updatedAt, 'Changed', item.shared, 'Same'], `${first} ${at} ${label}`)
            }
            items.forEach((other, index) => {
                if (index === at) return
                const without1 = without(items, index)
                const deleted = store(without1, first)
                const afterDelete = follow(edit, items, without1, deleted)
                check(afterDelete, deleted, `delete ${index}`)
                const restored = putBack(deleted, other, rankOf(items, index))
                check(follow(afterDelete, deleted, restored, store(restored, first)), store(restored, first), `restore ${index}`)

                const sent = moveAt(items, index)
                const moved = store(sent, first)
                const afterMove = follow(edit, items, sent, moved, { from: index, to: index })
                check(afterMove, moved, `move ${index}`)
                const from = findSaved(sent, index, moved)
                const back = putBack(without(moved, from), other, rankOf(items, index))
                check(follow(afterMove, moved, back, store(back, first), { from, to: back.indexOf(other) }), store(back, first), `move back ${index}`)
            })
        })
    }
})

test('editing the memory that is being moved goes on in the other group', () => {
    const items = [LI, ME]
    const sent = moveAt(items, 1)
    const saved = store(sent)
    const next = follow({ ...editOf(ME, 1), text: 'Changed' }, items, sent, saved, { from: 1, to: 1 })
    assert.equal(next.shared, true)
    assert.equal(saved[next.at]?.text, ME.text)
    assert.equal(next.file, saved[next.at]?.file)
})

test('a bot saving something does not move what is being written to the other group', () => {
    const loaded = (items: Memory[]) => ({ items, sharing: true })
    const edit = { ...editOf(US, 1), text: 'Changed' }
    // 前面多了一条，后面少了一条
    assert.deepEqual(afterLoad(edit, loaded([PORT, LI, C, US])), { ...edit, at: 3 })
    assert.deepEqual(afterLoad({ at: 2, text: 'New', shared: true }, loaded([LI, US, ME, PORT])), { at: 4, text: 'New', shared: true })
    // 改的那条没有了，文字留在原来那一组，算新加的。另一组有一样的字也不算
    assert.deepEqual(afterLoad(edit, loaded([LI, { text: US.text, updatedAt: 2 }])), { at: 2, text: 'Changed', shared: true })
    // 队友改了同一个文件：不能当作还在改它，否则会盖掉他的
    assert.deepEqual(afterLoad(edit, loaded([LI, { ...US, text: 'Use npm.' }])), { at: 2, text: 'Changed', shared: true })
})

test('what is being written for the team is not lost when the shared memory is gone', () => {
    const edit = { ...editOf(US, 1), text: 'Changed' }
    // 只是没读出来：先留着，读出来以后还是在改那一条
    const kept = afterLoad(edit, { items: [ME, PORT], sharing: true, sharedFailed: true })
    assert.deepEqual(kept, edit)
    assert.deepEqual(afterLoad(kept!, { items: [ME, PORT, LI, US], sharing: true }), { ...edit, at: 3 })
    // 不再共享了：变成自己的一条
    assert.deepEqual(afterLoad(edit, { items: [ME], sharing: false }), { at: 1, text: 'Changed' })
    // 没动过的就不写了，不然会冒出一条和团队的一样的
    assert.equal(afterLoad(editOf(US, 1), { items: [ME], sharing: false }), undefined)
    assert.equal(afterLoad(newEdit([LI, US], 'shared'), { items: [ME], sharing: true, sharedFailed: true }), undefined)
    // 自己的不受影响
    assert.deepEqual(afterLoad({ ...editOf(ME, 2), text: 'Changed' }, { items: [ME], sharing: true, sharedFailed: true }), { ...editOf(ME, 0), text: 'Changed' })
})

test('teammates are named, with their bots', () => {
    assert.equal(writerOf(LI), 'Li Wei’s bot Reviewer')
    assert.equal(writerOf({ ...LI, by: undefined }), 'Li Wei')
    assert.equal(writerOf(ME), 'Frontend')
    assert.equal(writerOf(PORT), undefined)
})

test('an edit of a shared file never goes over to another file with the same text', () => {
    const first: Memory = { text: 'Use npm.', updatedAt: 1, shared: true, file: 'a.md' }
    const edit = { ...editOf(first, 0), text: 'Use pnpm.' }
    const other: Memory = { ...first, file: 'b.md' }
    // 队友改了 a.md，或者删了，剩下的 b.md 文字一样
    for (const items of [[{ ...first, text: 'Use yarn.' }, other], [other]]) assert.deepEqual(relocate(edit, items), { at: items.length, text: 'Use pnpm.', shared: true })
    assert.deepEqual(relocate(edit, [other, first]), { ...edit, at: 1 })
})

test('an edit that waits for the shared memory is not touched by changes to the user’s own', () => {
    const edit = { ...editOf({ text: 'Use npm.', updatedAt: 1, shared: true, file: 'a.md' }, 2), text: 'Use pnpm.' }
    const own = [A, B]
    const waiting = afterLoad(edit, { items: own, sharing: true, sharedFailed: true })
    assert.deepEqual(waiting, edit)
    // 删掉自己的一条，再撤销
    const next = without(own, 0)
    const after = follow(edit, own, next, structuredClone(next))
    assert.deepEqual(after, edit)
    assert.deepEqual(follow(after, next, own, structuredClone(own)), edit)
    // 读出来以后接着改原来的那个文件
    const items: Memory[] = [A, { text: 'Use npm.', updatedAt: 1, shared: true, file: 'a.md' }]
    assert.deepEqual(afterLoad(after, { items, sharing: true }), { ...edit, at: 1 })
})
