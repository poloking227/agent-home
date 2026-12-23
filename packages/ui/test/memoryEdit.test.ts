import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Memory } from '@agent-home/core'
import { applyEdit, canSave, formatDate, hasChanges, insertAt, memoryLength, relocate, without } from '../src/memory/memoryEdit.ts'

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

test('undo puts a deleted memory back in its place', () => {
    const items = [A, B, C]
    assert.deepEqual(insertAt(without(items, 1), 1, B), items)
    assert.deepEqual(insertAt(without(items, 2), 2, C), items)
})

test('dates always show the year', () => {
    assert.equal(formatDate(NOW), 'Dec 24, 2026')
    assert.equal(memoryLength([A, C]), A.text.length + C.text.length)
})
