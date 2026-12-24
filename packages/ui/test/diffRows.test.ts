import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DiffLine } from '@agent-home/core'
import { toDiffRows } from '../src/docs/diffRows.ts'

/** 一个字符是一行：. 是没改的，+ 是加的，- 是减的 */
function diff(marks: string): DiffLine[] {
    let before = 0
    let after = 0
    return [...marks].map((mark) => ({
        ...(mark !== '+' && { before: ++before }),
        ...(mark !== '-' && { after: ++after }),
        parts: [{ text: mark, changed: false }],
    }))
}

/** 把要显示的行写回一个字符一行，收起来的一段写成 [几行] */
function show(marks: string, { opened = [], all = false }: { opened?: number[]; all?: boolean } = {}): string {
    const { rows, hidden } = toDiffRows(diff(marks), new Set(opened), all)
    const shown = rows.map((row) => (row.kind === 'fold' ? `[${row.count}]` : row.line.parts[0]?.text)).join('')
    return hidden > 0 ? `${shown} and ${hidden} more` : shown
}

test('unchanged lines are kept up to the third one from a change, the rest is folded', () => {
    assert.equal(show('+.......'), '+...[4]')
    assert.equal(show('.......+'), '[4]...+')
    assert.equal(show('..........-..........'), '[7]...-...[7]')
})

test('fewer than 4 lines are not folded', () => {
    // 离改动第 4 行开始才算远，所以旁边要有 7 行才收
    assert.equal(show('+......'), '+......')
    assert.equal(show('......+'), '......+')
    // 夹在两处改动中间的，两头各留 3 行
    assert.equal(show('+.........+'), '+.........+')
    assert.equal(show('+..........-'), '+...[4]...-')
})

test('each stretch is folded on its own', () => {
    assert.equal(show('.........-+..........+.-........'), '[6]...-+...[4]...+.-...[5]')
})

test('nothing changed, everything changed, and no lines at all', () => {
    assert.equal(show('...'), '...')
    assert.equal(show('............'), '[12]')
    assert.equal(show('-+-+++'), '-+-+++')
    assert.equal(show('++++++++++'), '++++++++++')
    assert.equal(show(''), '')
})

test('a fold opens in place, the others stay closed', () => {
    const marks = '........+...........+........'
    assert.equal(show(marks), '[5]...+...[5]...+...[5]')
    assert.equal(show(marks, { opened: [0] }), '........+...[5]...+...[5]')
    assert.equal(show(marks, { opened: [12, 24] }), '[5]...+...........+........')
    assert.equal(show(marks, { opened: [0, 12, 24] }), marks)
})

test('a fold knows which lines it stands for', () => {
    const lines = diff('+..........-')
    assert.deepEqual(toDiffRows(lines, new Set(), false).rows[4], { kind: 'fold', start: 4, count: 4 })
    // 点开以后，正好接在前后留着的行中间，一行不多一行不少
    assert.deepEqual(
        toDiffRows(lines, new Set([4]), false).rows,
        lines.map((line) => ({ kind: 'line', line })),
    )
})

test('a very long diff stops after 500 rows until all of it is asked for', () => {
    assert.equal(show('+'.repeat(500)), '+'.repeat(500))
    assert.equal(show('+'.repeat(501)), `${'+'.repeat(500)} and 1 more`)
    assert.equal(show('-'.repeat(1312)), `${'-'.repeat(500)} and 812 more`)
    assert.equal(show('-'.repeat(1312), { all: true }), '-'.repeat(1312))
})

test('a fold counts as one row', () => {
    // 496 行改动、留着的 3 行，第 500 行正好是收起来的那一段
    assert.equal(show(`${'+'.repeat(496)}${'.'.repeat(20)}${'+'.repeat(94)}`), `${'+'.repeat(496)}...[14] and 97 more`)
    assert.equal(show(`+${'.'.repeat(2000)}+`), '+...[1994]...+')
})

test('opening a fold takes nothing else away', () => {
    // 展开以后超过 500 行了，后面的改动照样看得到
    const marks = `+${'.'.repeat(2000)}+`
    assert.equal(show(marks, { opened: [4] }), marks)

    const long = `+${'.'.repeat(20)}${'+'.repeat(600)}`
    assert.equal(show(long), `+...[14]...${'+'.repeat(492)} and 108 more`)
    assert.equal(show(long, { opened: [4] }), `+${'.'.repeat(20)}${'+'.repeat(492)} and 108 more`)
})

test('asking for all rows does not open the folds', () => {
    assert.equal(show(`+${'.'.repeat(20)}${'+'.repeat(600)}`, { all: true }), `+...[14]...${'+'.repeat(600)}`)
})
