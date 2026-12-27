import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DiffLine, DocVersion } from '@agent-home/core'
import { compareOptions, describeAuthor, describeDeleted, describeSame, describeVersion, explainDeleted, formatVersionTime } from '../src/docs/docVersion.ts'
import { formatDateTime } from '../src/memory/memoryEdit.ts'

/** 第 number 版，在 12 月的第 number 天保存 */
function version(number: number, more: Partial<DocVersion> = {}): DocVersion {
    return { number, savedAt: new Date(2026, 11, number, 9, 30).getTime(), by: 'user', title: 'Coupon rules', summary: `Change ${number}`, ...more }
}

/** 和接口给的一样，最新的在前 */
function history(...versions: DocVersion[]): DocVersion[] {
    return versions.sort((a, b) => b.number - a.number)
}

const UNCHANGED: DiffLine = { before: 1, after: 1, parts: [{ text: 'Once per customer.', changed: false }] }

test('a change is described by its first line', () => {
    const versions = history(version(1), version(2), version(3, { summary: undefined }))
    assert.equal(describeVersion(version(2), versions), 'Change 2')
    // 只加减了空行，没什么可写的
    assert.equal(describeVersion(version(3, { summary: undefined }), versions), '')
})

test('the first version says so, whatever is in it', () => {
    const first = version(1)
    assert.equal(describeVersion(first, [first]), 'First version')
    assert.equal(describeVersion({ ...first, by: 'outside', summary: undefined }, history(first, version(2))), 'First version')
})

test('a new title comes before what changed in the text', () => {
    const versions = history(version(1, { title: 'Coupons' }), version(2), version(3))
    assert.equal(describeVersion(version(2), versions), 'Renamed from “Coupons”')
    // 只和前一版比，不管更早的
    assert.equal(describeVersion(version(3), versions), 'Change 3')
    // 只改了大小写也是改了名
    assert.equal(describeVersion(version(2, { title: 'coupons' }), versions), 'Renamed from “Coupons”')
})

test('a restored version says which one it was, before anything else', () => {
    const restored = version(4, { title: 'New title', restored: 2 })
    const versions = history(version(1), version(2), version(3), restored)
    assert.equal(describeVersion(restored, versions), `Restored from ${formatDateTime(version(2).savedAt)}`)
    // 之后再改的，照常写改了什么
    assert.equal(describeVersion(version(5, { title: 'New title' }), history(...versions, version(5))), 'Change 5')
})

test('a version can be compared with every other one, the one before it comes first', () => {
    const versions = history(version(1), version(2), version(3), version(4), version(5))
    const time = (number: number) => ({ number, label: formatDateTime(version(number).savedAt) })
    const latest = { number: 5, label: 'Current version' }
    assert.deepEqual(compareOptions(version(3), versions, 'Current version'), [{ number: 2, label: 'Previous version' }, latest, time(4), time(1)])
    // 最新的一版不和自己比；倒数第二版的后面就是它，也只列一次
    assert.deepEqual(compareOptions(version(5), versions, 'Current version'), [{ number: 4, label: 'Previous version' }, time(3), time(2), time(1)])
    assert.deepEqual(compareOptions(version(4), versions, 'Current version'), [{ number: 3, label: 'Previous version' }, latest, time(2), time(1)])
    // 第一版前面什么都没有，0 表示和空白比
    assert.deepEqual(compareOptions(version(1), versions, 'Current version'), [{ number: 0, label: 'Nothing, this is the first version' }, latest, time(4), time(3), time(2)])
})

test('versions saved in the same minute are told apart by the second', () => {
    const at = (number: number, ...time: [number, number, number, number]) => version(number, { savedAt: new Date(2026, 11, 24, ...time).getTime() })
    const [first, second, third, fourth] = [at(1, 17, 24, 59, 999), at(2, 17, 25, 0, 0), at(3, 17, 25, 59, 999), at(4, 17, 26, 0, 0)]
    const versions = history(first, second, third, fourth, version(5, { ...fourth, number: 5, savedAt: fourth.savedAt + 60_000, restored: 2 }))
    const shown = (item: DocVersion) => formatVersionTime(item, versions).replaceAll('\u202f', ' ')
    assert.equal(shown(second), 'Dec 24, 2026, 5:25:00 PM')
    assert.equal(shown(third), 'Dec 24, 2026, 5:25:59 PM')
    // 只差一毫秒，但不在同一分钟里，看得出来就不带
    assert.equal(shown(first), 'Dec 24, 2026, 5:24 PM')
    assert.equal(shown(fourth), 'Dec 24, 2026, 5:26 PM')

    // 可以和哪些版本比，以及恢复的是哪一版，写的是同样的时间
    assert.deepEqual(compareOptions(fourth, versions, 'Current version').slice(2).map(({ label }) => label), [second, first].map((item) => formatVersionTime(item, versions)))
    assert.equal(describeVersion(version(5, { restored: 2 }), versions), `Restored from ${formatVersionTime(second, versions)}`)
})

test('the last version of a deleted doc is not called current', () => {
    const versions = history(version(1), version(2))
    assert.deepEqual(compareOptions(version(1), versions, 'Last version'), [{ number: 0, label: 'Nothing, this is the first version' }, { number: 2, label: 'Last version' }])
    assert.deepEqual(compareOptions(version(2), versions, 'Last version'), [{ number: 1, label: 'Previous version' }])
})

test('when no line was added or removed, a sentence says why', () => {
    assert.equal(describeSame([UNCHANGED], true), 'These two versions are the same.')
    assert.equal(describeSame([UNCHANGED], false), 'Only the title changed.')
    assert.equal(describeSame([], true), 'This version is empty.')
    assert.equal(describeSame([], false), 'This version is empty.')

    const text = UNCHANGED.parts
    assert.equal(describeSame([UNCHANGED, { after: 2, parts: text }], false), undefined)
    assert.equal(describeSame([{ before: 1, parts: text }], true), undefined)
})

test('a doc deleted outside has no date', () => {
    const deletedAt = new Date(2026, 11, 21, 17).getTime()
    assert.equal(describeDeleted({ deletedAt }, 'shop-web'), 'Deleted Dec 21, 2026')
    assert.equal(describeDeleted({}, 'shop-web'), 'Deleted outside Agent Home')
    assert.equal(explainDeleted({ deletedAt }, 'shop-web'), 'Deleted Dec 21, 2026. Bots can no longer read it.')
    assert.equal(explainDeleted({}, 'shop-web'), 'Deleted outside Agent Home. Bots can no longer read it.')
})

test('a shared doc that is not in the code now may only be on another branch', () => {
    const away = { shared: true } as const
    assert.equal(describeDeleted(away, 'shop-web'), 'Not in shop-web now')
    assert.equal(
        explainDeleted(away, 'shop-web'),
        'Not in shop-web now. It may be on another branch, or someone deleted it. Bots can no longer read it. Restore puts it back in shop-web.',
    )
    // 在 App 里删的，就是删掉了
    const deletedAt = new Date(2026, 11, 21, 17).getTime()
    assert.equal(explainDeleted({ ...away, deletedAt }, 'shop-web'), 'Deleted Dec 21, 2026. Bots can no longer read it.')
})

test('a change by a bot has its name and what it says about it', () => {
    const first = version(1, { by: 'bot', bot: 'Frontend', note: 'Lists the rules' })
    const second = version(2, { by: 'bot', bot: 'Frontend' })
    assert.deepEqual([first, second, version(3), version(4, { by: 'outside' })].map(describeAuthor), ['Frontend', 'Frontend', 'You', 'Outside Agent Home'])
    assert.equal(describeVersion(first, history(first, second)), 'Lists the rules')
    // 没写说明的，和用户改的一样写改动的第一行
    assert.equal(describeVersion(second, history(first, second)), 'Change 2')
})
