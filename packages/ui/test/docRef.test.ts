import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DocInfo, DocRef } from '@agent-home/core'
import { hasSharedTwin, isAsItWas, isSameDoc, keyOf, refOf } from '../src/docs/docRef.ts'

const OWN: DocRef = { title: 'Coupon rules' }
const SHARED: DocRef = { title: 'Coupon rules', shared: true }

test('a doc of your own and a shared one with the same title are two docs', () => {
    assert.equal(isSameDoc(OWN, SHARED), false)
    assert.equal(isSameDoc(OWN, { ...OWN }), true)
    // 没有共享时的键就是标题
    assert.equal(keyOf(OWN), 'Coupon rules')
    assert.notEqual(keyOf(SHARED), keyOf(OWN))
})

test('only the title and the side are sent to the main process', () => {
    const info = { updatedAt: 1, text: 'Once per customer.' }
    assert.deepEqual(refOf({ ...OWN, ...info }), OWN)
    assert.deepEqual(refOf({ ...SHARED, ...info }), SHARED)
})

test('only your own doc says that a shared one has the same title', () => {
    assert.equal(hasSharedTwin(OWN, [OWN, SHARED]), true)
    assert.equal(hasSharedTwin(SHARED, [OWN, SHARED]), false)
    assert.equal(hasSharedTwin(OWN, [OWN, { title: 'Coupons', shared: true }]), false)
    // 不分大小写，é 写成一个字符还是两个也一样：在 macOS 和 Windows 上是同一个文件名
    assert.equal(hasSharedTwin({ title: 'Caf\u00e9' }, [{ title: 'CAFE\u0301', shared: true }]), true)
})

test('a doc is as it was only while it is on the same side and has not been changed', () => {
    const moved: DocInfo = { ...OWN, updatedAt: 1 }
    assert.equal(isAsItWas(moved, [{ ...SHARED, updatedAt: 2 }, { ...OWN, updatedAt: 1 }]), true)
    assert.equal(isAsItWas(moved, [{ ...OWN, updatedAt: 2 }]), false)
    assert.equal(isAsItWas(moved, [{ ...SHARED, updatedAt: 1 }]), false)
    assert.equal(isAsItWas(moved, []), false)
})
