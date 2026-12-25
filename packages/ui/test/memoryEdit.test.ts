import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Memory } from '@agent-home/core'
import { afterInsert, afterRemove, afterSave, applyEdit, canSave, formatDate, hasChanges, insertAt, memoryLength, relocate, without } from '../src/memory/memoryEdit.ts'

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
    assert.equal(afterSave({ at: 0, original: A.text, text: 'Use pnpm only.' }, changed), undefined)
    assert.equal(afterSave({ at: 0, original: A.text, text: 'Use pnpm only.\n' }, changed), undefined)
    assert.deepEqual(afterSave({ at: 0, original: A.text, text: 'Use pnpm only. Always.' }, changed), { at: 0, original: 'Use pnpm only.', text: 'Use pnpm only. Always.' })

    const added = [A, B, { text: 'New', updatedAt: NOW }]
    assert.equal(afterSave({ at: 2, text: 'New' }, added), undefined)
    assert.deepEqual(afterSave({ at: 2, text: 'New one' }, added), { at: 2, original: 'New', text: 'New one' })
})

test('deleting or restoring one of several equal memories does not move the edit to another', () => {
    const items = [1, 2, 3].map((updatedAt) => ({ text: 'Same', updatedAt }))
    const edit = { at: 1, original: 'Same', text: 'Changed' }
    assert.deepEqual(afterRemove(edit, 0, without(items, 0)), { ...edit, at: 0 })
    assert.deepEqual(afterRemove(edit, 2, without(items, 2)), edit)
    assert.deepEqual(afterInsert({ ...edit, at: 0 }, 0, items), edit)
    assert.deepEqual(afterInsert(edit, 2, items), edit)
    // 正在写的那条自己被删掉了，写好的文字不能丢；新加的始终在最后
    assert.deepEqual(afterRemove({ at: 0, original: A.text, text: 'Changed' }, 0, [B]), { at: 1, text: 'Changed' })
    assert.deepEqual(afterRemove({ at: 3, text: 'New' }, 0, without(items, 0)), { at: 2, text: 'New' })
})

test('undo puts a deleted memory back in its place', () => {
    const items = [A, B, C]
    assert.deepEqual(insertAt(without(items, 1), 1, B), items)
    assert.deepEqual(insertAt(without(items, 2), 2, C), items)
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
