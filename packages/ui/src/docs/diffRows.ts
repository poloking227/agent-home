import type { DiffLine } from '@agent-home/core'

/** 改动的前后各留几行没改的，看得出是在文档的哪里 */
const CONTEXT = 3
/** 没改的连着不到这么多行就不收，收了也省不了地方 */
const MIN_FOLD = 4
/** 先显示这么多行，收起来的一段算一行。整篇重写过的长文档可能有上万行，一次全画出来要等将近一秒 */
const MAX_ROWS = 500

/** 收起来的一段没改的行。start 是第一行在比较结果里的序号，用来指明是哪一段 */
type Fold = { kind: 'fold'; start: number; count: number }

/** diff 里要显示的一行 */
export type DiffRow = { kind: 'line'; line: DiffLine } | Fold

/** 是加的或者减的行，不是没改的 */
export function isChanged({ before, after }: DiffLine): boolean {
    return before === undefined || after === undefined
}

/**
 * 把比较的结果变成要显示的行：没改的只留改动附近的，其余收起来；太长时先显示前面一部分，hidden 是还有几行没显示。
 * @param opened 点开过的那几段的 start
 * @param all 点过 Show more lines，不再限制行数
 */
export function toDiffRows(lines: DiffLine[], opened: ReadonlySet<number>, all: boolean): { rows: DiffRow[]; hidden: number } {
    const folded = foldUnchanged(lines)
    const visible = all ? folded : folded.slice(0, MAX_ROWS)
    return {
        // 点开的一段仍然只算一行。按展开以后的行数算的话，点开前面的一段，后面本来看得到的改动会被收走
        rows: visible.flatMap((row) => (row.kind === 'fold' && opened.has(row.start) ? unfold(lines, row) : [row])),
        hidden: folded.length - visible.length,
    }
}

/** 附近没有改动的行，连在一起的收成一段 */
function foldUnchanged(lines: DiffLine[]): DiffRow[] {
    const rows: DiffRow[] = []
    for (const [index, line] of lines.entries()) {
        const near = lines.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some(isChanged)
        const last = rows.at(-1)
        if (near) rows.push({ kind: 'line', line })
        else if (last?.kind === 'fold') last.count += 1
        else rows.push({ kind: 'fold', start: index, count: 1 })
    }
    return rows.flatMap((row) => (row.kind === 'fold' && row.count < MIN_FOLD ? unfold(lines, row) : [row]))
}

/** 收起来的一段，展开以后的样子 */
function unfold(lines: DiffLine[], { start, count }: Fold): DiffRow[] {
    return lines.slice(start, start + count).map((line) => ({ kind: 'line', line }))
}
