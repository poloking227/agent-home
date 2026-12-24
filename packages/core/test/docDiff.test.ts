import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DiffLine } from '../src/doc.ts'
import { describeChange, diffTexts } from '../src/docDiff.ts'

/** 0 到 max - 1 的随机整数。每次运行都是同样的一串，失败了能重现 */
function createRandom(seed: number): (max: number) => number {
    return (max) => {
        seed = (seed + 0x6d2b79f5) | 0
        let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1)
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
        return ((mixed ^ (mixed >>> 14)) >>> 0) % max
    }
}

const range = (length: number): number[] => Array.from({ length }, (_, index) => index)
const textOf = ({ parts }: DiffLine): string => parts.map((part) => part.text).join('')
const isRemoved = ({ after }: DiffLine): boolean => after === undefined
const isAdded = ({ before }: DiffLine): boolean => before === undefined
const isKept = (line: DiffLine): boolean => !isRemoved(line) && !isAdded(line)
/** 一行里标成改了的那几段 */
const markedIn = ({ parts }: DiffLine): string[] => parts.filter((part) => part.changed).map((part) => part.text)
const isMarked = (line: DiffLine): boolean => markedIn(line).length > 0
/** 有几个字母和数字 */
const countLetters = (text: string): number => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0

/** 写成容易看的样子：减号是减的，加号是加的，空格是没改的，改了的词放在方括号里 */
function show(before: string, after: string): string[] {
    return diffTexts(before, after).map((line) => {
        const sign = isRemoved(line) ? '-' : isAdded(line) ? '+' : ' '
        return sign + line.parts.map(({ text, changed }) => (changed ? `[${text}]` : text)).join('')
    })
}

/** 两串东西最多有多少个能按顺序对上。教科书上的算法，一行一行地填一张表，慢，但是简单，一定对 */
function countCommon(a: string[], b: string[]): number {
    let row = [0, ...b.map(() => 0)]
    for (const x of a) {
        const above = row
        row = [0]
        for (const [j, y] of b.entries()) row.push(x === y ? (above[j] ?? 0) + 1 : Math.max(above[j + 1] ?? 0, row[j] ?? 0))
    }
    return row.at(-1) ?? 0
}

/** 不管怎么比出来的，都要符合这些：两边的行一行不少，顺序和行号都对，每处改动先减后加、都已经往后靠，每一行只切不改 */
function checkShape(before: string, after: string, lines: DiffLine[]): void {
    const split = (text: string): string[] => (text === '' ? [] : text.split('\n'))
    const old = lines.filter((line) => !isAdded(line))
    const fresh = lines.filter((line) => !isRemoved(line))
    assert.deepEqual(old.map(textOf), split(before))
    assert.deepEqual(fresh.map(textOf), split(after))
    assert.deepEqual(
        old.map((line) => line.before),
        range(old.length).map((index) => index + 1),
    )
    assert.deepEqual(
        fresh.map((line) => line.after),
        range(fresh.length).map((index) => index + 1),
    )
    /** 正在看的一处改动 */
    let change: DiffLine[] = []
    for (const line of lines) {
        assert.ok(line.parts.length > 0)
        // 相邻的两段一定不一样，否则应该合成一段
        for (const [at, part] of line.parts.entries()) assert.notEqual(part.changed, line.parts[at + 1]?.changed)
        if (!isKept(line)) {
            assert.ok(!isRemoved(line) || change.every(isRemoved), 'a removed line comes after an added one')
            change.push(line)
            continue
        }
        assert.equal(isMarked(line), false)
        // 只加或者只减的一段，第一行和它后面没改的那一行一样的话，还可以再往后挪一行
        const [first] = change
        if (first && (change.every(isRemoved) || change.every(isAdded))) assert.notEqual(textOf(first), textOf(line), 'a change could be moved further down')
        change = []
    }
}

test('a diff has every line of both texts and as few changes as possible', () => {
    const random = createRandom(1)
    // 只有几种不同的行，才会有很多种对法。空行和有好几个词的行也要有
    const kinds = ['', 'a', 'b', 'one two three', 'one two four']
    for (const _ of range(4000)) {
        const [before, after] = [0, 0].map(() => range(random(13)).map(() => kinds[random(kinds.length)] ?? '')) as [string[], string[]]
        const [a, b] = [before.join('\n'), after.join('\n')]
        const lines = diffTexts(a, b)
        checkShape(a, b, lines)
        const common = countCommon(a === '' ? [] : before, b === '' ? [] : after)
        assert.equal(lines.filter(isKept).length, common, JSON.stringify([a, b]))
        assert.deepEqual(describeChange(a, b).lines, { added: lines.filter(isAdded).length, removed: lines.filter(isRemoved).length })
    }
})

test('lines are cut the way they look while editing', () => {
    assert.deepEqual(diffTexts('', ''), [])
    assert.deepEqual(diffTexts('', 'a'), [{ after: 1, parts: [{ text: 'a', changed: false }] }])
    // 以换行结尾的，下面还有一个空行
    assert.deepEqual(diffTexts('', 'a\n'), [
        { after: 1, parts: [{ text: 'a', changed: false }] },
        { after: 2, parts: [{ text: '', changed: false }] },
    ])
    assert.deepEqual(show('a\n', ''), ['-a', '-'])
    assert.deepEqual(show('a', 'a\n'), [' a', '+'])
    assert.deepEqual(diffTexts('a\nb', 'a\nc'), [
        { before: 1, after: 1, parts: [{ text: 'a', changed: false }] },
        { before: 2, parts: [{ text: 'b', changed: false }] },
        { after: 2, parts: [{ text: 'c', changed: false }] },
    ])
})

test('a change is placed as far down as it can be', () => {
    // 前后都有别的改动，中间插入一段：加的是这一段和它后面的空行，不是前面的空行和这一段
    assert.deepEqual(show('one\n\ntwo\n\nthree', '1\n\nnew\n\ntwo\n\n3'), ['-one', '+1', ' ', '+new', '+', ' two', ' ', '-three', '+3'])
    // 减掉一段也一样
    assert.deepEqual(show('one\n\nold\n\ntwo\n\nthree', '1\n\ntwo\n\n3'), ['-one', '+1', ' ', '-old', '-', ' two', ' ', '-three', '+3'])
    // 结尾没有改动时，插入的也不会停在它前面
    assert.deepEqual(show('one\n\ntwo\n', '1\n\nnew\n\ntwo\n'), ['-one', '+1', ' ', '+new', '+', ' two', ' '])
    assert.deepEqual(show('one\na\nb', '1\na\nb\na\nb'), ['-one', '+1', ' a', ' b', '+a', '+b'])
    // 词也一样：补的一句和它自己的句号，不是前一句的句号和这一句
    assert.deepEqual(show('- The order has to be $10 or more.', '- The order has to be $12 or more. Shipping does not count.'), [
        '-- The order has to be $[10] or more.',
        '+- The order has to be $[12] or more.[ Shipping does not count.]',
    ])
    assert.deepEqual(show('满 10 元可用。运费不算。', '满 12 元可用。赠品不算。运费不算。'), ['-满 [10] 元可用。运费不算。', '+满 [12] 元可用。[赠品不算。]运费不算。'])
})

test('beyond 2000 changes the part in the middle is replaced as a whole', () => {
    /** 每隔一行改一行，开头两行和最后一行没改。加减的行一共是 2 × (count + 1) */
    const build = (count: number, word: string): string =>
        ['top', 'title', ...range(count).flatMap((index) => [`${word} ${index}`, `same ${index}`]), `${word} at the end`, 'bottom'].join('\n')
    const [before, after] = [build(999, 'old'), build(999, 'new')]
    const exact = diffTexts(before, after)
    checkShape(before, after, exact)
    assert.equal(exact.filter(isKept).length, 3 + 999)

    // 再多加一行，就是 2001 处
    const more = after.replace('new at', 'extra\nnew at')
    const rough = diffTexts(before, more)
    checkShape(before, more, rough)
    assert.deepEqual(rough.filter(isKept).map(textOf), ['top', 'title', 'bottom'])
    assert.deepEqual(describeChange(before, more).lines, { added: 2000, removed: 1999 })

    // 只加不减的不用找，多少行都是准的
    assert.deepEqual(describeChange('top\nbottom', ['top', ...range(5000), 'bottom'].join('\n')).lines, { added: 5000, removed: 0 })
})

test('the words that changed are marked, in any language', () => {
    assert.deepEqual(diffTexts('Orders below $12 cannot use a coupon.', 'Orders below $20 cannot use a coupon.'), [
        {
            before: 1,
            parts: [
                { text: 'Orders below $', changed: false },
                { text: '12', changed: true },
                { text: ' cannot use a coupon.', changed: false },
            ],
        },
        {
            after: 1,
            parts: [
                { text: 'Orders below $', changed: false },
                { text: '20', changed: true },
                { text: ' cannot use a coupon.', changed: false },
            ],
        },
    ])
    // 中文没有空格，一段就是一行
    assert.deepEqual(show('退款时优惠券不退回，除非整单取消。', '退款时优惠券不退回，除非已经过期。'), [
        '-退款时优惠券不退回，除非[整单取消]。',
        '+退款时优惠券不退回，除非[已经过期]。',
    ])
    assert.deepEqual(show('- [ ] Check the listings', '- [x] Check the listings'), ['-- [[ ]] Check the listings', '+- [[x]] Check the listings'])
    // 只在一边多出来的，另一边没有要标的
    assert.deepEqual(show('one two', 'one two three'), ['-one two', '+one two[ three]'])
    assert.deepEqual(show('one two three', 'one three'), ['-one [two ]three', '+one three'])
})

test('words that changed one after another are marked together', () => {
    // 中间的空格和逗号没变，也一起标上
    assert.deepEqual(show('We ship to France, Spain on weekdays only', 'We ship to Italy, Malta on weekdays only'), [
        '-We ship to [France, Spain] on weekdays only',
        '+We ship to [Italy, Malta] on weekdays only',
    ])
    // 隔着没变的词就分开标
    assert.deepEqual(show('We ship to France and Spain on weekdays', 'We ship to Italy and Malta on weekdays'), [
        '-We ship to [France] and [Spain] on weekdays',
        '+We ship to [Italy] and [Malta] on weekdays',
    ])
    // 开头和最后的标点只有一边挨着改了的词，不算
    assert.deepEqual(show('“France, but certainly not Spain”', '“Italy, but certainly not Malta”'), [
        '-“[France], but certainly not [Spain]”',
        '+“[Italy], but certainly not [Malta]”',
    ])
})

test('lines are only compared word by word when at least half of the letters are the same', () => {
    // 2 × 2 ÷ 8 刚好一半
    assert.deepEqual(show('aa bb', 'aa cc'), ['-aa [bb]', '+aa [cc]'])
    assert.deepEqual(show('aa bb', 'aa ccc'), ['-aa bb', '+aa ccc'])
    // 空格和标点再多也不算
    assert.deepEqual(show('( - , - , - ) one', '( - , - , - ) two'), ['-( - , - , - ) one', '+( - , - , - ) two'])
    assert.deepEqual(show('---', '***'), ['----', '+***'])
    // 词的顺序也要一样
    assert.deepEqual(show('alpha beta gamma', 'gamma beta alpha'), ['-alpha beta gamma', '+gamma beta alpha'])
})

test('changed lines are paired in order, to be as alike as possible overall', () => {
    const random = createRandom(2)
    let paired = 0
    for (const _ of range(1500)) {
        // 每一行最后有一个别处没有的词，所以只要配上了，两边就都有标出来的，看得出是哪几行
        let unique = 0
        const makeLines = (): string[] => range(1 + random(4)).map(() => [...range(1 + random(5)).map(() => ['red', 'green', 'blue', 'pink'][random(4)]), `z${unique++}`].join(' '))
        const [removed, added] = [makeLines(), makeLines()]

        /** 单独拿两行来比。不够像的没有 */
        const compare = (a: string, b: string) => {
            const [before, after] = diffTexts(a, b)
            assert.ok(before && after)
            const changed = countLetters([...markedIn(before), ...markedIn(after)].join(''))
            return isMarked(before) ? { before, after, similarity: 1 - changed / countLetters(a + b) } : undefined
        }
        /** 从第 i 行和第 j 行往后，每一种配法都试一遍 */
        const findBest = (i: number, j: number): number => {
            const [a, b] = [removed[i], added[j]]
            if (a === undefined || b === undefined) return 0
            return Math.max(findBest(i + 1, j), findBest(i, j + 1), (compare(a, b)?.similarity ?? -Infinity) + findBest(i + 1, j + 1))
        }

        const lines = diffTexts(removed.join('\n'), added.join('\n'))
        const [left, right] = [lines.slice(0, removed.length).filter(isMarked), lines.slice(removed.length).filter(isMarked)]
        assert.equal(left.length, right.length)
        let total = 0
        for (const [index, before] of left.entries()) {
            const after = right[index]
            assert.ok(after)
            const alone = compare(textOf(before), textOf(after))
            assert.ok(alone && alone.similarity >= 0.5)
            assert.deepEqual([before.parts, after.parts], [alone.before.parts, alone.after.parts])
            total += alone.similarity
        }
        assert.ok(Math.abs(total - findBest(0, 0)) < 1e-9, JSON.stringify([removed, added]))
        paired += left.length
    }
    assert.ok(paired > 500)
})

test('a part that is almost completely rewritten is not compared word by word', () => {
    const lines = (count: number, word: string): string =>
        range(count)
            .map((index) => `Line ${index} was ${word} by hand`)
            .join('\n')
    assert.ok(diffTexts(lines(20, 'written'), lines(20, 'typed')).every(isMarked))
    assert.ok(!diffTexts(lines(20, 'written'), lines(21, 'typed')).some(isMarked))
})

test('lines without a single letter do not get in the way of the others', () => {
    assert.deepEqual(show('---\nIt was written by hand\n---', '***\nIt was typed by hand\n***'), [
        '----',
        '-It was [written] by hand',
        '----',
        '+***',
        '+It was [typed] by hand',
        '+***',
    ])
})

test('very long lines are not compared word by word, but the lines after them still are', () => {
    const long = (word: string, count: number): string => `${word} ${'coupon '.repeat(count)}`
    /** 几处改动，每处改一行，中间隔着没改的。最后一处很短。返回每一处标了词没有 */
    const compare = (counts: number[]): boolean[] => {
        const write = (word: string): string => [...counts.map((count) => long(word, count)), `It was ${word} by hand`].join('\nsame\n')
        return diffTexts(write('written'), write('typed')).filter(isRemoved).map(isMarked)
    }
    assert.deepEqual(compare([5000]), [true, true])
    assert.deepEqual(compare([10_000]), [false, true])
    // 合起来算：第一处用掉了大部分，第二处就不够了
    assert.deepEqual(compare([5000, 5000]), [true, false, true])
})

test('a long paragraph is compared as far as time allows', () => {
    const words = (count: number, word = 'word'): string =>
        range(count)
            .map((index) => `${word}${index}`)
            .join(' ')
    /** 比较两行，返回加的那一行里标出来的几段 */
    const findMarked = (before: string, after: string): string[] => diffTexts(before, after).filter(isAdded).flatMap(markedIn)

    // 每隔四个词改一个，要对齐几百处
    const edited = range(1500)
        .map((index) => (index % 5 === 2 ? `new${index}` : `word${index}`))
        .join(' ')
    assert.equal(findMarked(words(1500), edited).length, 300)
    // 后面加了很长的一段，不用找也知道是哪一段。不直接比较文字，否则失败时会打印出几万个字
    const longer = findMarked(words(3000), `${words(3000)} ${words(2500, 'more')}`)
    assert.ok(longer.length === 1 && longer[0] === ` ${words(2500, 'more')}`)
    // 中间改得太多，算不完，就把前后相同的部分去掉，剩下的整段标上。后面的行也这样
    const reversed = words(2500, 'x').split(' ').reverse().join(' ')
    const rough = diffTexts(
        `${words(3000)} ${words(2500, 'x')} end\nsame\nIt was written by hand, not by machine`,
        `${words(3000)} ${reversed} end\nsame\nIt was typed by machine, not by machine`,
    )
    const marked = rough.filter(isAdded).map(markedIn)
    assert.ok(marked[0]?.length === 1 && marked[0][0] === reversed)
    assert.deepEqual(marked[1], ['typed by machine'])

    // 不相干的行很快就能排除，不会用掉太多时间，后面的小改动仍然每个词都标得准
    const rewrite = (word: string): string =>
        range(20)
            .map((index) => words(60, `${word}${index}x`))
            .join('\n')
    const write = (name: string, line: string): string => [...range(5).map((index) => rewrite(`${name}${index}`)), line].join('\nsame\n')
    const unrelated = diffTexts(write('old', 'It was written by hand in March, not by a machine'), write('new', 'It was typed by hand in April, not by a machine'))
    assert.deepEqual(unrelated.flatMap(markedIn), ['written', 'March', 'typed', 'April'])
})

test('texts that take the most work do not keep the app waiting', () => {
    const random = createRandom(3)
    const repeat = (count: number, write: (index: number) => string, separator = '\n'): string => range(count).map(write).join(separator)
    const shuffle = (words: string[]): string => {
        const ordered = words.map((word) => ({ word, order: random(1e9) })).sort((a, b) => a.order - b.order)
        return ordered.map(({ word }) => word).join(' ')
    }
    /** 1240 个不同的汉字，每个算一个词 */
    const vocabulary = range(1240).map((index) => String.fromCodePoint(0x4e00 + index))
    /** 每一种写两遍，side 是第几遍 */
    const cases: Record<string, (side: 'old' | 'new') => string> = {
        'every line rewritten': (side) => repeat(5000, () => `${side} ${random(1e9)}`),
        'lines of only two kinds': () => repeat(5000, () => ['a', 'b'][random(2)] ?? ''),
        // 每一对都很像，但是顺序全乱了，要花很多时间才能对齐
        'the same words in another order': () => repeat(20, () => shuffle(vocabulary)),
        'one line with the same words in another order': () => shuffle(range(6000).map((index) => `w${index}`)),
        // 除了夹在中间的几百个词，别处全都一样，每条斜线都能走很远
        'the same word again and again': (side) => repeat(22_000, (index) => (index % 24 === 0 ? `${side}${index}` : 'a'), ' '),
    }
    for (const [name, write] of Object.entries(cases)) {
        const [before, after] = [write('old'), write('new')]
        const start = performance.now()
        const lines = diffTexts(before, after)
        const time = performance.now() - start
        checkShape(before, after, lines)
        // 在开发的电脑上都不到 100 毫秒。这里放得很宽，只为了发现上限不管用了：没有上限的话要好几秒
        assert.ok(time < 1000, `${name} took ${Math.round(time)} ms`)
    }
})

test('a change is described by its first line', () => {
    const cases: [before: string, after: string, summary: string | undefined][] = [
        ['', 'One\nTwo', 'One'],
        ['One', 'One\nTwo\nThree', 'Two'],
        ['One\nTwo', 'Two', 'Removed “One”'],
        // 有加有减时写加的，哪怕减的在前面
        ['One\nTwo', 'Two\nThree', 'Three'],
        // 空行不算，只有空格的也是空行
        ['One', 'One\n\n \t\n\nTwo', 'Two'],
        ['One\nTwo', 'Two\n\n', 'Removed “One”'],
        ['One', 'One\n\n', undefined],
        ['One\n\n', 'One', undefined],
        ['One', 'One', undefined],
        ['', '', undefined],
    ]
    for (const [before, after, summary] of cases) assert.equal(describeChange(before, after).summary, summary, JSON.stringify([before, after]))
    // 没有的话是没有这一项，不是空的
    assert.deepEqual(describeChange('One', 'One'), { lines: { added: 0, removed: 0 } })
})

test('the markdown in front of the line is left out of the description', () => {
    const cases = {
        '# Refunds': 'Refunds',
        '### Refunds': 'Refunds',
        '- Refunds': 'Refunds',
        '* Refunds': 'Refunds',
        '+ Refunds': 'Refunds',
        '> Refunds': 'Refunds',
        '>Refunds': 'Refunds',
        '12. Refunds': 'Refunds',
        '- [ ] Refunds': 'Refunds',
        '- [x] Refunds': 'Refunds',
        '- [X] Refunds': 'Refunds',
        '  > 1. ## Refunds  ': 'Refunds',
        // 这些只是长得像
        '**Refunds** first': '**Refunds** first',
        '#refunds': '#refunds',
        '-5 degrees': '-5 degrees',
        '1.5 times': '1.5 times',
        '[x](https://example.com)': '[x](https://example.com)',
        '2026-12-24': '2026-12-24',
    }
    for (const [line, summary] of Object.entries(cases)) assert.equal(describeChange('', line).summary, summary, line)
    // 只有记号，没有字的，和空行一样
    assert.equal(describeChange('', '-\n#\n> \n- [ ]\nRefunds').summary, 'Refunds')
    assert.equal(describeChange('', '- ').summary, undefined)
    assert.equal(describeChange('- Refunds', '').summary, 'Removed “Refunds”')
})

test('a long description is cut, but never inside an emoji', () => {
    assert.equal(describeChange('', 'a'.repeat(200)).summary, 'a'.repeat(200))
    assert.equal(describeChange('', 'a'.repeat(201)).summary, 'a'.repeat(200))
    assert.equal(describeChange(`- ${'a'.repeat(300)}`, '').summary, `Removed “${'a'.repeat(200)}”`)
    // 一家三口是一个字，由 8 个字符拼成
    const family = '👨‍👩‍👧'
    assert.equal(family.length, 8)
    assert.equal(describeChange('', `${'a'.repeat(192)}${family}b`).summary, 'a'.repeat(192) + family)
    for (const length of [193, 196, 199]) assert.equal(describeChange('', `${'a'.repeat(length)}${family}`).summary, 'a'.repeat(length))
    // 一个字带了几百个符号，没有别的地方可切
    assert.equal(describeChange('', `e${'\u0301'.repeat(300)}`).summary?.length, 200)
})
