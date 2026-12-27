import { useLayoutEffect, useRef, useState } from 'react'
import type { ChatItem } from '../chat/chatState'
import { DocIcon, MemoryIcon } from './icons'

type MemoryItem = Extract<ChatItem, { kind: 'saved-memory' }>
type DocItem = Extract<ChatItem, { kind: 'saved-doc' }>

type SavedRowsProps = {
    /** 连着存的几样，至少一样 */
    items: (MemoryItem | DocItem)[]
    /** 撤销，结果会写进 item 里 */
    onUndo: (item: MemoryItem) => Promise<void>
    /** 挪到另一边，结果会写进 item 里。只有项目和团队共享时才用得到 */
    onMove: (item: MemoryItem) => Promise<void>
    /** 去看这一篇。打不开时返回原因，可以直接显示 */
    onOpenDoc: (item: DocItem) => Promise<string | undefined>
}

const ROW = 'flex items-start gap-2.5 py-2 pr-2 pl-3.5'
/** 右边的按钮。比文字高，用负的外边距抵掉，行高才不会变 */
const BUTTON = '-my-0.5 shrink-0 rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover'

/** bot 改了项目的记忆或者文档。和步骤不一样，一轮结束以后也不收起来：没有先问用户，不能让用户漏看 */
export function SavedRows({ items, onUndo, onMove, onOpenDoc }: SavedRowsProps) {
    return (
        <div className="overflow-hidden rounded-xl border border-line text-control text-ink-2 *:border-line *:not-first:border-t">
            {items.map((item) => (item.kind === 'saved-memory' ? <MemoryRow key={item.id} item={item} onUndo={onUndo} onMove={onMove} /> : <DocRow key={item.id} item={item} onOpen={onOpenDoc} />))}
        </div>
    )
}

const PROBLEM: Record<NonNullable<MemoryItem['problem']>, string> = {
    changed: 'This memory has changed since then, so it was not undone.',
    failed: 'This could not be undone. Try again.',
    moveChanged: 'This memory has changed since then, so it was not moved.',
    moveFailed: 'This could not be moved. Try again.',
    notSharing: 'This project no longer shares memory, so it was not moved.',
}

/** 写出全文，不截断：它会进入每个 bot 的每次对话。项目和团队共享时，还写明放在了哪一边，能挪到另一边 */
function MemoryRow({ item, onUndo, onMove }: { item: MemoryItem; onUndo: SavedRowsProps['onUndo']; onMove: SavedRowsProps['onMove'] }) {
    const { change, sharing, undone, problem } = item
    const { before, after } = change
    const text = (after ?? before)?.text
    const shared = (after ?? before)?.shared
    const place = !sharing ? 'memory' : shared ? 'shared memory' : 'your memory'
    const did = !before ? `Added to ${place}` : after ? `Changed in ${place}` : `Deleted from ${place}`
    /** 正在撤销或者挪，这时再点哪个都不算 */
    const busyRef = useRef(false)
    const undoneRef = useRef<HTMLSpanElement>(null)
    /** 是在这里点的 Undo，撤销以后要接着放焦点 */
    const keepFocusRef = useRef(false)

    async function undo() {
        if (busyRef.current) return
        busyRef.current = true
        keepFocusRef.current = true
        await onUndo(item)
        busyRef.current = false
    }

    async function move() {
        if (busyRef.current) return
        busyRef.current = true
        await onMove(item)
        busyRef.current = false
    }

    // 撤销以后按钮没了，焦点放到换上来的字上，否则用键盘的人要从头再切过来
    useLayoutEffect(() => {
        if (!undone || !keepFocusRef.current) return
        keepFocusRef.current = false
        undoneRef.current?.focus()
    }, [undone])

    return (
        <div>
            <div title={before && after ? `Before: ${before.text}` : undefined} className={ROW}>
                <MemoryIcon className="mt-0.5 size-4 shrink-0 text-ink-3" />
                {/* 共享时前面的字更长，还多一个按钮，所以和记忆排在一起：窗口小时，记忆能换到这些字的下面 */}
                {!sharing && <span className="shrink-0">{did}</span>}
                <span className={`min-w-0 wrap-anywhere select-text ${undone ? 'text-ink-3' : 'text-ink'}`}>
                    {/* 中间有一个空格，读屏软件和复制出来的字才不会连在一起 */}
                    {sharing && <span className="mr-1.5 text-ink-2">{did}</span>}
                    {sharing && ' '}
                    {text}
                </span>
                {undone ? (
                    <span ref={undoneRef} tabIndex={-1} className="-my-0.5 ml-auto shrink-0 rounded-md px-2 py-1 text-xs text-ink-3">
                        Undone
                    </span>
                ) : (
                    <span className="ml-auto flex shrink-0">
                        {sharing && after && (
                            <button type="button" aria-label={`${shared ? 'Make private' : 'Share'}: ${text}`} onClick={() => void move()} className={BUTTON}>
                                {shared ? 'Make private' : 'Share'}
                            </button>
                        )}
                        <button type="button" onClick={() => void undo()} className={BUTTON}>
                            Undo
                        </button>
                    </span>
                )}
            </div>
            {problem && <Problem text={PROBLEM[problem]} />}
        </div>
    )
}

/** 只占一行：要看改了什么，点过去看历史。项目和团队共享时，还写明放在了哪一边，要挪的话去 Docs 页面 */
function DocRow({ item, onOpen }: { item: DocItem; onOpen: SavedRowsProps['onOpenDoc'] }) {
    const { title, created, note, lines, sharing, shared } = item.doc
    const [problem, setProblem] = useState<string>()

    async function open() {
        setProblem(undefined)
        setProblem(await onOpen(item))
    }

    return (
        <div>
            <div className={ROW}>
                <DocIcon className="mt-0.5 size-4 shrink-0 text-ink-3" />
                <span className="shrink-0">
                    {created ? 'Created' : 'Edited'}
                    {sharing && (shared ? ' in shared docs' : ' in your docs')}
                </span>
                {/* 放不下时先缩短说明，说明缩没了才缩短标题，否则窗口小时右边的按钮会被切掉 */}
                <span title={title} className="max-w-1/2 min-w-0 truncate text-ink select-text">
                    {title}
                </span>
                <span title={note} className="min-w-0 shrink-9999 truncate text-ink-3">
                    {note}
                </span>
                {/* 没有数字时也要有这一格，后面的按钮才会靠右 */}
                <span className="ml-auto flex shrink-0 gap-1.5 py-0.5 text-xs tabular-nums">
                    {!!lines?.added && <span className="text-ok">+{lines.added}</span>}
                    {!!lines?.removed && <span className="text-bad">−{lines.removed}</span>}
                </span>
                <button type="button" onClick={() => void open()} className={BUTTON}>
                    {created ? 'Open' : 'View changes'}
                </button>
            </div>
            {problem && <Problem text={problem} />}
        </div>
    )
}

function Problem({ text }: { text: string }) {
    return (
        <p role="alert" className="pr-3.5 pb-2 pl-10 text-bad">
            {text}
        </p>
    )
}
