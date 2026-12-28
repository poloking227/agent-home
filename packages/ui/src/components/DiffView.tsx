import type { DiffLine } from '@agent-home/core'
import { useState } from 'react'
import { toDiffRows } from '../docs/diffRows'
import { UpDownIcon } from './icons'

type DiffViewProps = {
    /** 比较的结果。换成另外两版的结果时，调用方要换 key，否则点开过的那几段对不上 */
    lines: DiffLine[]
    /** 是代码，用等宽字体。没有就是文档 */
    code?: boolean
}

/** 两个版本之间改了什么，一行一行列出来。上面的边线由调用方画 */
export function DiffView({ lines, code = false }: DiffViewProps) {
    /** 点开过的几段没改的行，记的是它们的 start */
    const [opened, setOpened] = useState<ReadonlySet<number>>(new Set())
    /** 点过 Show more lines */
    const [all, setAll] = useState(false)
    const { rows, hidden } = toDiffRows(lines, opened, all)

    return (
        <div className="py-1.5">
            {rows.map((row) =>
                row.kind === 'fold' ? (
                    <FoldButton key={`fold:${row.start}`} onClick={() => setOpened(new Set([...opened, row.start]))}>
                        {`${row.count} unchanged lines`}
                    </FoldButton>
                ) : (
                    <Line key={`${row.line.before}:${row.line.after}`} line={row.line} code={code} />
                ),
            )}
            {hidden > 0 && <FoldButton onClick={() => setAll(true)}>{hidden === 1 ? 'Show 1 more line' : `Show ${hidden} more lines`}</FoldButton>}
        </div>
    )
}

/** 左边两列是旧的和新的行号，然后是加减号，最后是文字 */
function Line({ line: { before, after, parts }, code }: { line: DiffLine; code: boolean }) {
    const added = before === undefined
    const removed = after === undefined
    const Word = added ? 'ins' : 'del'
    // 在加减的底色上，行号要深一点，否则深色模式下看不清
    const height = code ? 'leading-5' : 'leading-5.5'
    const number = `text-right text-xs ${height} tabular-nums ${added || removed ? 'text-ink-2' : 'text-ink-3'}`
    return (
        <div className={`grid grid-cols-[38px_32px_28px_minmax(0,1fr)] pr-3.5 ${height} ${added ? 'bg-added' : removed ? 'bg-removed' : ''}`}>
            <span className={number}>{before}</span>
            <span className={number}>{after}</span>
            <span className={`text-center tabular-nums ${added ? 'text-ok' : 'text-bad'}`}>{added ? '+' : removed ? '−' : ''}</span>
            {/* 界面上的字默认选不中，只有正文能选，所以复制时不带行号和加减号。空行要放一个换行，否则复制出来就没有这一行了 */}
            <span className={`wrap-anywhere whitespace-pre-wrap select-text ${code ? 'font-mono text-code [tab-size:4]' : ''}`}>
                {parts.every(({ text }) => text === '') && '\n'}
                {parts.map(({ text, changed }, index) =>
                    changed ? (
                        <Word key={index} className={`rounded-sm no-underline ${added ? 'bg-added-word' : 'bg-removed-word'}`}>
                            {text}
                        </Word>
                    ) : (
                        text
                    ),
                )}
            </span>
        </div>
    )
}

/** 收起来的一段，点了展开 */
function FoldButton({ onClick, children }: { onClick: () => void; children: string }) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="my-1 flex w-full items-center gap-2 bg-card py-1.5 pr-3.5 pl-19 text-left text-xs text-ink-3 transition-colors duration-150 hover:text-ink focus-visible:-outline-offset-2"
        >
            <UpDownIcon className="size-3.5 shrink-0" />
            {children}
        </button>
    )
}
