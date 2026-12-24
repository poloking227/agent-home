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
    // 最后一个是有空位的数组，every 会跳过空位
    for (const bad of [null, {}, [null], ['a'], [{ text: 1 }], [{ text: 'a', updatedAt: '1' }], [, { text: 'a' }]]) {
        assert.equal(isMemoryList(bad), false, JSON.stringify(bad))
    }
})

test('a time passes the check exactly when it can be read back from the file', () => {
    for (const time of ['1960-01-01 12:00', '9999-12-31 23:59']) {
        const items = parseMemory(`- ${time} Founded.`)
        assert.equal(items[0]?.text, 'Founded.')
        assert.equal(isMemoryList(items), true, time)
    }
    // 后两个是一万年以后和公元前
    for (const updatedAt of [NaN, Infinity, Date.UTC(10_000, 1), -1e14]) assert.equal(isMemoryList([{ text: 'a', updatedAt }]), false, String(updatedAt))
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
    assert.equal(known.update('- Old.'), undefined)
    assert.match(known.update('- New.') ?? '', /replaces every earlier version[^]*- New\.[^]*use this order/)
    known.turnEnded('end_turn')
    assert.equal(known.current, '- New.')
    assert.equal(known.update('- New.'), undefined)
})

test('a change is sent again when it may not have arrived', () => {
    const known = new KnownMemory('- Old.')
    for (const reason of ['error', 'cancelled'] as const) {
        assert.ok(known.update('- New.'))
        known.turnEnded(reason)
        assert.equal(known.current, null)
    }
    // 回复被截断，消息本身是收到了的
    assert.ok(known.update('- New.'))
    known.turnEnded('max_tokens')
    assert.equal(known.current, '- New.')
})

test('a change that may have arrived is taken back when the memory is changed back', () => {
    const known = new KnownMemory('- Old.')
    known.update('- New.')
    // 从发出去起就说不准了：App 要是这时被强制结束，存下来的就是它
    assert.equal(known.current, null)
    known.turnEnded('cancelled')
    assert.match(known.update('- Old.') ?? '', /- Old\./)
    known.turnEnded('end_turn')
    assert.equal(known.update('- Old.'), undefined)
    // 恢复的会话也一样
    assert.ok(new KnownMemory('- Old.', null).update('- Old.'))
})

test('removing every memory is a change too', () => {
    const known = new KnownMemory('- Old.')
    const note = known.update('') ?? ''
    assert.match(note, /empty now/)
    assert.doesNotMatch(note, /<project_memory>/)
    known.turnEnded('end_turn')
    assert.equal(known.update(''), undefined)
})

test('a resumed chat compares with what it knew, not with what it is started with now', () => {
    const known = new KnownMemory('- New.', '- Old.')
    assert.equal(known.current, '- Old.')
    assert.ok(known.update('- New.'))
})

test('compaction may lose a change or keep it, so the chat is told again', () => {
    const known = new KnownMemory('- Old.')
    known.compacted()
    assert.equal(known.update('- Old.'), undefined)

    known.update('- New.')
    known.turnEnded('end_turn')
    known.compacted()
    assert.equal(known.current, null)
    // 改回原来的也要说：刚才那次更新可能还在，写着取代启动时的那份
    assert.ok(known.update('- Old.'))

    // 就在带着更新的那一轮里压缩了
    known.compacted()
    known.turnEnded('end_turn')
    assert.equal(known.current, null)
})

test('compaction loses nothing when the chat was started with the latest memory', () => {
    // 恢复时启动说明已经是新的，又跟着消息说过一次，丢没丢都一样
    const known = new KnownMemory('- New.', '- Old.')
    known.update('- New.')
    known.turnEnded('end_turn')
    known.compacted()
    assert.equal(known.update('- New.'), undefined)
})
