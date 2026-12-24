import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatDocs } from '../src/doc.ts'

/** 本地时间 2026-12-24 15:30:07.042，和运行测试的电脑在哪个时区无关 */
const TIME = new Date(2026, 11, 24, 15, 30, 7, 42).getTime()

test('the list for the agent has one line for each doc, ordered by title', () => {
    const docs = [{ title: 'Release checklist', updatedAt: TIME }, { title: '优惠券规则', updatedAt: TIME }, { title: 'Coupon rules', updatedAt: TIME }]
    const text = '- 2026-12-24 15:30:07.042 Coupon rules.md\n- 2026-12-24 15:30:07.042 Release checklist.md\n- 2026-12-24 15:30:07.042 优惠券规则.md'
    assert.equal(formatDocs(docs), text)
    // 最近改过的排在前面的列表，换个顺序写出来也一样，否则会以为文档变了
    assert.equal(formatDocs([...docs].reverse()), text)
    assert.equal(formatDocs([]), '')
})

test('two saves within the same second can be told apart', () => {
    assert.notEqual(formatDocs([{ title: 'Coupon rules', updatedAt: TIME }]), formatDocs([{ title: 'Coupon rules', updatedAt: TIME + 1 }]))
})
