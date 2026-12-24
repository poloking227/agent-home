import type { DiffLine, DocVersion } from './doc.ts'

/**
 * 比较两段文字：先按行比，改过的行再按词比一次。纯函数，不碰文件。
 * 在主进程里运行，算的时候整个 App 都在等，所以每一层都有上限，超过了就比得粗一些，不能卡住。
 */

/** 加减的行超过这么多就不细算了。时间按平方增加，到这里大约 20 毫秒 */
const MAX_LINE_EDITS = 2000

/** 一处改动里，减的行数乘以加的行数超过这么多就不逐词比，差不多是整段重写了 */
const MAX_LINE_PAIRS = 400

/** 两行的相似度到了这么多，才算是同一行改的 */
const MIN_SIMILARITY = 0.5

/**
 * 逐词比较时，一次最多切多少个字、走多少步。平常的文档远远用不完，都用完大约 50 毫秒。
 * 字数用完以后，剩下的行整行算改了；步数用完以后，剩下的行只看前后相同的部分。
 */
const MAX_WORD_CHARS = 100_000
const MAX_WORD_STEPS = 2_000_000

/** summary 最多多长，按 length 算 */
const MAX_SUMMARY_LENGTH = 200

type Parts = DiffLine['parts']

/** 从 before 改成 after，一行一项，没改的行也在里面。每一处改动先列减的，再列加的 */
export function diffTexts(before: string, after: string): DiffLine[] {
    const marker = new WordMarker()
    let oldLine = 0
    let newLine = 0
    return compareLines(before, after).flatMap(({ removed, added, kept }): DiffLine[] => {
        const [removedParts, addedParts] = marker.mark(removed, added)
        return [
            ...removedParts.map((parts) => ({ before: ++oldLine, parts })),
            ...addedParts.map((parts) => ({ after: ++newLine, parts })),
            ...kept.map((text) => ({ before: ++oldLine, after: ++newLine, parts: whole(text) })),
        ]
    })
}

/** 一次修改加减了几行、改动的第一行是什么。和版本一起存下来，列出历史时不用再读每一版的内容 */
export function describeChange(before: string, after: string): Pick<DocVersion, 'lines' | 'summary'> {
    const changes = compareLines(before, after)
    const added = changes.flatMap((change) => change.added)
    const removed = changes.flatMap((change) => change.removed)
    const lines = { added: added.length, removed: removed.length }
    const firstAdded = findText(added)
    const firstRemoved = findText(removed)
    if (firstAdded !== undefined) return { lines, summary: firstAdded }
    return firstRemoved === undefined ? { lines } : { lines, summary: `Removed “${firstRemoved}”` }
}

/** 一处改动，和它后面、下一处改动之前没改的行。开头的几行没改的话，第一处的 removed 和 added 是空的 */
type Change = { removed: string[]; added: string[]; kept: string[] }

function compareLines(before: string, after: string): Change[] {
    const a = toLines(before)
    const b = toLines(after)
    const ids = new Map<string, number>()
    const { matches } = align(toIds(a, ids), toIds(b, ids), MAX_LINE_EDITS, Infinity)
    const changes: Change[] = []
    let i = 0
    let j = 0
    while (i < a.length || j < b.length) {
        let keptFrom = i
        while (matches[keptFrom] === -1) keptFrom++
        // 旧的已经到头的话，新的剩下的都是加的
        const addedTo = matches[keptFrom] ?? b.length
        let keptTo = keptFrom
        while (keptTo < a.length && matches[keptTo] === addedTo + keptTo - keptFrom) keptTo++
        changes.push({ removed: a.slice(i, keptFrom), added: b.slice(j, addedTo), kept: a.slice(keptFrom, keptTo) })
        i = keptTo
        j = addedTo + keptTo - keptFrom
    }
    return changes
}

/** 和界面的输入框里看到的一样：空的是 0 行；以换行结尾的话，最后还有一个空行 */
function toLines(text: string): string[] {
    return text === '' ? [] : text.split('\n')
}

/** 给每一项编号，相同的项编号相同。后面要反复比较，比编号快得多：开头一样的两行，直接比文字要从头看到不同的地方 */
function toIds(items: string[], ids: Map<string, number>): Int32Array {
    return Int32Array.from(items, (item) => {
        const id = ids.get(item) ?? ids.size
        ids.set(item, id)
        return id
    })
}

type Alignment = {
    /** a 的每一项对应 b 的第几项，没有对应的是 -1 */
    matches: Int32Array
    /** 走了多少步，和花的时间成正比 */
    steps: number
}

/**
 * 用最少的加减把 a 变成 b，也就是 Myers 的最短编辑算法。超过上限就不找了，前后相同的部分对上，中间整段算替换。
 * 想成在一张格子图上从左上角走到右下角：往右一格是减掉 a 的一项，往下一格是加上 b 的一项，两项相同时可以沿斜线走，不算加减。
 * 每一轮多加减一处，记下每条斜线上最远能走到哪里，最先走到右下角的就是最少的。
 *
 * 加减一样多的放法常常有好几种，这样找到的是最靠后的：能沿斜线走的时候一定先走，走不动了才加减。
 * 所以在两段中间插入一段时，加的是这一段和它后面的空行；在句子后面补一句时，加的是这一句和它自己的句号。
 */
function align(a: Int32Array, b: Int32Array, maxEdits: number, maxSteps: number): Alignment {
    const matches = new Int32Array(a.length).fill(-1)
    let start = 0
    let endA = a.length
    let endB = b.length
    for (; start < endA && start < endB && a[start] === b[start]; start++) matches[start] = start
    for (; endA > start && endB > start && a[endA - 1] === b[endB - 1]; endA--, endB--) matches[endA - 1] = endB - 1
    // 中间只有减的，或者只有加的，没有别的走法
    if (start === endA || start === endB) return { matches, steps: 0 }

    /** reached[edits][i]：加减了 edits 处以后，第 i 条斜线上最远走到 a 的哪里。在这条斜线上，b 的位置是 a 的位置加上 edits - 2i */
    const reached: Int32Array[] = []
    let steps = 0
    for (let edits = 0; edits <= maxEdits; edits++) {
        const row = new Int32Array(edits + 1)
        reached.push(row)
        for (let i = 0; i <= edits; i++) {
            const shift = edits - 2 * i
            const from = stepOnto(reached[edits - 1], i)
            let x = from
            while (x < a.length && x + shift < b.length && a[x] === b[x + shift]) x++
            row[i] = x
            steps += x - from + 1
            if (steps > maxSteps) return { matches, steps }
            if (x < a.length || x + shift < b.length) continue
            // 到了。倒着找回来时的路，沿斜线走过的都是没变的。前面对上的不能留着：先对上结尾的话，改动就不是最靠后的了
            matches.fill(-1)
            for (let round = edits, line = i; round >= 0; round--) {
                const previous = reached[round - 1]
                const begin = stepOnto(previous, line)
                for (let at = begin; at < (reached[round]?.[line] ?? 0); at++) matches[at] = at + round - 2 * line
                // 不是从同一条往下走来的，就是从左边那条往右走来的
                if (begin !== previous?.[line]) line--
            }
            return { matches, steps }
        }
    }
    return { matches, steps }
}

/** 从上一轮到过的地方再走一格，到第 i 条斜线上，最远是哪里：从左边那条往右一格，或者从同一条往下一格 */
function stepOnto(previous: Int32Array | undefined, i: number): number {
    return Math.max((previous?.[i - 1] ?? -1) + 1, previous?.[i] ?? -1)
}

/** 字母和数字，包括汉字 */
const LETTER = /[\p{L}\p{N}]/gu

/** 一行切成的词 */
type Line = {
    words: string[]
    /** 每个词的编号 */
    ids: Int32Array
    /** 排好序的编号 */
    sorted: Int32Array
    /** 一共有几个字母和数字 */
    letters: number
}

/** 差不多的两行。matches 见 Alignment */
type Pair = { similarity: number; matches: Int32Array }

/** 标出减的行和加的行里改了哪些词：中文一段就是一行，只按行比的话，改一个字，整段都算改了。上限是整次比较合起来算的，所以每次比较用一个新的 */
class WordMarker {
    /** 中英文都能切。App 里第一次创建要十几毫秒，所以用到时才创建，不能拖慢启动 */
    private readonly segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
    private readonly ids = new Map<string, number>()
    /** 每个词有几个字母和数字，按编号放 */
    private readonly letters: number[] = []
    private charsLeft = MAX_WORD_CHARS
    private stepsLeft = MAX_WORD_STEPS

    /** 把一处改动里的每一行切成几段，返回的和传入的一一对应 */
    mark(removed: string[], added: string[]): [Parts[], Parts[]] {
        const removedParts = removed.map(whole)
        const addedParts = added.map(whole)
        const pairs = removed.length * added.length
        const chars = [...removed, ...added].reduce((sum, text) => sum + text.length, 0)
        if (pairs === 0 || pairs > MAX_LINE_PAIRS || chars > this.charsLeft) return [removedParts, addedParts]

        this.charsLeft -= chars
        const a = removed.map((text) => this.cut(text))
        const b = added.map((text) => this.cut(text))
        for (const { i, j, matches } of choosePairs(a.map((before) => b.map((after) => this.compare(before, after))))) {
            const kept = new Set(matches)
            removedParts[i] = toParts(a[i]?.words ?? [], (index) => matches[index] !== -1)
            addedParts[j] = toParts(b[j]?.words ?? [], (index) => kept.has(index))
        }
        return [removedParts, addedParts]
    }

    private cut(text: string): Line {
        const words = Array.from(this.segmenter.segment(text), ({ segment }) => segment)
        const ids = toIds(words, this.ids)
        ids.forEach((id, index) => (this.letters[id] ??= words[index]?.match(LETTER)?.length ?? 0))
        return { words, ids, sorted: ids.slice().sort(), letters: this.countLetters(ids) }
    }

    /** 相似度是 2 × 相同的字数 ÷ 两行的总字数，只数字母和数字：不相干的两行，空格和标点也常常一样。不够像的返回 undefined */
    private compare(a: Line, b: Line): Pair | undefined {
        const total = a.letters + b.letters
        if (total === 0) return undefined
        const similarityOf = (shared: Iterable<number>): number => (2 * this.countLetters(shared)) / total

        // 先不管顺序，看最多能有多像。不相干的行在这里就排除了，不用花时间对齐
        this.stepsLeft -= a.ids.length + b.ids.length
        if (similarityOf(findShared(a.sorted, b.sorted)) < MIN_SIMILARITY) return undefined

        const { matches, steps } = align(a.ids, b.ids, Infinity, this.stepsLeft)
        this.stepsLeft -= steps
        const similarity = similarityOf(a.ids.filter((_, index) => matches[index] !== -1))
        return similarity < MIN_SIMILARITY ? undefined : { similarity, matches }
    }

    private countLetters(ids: Iterable<number>): number {
        let count = 0
        for (const id of ids) count += this.letters[id] ?? 0
        return count
    }
}

/** 两边都有的编号，两边各有几个的话，取少的。传入的要排好序 */
function findShared(a: Int32Array, b: Int32Array): number[] {
    const shared: number[] = []
    let i = 0
    let j = 0
    while (i < a.length && j < b.length) {
        const x = a[i] ?? 0
        const y = b[j] ?? 0
        if (x === y) shared.push(x)
        if (x <= y) i++
        if (y <= x) j++
    }
    return shared
}

/** 减的行和加的行按顺序配对，不交叉，让总的相似度最大。pairs[i][j] 是减的第 i 行和加的第 j 行，不够像的没有 */
function choosePairs(pairs: (Pair | undefined)[][]): { i: number; j: number; matches: Int32Array }[] {
    const height = pairs.length
    const width = pairs[0]?.length ?? 0
    /** 只看减的第 i 行、加的第 j 行，和它们后面的，总的相似度最大是多少 */
    const best = new Float64Array((height + 1) * (width + 1))
    const bestFrom = (i: number, j: number): number => best[i * (width + 1) + j] ?? 0
    const ifPaired = (i: number, j: number): number => (pairs[i]?.[j]?.similarity ?? -Infinity) + bestFrom(i + 1, j + 1)
    for (let i = height - 1; i >= 0; i--) {
        for (let j = width - 1; j >= 0; j--) best[i * (width + 1) + j] = Math.max(bestFrom(i + 1, j), bestFrom(i, j + 1), ifPaired(i, j))
    }
    const chosen: { i: number; j: number; matches: Int32Array }[] = []
    let i = 0
    let j = 0
    while (i < height && j < width) {
        const pair = pairs[i]?.[j]
        if (pair && bestFrom(i, j) === ifPaired(i, j)) chosen.push({ i: i++, j: j++, matches: pair.matches })
        else if (bestFrom(i, j) === bestFrom(i + 1, j)) i++
        else j++
    }
    return chosen
}

/** 不切开的一行 */
function whole(text: string): Parts {
    return [{ text, changed: false }]
}

/** 按改没改把一行切成几段 */
function toParts(words: string[], isKept: (index: number) => boolean): Parts {
    const runs = join(words.map((text, index) => ({ text, changed: !isKept(index) })))
    // 两个改了的词中间只隔着空格或标点时，中间那段也算改了，免得标得断断续续
    return join(runs.map(({ text, changed }, index) => ({ text, changed: changed || (index > 0 && index < runs.length - 1 && text.search(LETTER) === -1) })))
}

/** 相邻的、changed 相同的合成一段 */
function join(parts: Parts): Parts {
    const joined: Parts = []
    for (const { text, changed } of parts) {
        const last = joined.at(-1)
        if (last?.changed === changed) last.text += text
        else joined.push({ text, changed })
    }
    return joined
}

/** 开头的 Markdown 记号，比如 "## "、"- [ ] "、"> 1. "。除了 >，后面没有空格的不是记号，比如 "**bold**" 和 "1.5" */
const MARKERS = /^(?:\s|>|(?:#+|[-*+]|\d+\.|\[[ x]\])(?=\s|$))+/i

/** 第一行有字的，去掉开头的 Markdown 记号。只有记号的当成空行 */
function findText(lines: string[]): string | undefined {
    for (const line of lines) {
        const text = line.replace(MARKERS, '').trim()
        if (text !== '') return shorten(text)
    }
    return undefined
}

/** 太长的截断。一个 emoji 可能由好几个字符拼成，切开就变成别的了，所以找到跨过上限的那个字，切在它前面 */
function shorten(text: string): string {
    if (text.length <= MAX_SUMMARY_LENGTH) return text
    const crossing = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text).containing(MAX_SUMMARY_LENGTH)
    // 第一个字自己就超过上限的，只能切开
    return text.slice(0, crossing?.index || MAX_SUMMARY_LENGTH)
}
