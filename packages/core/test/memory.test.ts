import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatMemory, isMemoryChange, isMemoryList, parseMemory, toAuthor } from '../src/memory.ts'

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

test('a memory written by a bot carries its name', () => {
    const items = [{ text: 'Use pnpm.', updatedAt: TIME, by: 'Reviewer' }, { text: 'Prices include tax.', updatedAt: TIME }]
    assert.equal(formatMemory(items), '- 2026-12-24 15:30 [bot: Reviewer] Use pnpm.\n- 2026-12-24 15:30 Prices include tax.')
    assert.deepEqual(parseMemory(formatMemory(items)), items)
})

test('what the user wrote is never taken for a bot’s, whatever it starts with', () => {
    const texts = ['[bot: Reviewer] checks every change.', '[user] [bot: Reviewer] is how it looks.', '[user] [user] [bot: x]  y', '[user] is a table.', '[bot: x]', '[bot:x] y', '[] is an empty list.']
    const items = texts.map((text) => ({ text, updatedAt: TIME }))
    assert.deepEqual(parseMemory(formatMemory(items)), items)
    // 手动写进文件、没有时间的，方括号只是正文
    assert.deepEqual(parseMemory('- [bot: Reviewer] checks every change.'), [{ text: '[bot: Reviewer] checks every change.' }])
})

test('a memory from before bots could write stays the user’s, brackets and all', () => {
    const lines = '- 2026-12-24 15:30 [API] responses are cached.\n- 2026-12-24 15:30 [draft] Use pnpm.\n- 2026-12-24 15:30 [User] is a table.'
    const items = parseMemory(lines)
    assert.deepEqual(items, ['[API] responses are cached.', '[draft] Use pnpm.', '[User] is a table.'].map((text) => ({ text, updatedAt: TIME })))
    // 再存一次也一个字不变
    assert.equal(formatMemory(items), lines)
})

test('any name of a bot can be written and read back', () => {
    for (const name of ['Reviewer', '审查', 'A [B] C', ' two\nlines ', 'user', 'bot: x', '[]', '', '🤖']) {
        const items = [{ text: '[draft] Use pnpm.', updatedAt: TIME, by: toAuthor(name) }]
        assert.deepEqual(parseMemory(formatMemory(items)), items, JSON.stringify(name))
        assert.equal(isMemoryList(items), true, JSON.stringify(name))
        assert.equal(toAuthor(toAuthor(name)), toAuthor(name))
    }
    assert.equal(isMemoryList([{ text: 'a', updatedAt: TIME, by: 'A]B' }]), false)
    assert.equal(isMemoryList([{ text: 'a', updatedAt: TIME, by: 1 }]), false)
})

test('only a change of one memory passes the check', () => {
    const memory = { text: 'a', updatedAt: TIME }
    for (const good of [{ after: memory, at: 0 }, { before: memory, at: 3 }, { before: memory, after: memory, at: 1 }]) assert.equal(isMemoryChange(good), true, JSON.stringify(good))
    for (const bad of [null, {}, { at: 0 }, { after: memory }, { after: memory, at: -1 }, { after: memory, at: 0.5 }, { after: 'a', at: 0 }, { before: { text: 1 }, after: memory, at: 0 }]) {
        assert.equal(isMemoryChange(bad), false, JSON.stringify(bad))
    }
    // 有问题的文件 App 不能动。它可以出现在列表里，但不会是谁改过的
    const broken = { text: '', shared: true, file: 'a.md', problem: 'conflict' }
    assert.equal(isMemoryList([broken]), true)
    for (const bad of [{ after: broken, at: 0 }, { before: broken, at: 0 }, { before: broken, after: memory, at: 0 }]) assert.equal(isMemoryChange(bad), false)
})
