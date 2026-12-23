import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatInstructions, formatMemory, isMemoryList, KnownMemory, parseMemory } from '../src/memory.ts'

/** 本地时间 2026-12-24 15:30，和运行测试的电脑在哪个时区无关 */
const TIME = new Date(2026, 11, 24, 15, 30).getTime()

test('each memory is one line that starts with its time', () => {
    const text = formatMemory([{ text: 'Amounts are stored in cents.', updatedAt: TIME + 59_000 }, { text: 'Use pnpm.' }])
    assert.equal(text, '- 2026-12-24 15:30 Amounts are stored in cents.\n- Use pnpm.')
    assert.deepEqual(parseMemory(text), [{ text: 'Amounts are stored in cents.', updatedAt: TIME }, { text: 'Use pnpm.' }])
})

test('line breaks become spaces, and empty memories are left out', () => {
    assert.equal(formatMemory([{ text: ' One \r\n\n  two\u2028three ' }, { text: ' \n ' }]), '- One two three')
})

test('a file edited by hand is still understood', () => {
    assert.deepEqual(parseMemory('Use pnpm.\r\n\r\n  * No semicolons.\n-\n- 2026-12-24 15:30   Prices include tax.\n2026-12-24 15:30 No dash.\n'), [
        { text: 'Use pnpm.' },
        { text: 'No semicolons.' },
        { text: 'Prices include tax.', updatedAt: TIME },
        { text: 'No dash.', updatedAt: TIME },
    ])
})

test('something that only looks like a time stays in the text', () => {
    for (const text of ['2026-02-30 10:00 The office is closed.', '2026-12-24 25:00 Late.', '2026-12-24 is a holiday.', '2026-12-24 15:30']) {
        assert.deepEqual(parseMemory(`- ${text}`), [{ text }])
    }
})

test('a memory that starts with a dash keeps it', () => {
    const items = [{ text: '- is not a bullet here', updatedAt: TIME }, { text: '--force is never allowed.' }]
    assert.deepEqual(parseMemory(formatMemory(items)), items)
})

test('only a list of memories passes the check', () => {
    assert.equal(isMemoryList([{ text: 'a' }, { text: 'b', updatedAt: 1 }]), true)
    for (const bad of [null, {}, [null], ['a'], [{ text: 1 }], [{ text: 'a', updatedAt: '1' }], [{ text: 'a', updatedAt: NaN }], [{ text: 'a', updatedAt: Infinity }], [{ text: 'a', updatedAt: -1 }]]) {
        assert.equal(isMemoryList(bad), false, JSON.stringify(bad))
    }
})

test('a chat starts with the memory, the role and which of them wins', () => {
    assert.match(chatInstructions('Review code.', '- Use pnpm.') ?? '', /^Project memory\.[^]*later time[^]*<project_memory>\n- Use pnpm\.\n<\/project_memory>\n\nReview code\.\n\n[^]*use this order/)
    assert.match(chatInstructions(undefined, '- Use pnpm.') ?? '', /^Project memory\.[^]*use this order/)
})

test('without memory only the role and the order are left, without a role nothing is', () => {
    const roleOnly = chatInstructions('Review code.', '') ?? ''
    assert.match(roleOnly, /^Review code\.\n\n[^]*use this order/)
    assert.doesNotMatch(roleOnly, /<project_memory>/)
    assert.equal(chatInstructions(undefined, ''), undefined)
})

test('a chat is told about a change once', () => {
    const known = new KnownMemory('- Old.')
    assert.equal(known.update('- Old.', 'hi'), undefined)
    assert.match(known.update('- New.', 'hi') ?? '', /replaces every earlier version[^]*- New\.[^]*use this order/)
    known.turnEnded('end_turn')
    assert.equal(known.current, '- New.')
    assert.equal(known.update('- New.', 'hi'), undefined)
})

test('a change is sent again when it may not have arrived', () => {
    const known = new KnownMemory('- Old.')
    for (const reason of ['error', 'cancelled'] as const) {
        assert.ok(known.update('- New.', 'hi'))
        known.turnEnded(reason)
        assert.equal(known.current, '- Old.')
    }
    // 回复被截断，消息本身是收到了的
    assert.ok(known.update('- New.', 'hi'))
    known.turnEnded('max_tokens')
    assert.equal(known.current, '- New.')
})

test('removing every memory is a change too', () => {
    const known = new KnownMemory('- Old.')
    const note = known.update('', 'hi') ?? ''
    assert.match(note, /empty now/)
    assert.doesNotMatch(note, /<project_memory>/)
    known.turnEnded('end_turn')
    assert.equal(known.update('', 'hi'), undefined)
})

test('a resumed chat compares with what it knew, not with what it is started with now', () => {
    const known = new KnownMemory('- New.', '- Old.')
    assert.equal(known.current, '- Old.')
    assert.ok(known.update('- New.', 'hi'))
})

test('after compaction a chat only knows what it was started with', () => {
    const known = new KnownMemory('- Old.')
    known.update('- New.', 'hi')
    known.turnEnded('end_turn')
    known.compacted()
    assert.equal(known.current, '- Old.')
    assert.ok(known.update('- New.', 'hi'))

    // 就在带着更新的那一轮里压缩了：说不准更新还在不在，也要再发
    known.compacted()
    known.turnEnded('end_turn')
    assert.equal(known.current, '- Old.')

    // 恢复时已经换成新的说明，压缩后就是新的，不用再发
    const resumed = new KnownMemory('- New.', '- Old.')
    resumed.compacted()
    assert.equal(resumed.update('- New.', 'hi'), undefined)
})

test('commands are left alone, the change waits for the next message', () => {
    const known = new KnownMemory('')
    for (const command of ['/compact', ' /review the last commit', '/review-branch\ndev']) assert.equal(known.update('- New.', command), undefined, command)
    known.turnEnded('end_turn')
    assert.equal(known.current, '')
    for (const message of ['/Users/me/app/index.ts is broken', 'Run /compact', '/ is the root']) assert.ok(known.update('- New.', message), message)
})
