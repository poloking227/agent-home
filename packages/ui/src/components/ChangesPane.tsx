import type { ChangedFile, DiffLine } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isChanged } from '../docs/diffRows'
import { ChangedFileLine, countFiles, LineCounts, sumLines } from './ChangedFileLine'
import type { ChangesItem } from './ChangesCards'
import { DiffView } from './DiffView'
import { EmptyState } from './EmptyState'
import { ChevronRightIcon, XIcon } from './icons'

type ChangesPaneProps = {
    /** 换成另一次改动时，调用方要换 key */
    item: ChangesItem
    /** 那一轮用户发的消息，写在顶上，看得出是哪一轮 */
    asked: string
    /** 点了哪个文件。每点一次都是新的对象，点同一个也会再翻过去 */
    target: { file: number }
    /** 读出第 file 个文件具体改了什么，读不出来时抛出错误 */
    onLoad: (file: number) => Promise<DiffLine[]>
    onClose: () => void
    /** 点了 Commit。没有要提交的，或者不是这个仓库最新的一次改动时没有，也就没有按钮 */
    onCommit?: () => void
    /** 刚才点了 Commit，但是现在不能提交的原因。窗口窄时聊天被盖住了，看不到卡片上的 */
    blocked?: string
}

/** 不超过这么多个文件时全部展开 */
const MAX_OPENED = 10

/** 聊天右边的一栏：一轮里一个仓库具体改了什么，文件一个接一个。窗口窄时盖住聊天，否则两边都看不清 */
export function ChangesPane({ item, asked, target, onLoad, onClose, onCommit, blocked }: ChangesPaneProps) {
    const { files, folder, repo } = item.change
    /** 展开了哪几个文件 */
    const [opened, setOpened] = useState<ReadonlySet<number>>(new Set())
    /** 已经读出来的 */
    const [diffs, setDiffs] = useState<ReadonlyMap<number, DiffLine[]>>(new Map())
    const [failed, setFailed] = useState(false)
    /** 读过或者正在读的，免得重复读 */
    const askedForRef = useRef(new Set<number>())
    /** 等展开的都读出来以后，要翻到哪个文件 */
    const jumpRef = useRef<number | null>(null)
    const boxRef = useRef<HTMLDivElement>(null)
    const closeRef = useRef<HTMLButtonElement>(null)

    useLayoutEffect(() => {
        setOpened(files.length <= MAX_OPENED ? new Set(files.keys()) : new Set([target.file]))
        jumpRef.current = target.file
        // 窗口窄时聊天被盖住了，点的那个按钮也看不到了，焦点要放到这边来
        closeRef.current?.focus()
        // 只在用户点了的时候重新展开，files 不会变
    }, [target])

    useEffect(() => {
        if (failed) return
        for (const file of opened) {
            if (files[file]?.look || askedForRef.current.has(file)) continue
            askedForRef.current.add(file)
            onLoad(file).then(
                (lines) => setDiffs((prev) => new Map(prev).set(file, lines)),
                (error: unknown) => {
                    console.error('[changes] reading a file failed:', error)
                    askedForRef.current.delete(file)
                    setFailed(true)
                },
            )
        }
    }, [opened, failed])

    // 上面的文件读出来以后会变高，所以要等都读完了再翻过去
    useLayoutEffect(() => {
        const box = boxRef.current
        if (jumpRef.current === null || !box || opened.size === 0 || [...opened].some((file) => !files[file]?.look && !diffs.has(file))) return
        const section = box.children[jumpRef.current]
        if (section) box.scrollTop += section.getBoundingClientRect().top - box.getBoundingClientRect().top
        jumpRef.current = null
    }, [opened, diffs])

    function toggle(file: number) {
        setOpened((prev) => {
            const next = new Set(prev)
            if (!next.delete(file)) next.add(file)
            return next
        })
    }

    return (
        <aside aria-label="Changes" className="flex w-[calc((100vw-264px)*0.56)] shrink-0 flex-col border-l border-line max-[1100px]:w-auto max-[1100px]:min-w-0 max-[1100px]:flex-1 max-[1100px]:border-l-0">
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line pr-3.5 pl-5 [-webkit-app-region:drag]">
                {repo !== undefined && (
                    <span title={folder} className="min-w-0 truncate font-medium [-webkit-app-region:no-drag]">
                        {repo}
                    </span>
                )}
                <span className={`shrink-0 ${repo === undefined ? 'font-medium' : 'text-control text-ink-2'}`}>{countFiles(files.length)}</span>
                <LineCounts lines={sumLines(files)} />
                <span title={asked} className="min-w-0 flex-1 truncate text-ink-3 [-webkit-app-region:no-drag]">
                    {asked}
                </span>
                {onCommit && (
                    <button
                        type="button"
                        onClick={onCommit}
                        className="min-h-8 shrink-0 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-hover"
                    >
                        Commit
                    </button>
                )}
                <button
                    ref={closeRef}
                    type="button"
                    title="Close"
                    aria-label="Close"
                    onClick={onClose}
                    className="flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-hover"
                >
                    <XIcon className="size-3.5" />
                </button>
            </header>
            {blocked !== undefined && (
                <p role="alert" className="border-b border-line px-5 py-2 text-control text-bad">
                    {blocked}
                </p>
            )}
            {failed ? (
                <EmptyState title="These changes could not be loaded" action="Try again" onAction={() => setFailed(false)}>
                    Check that you can open the .agent-home folder in your home folder.
                </EmptyState>
            ) : (
                <div ref={boxRef} className="min-h-0 flex-1 overflow-y-auto">
                    {files.map((file, index) => (
                        <FileSection key={file.path} file={file} lines={diffs.get(index)} open={opened.has(index)} onToggle={() => toggle(index)} />
                    ))}
                </div>
            )}
        </aside>
    )
}

/** 一个文件：文件名吸在顶上，点了收起来 */
function FileSection({ file, lines, open, onToggle }: { file: ChangedFile; lines: DiffLine[] | undefined; open: boolean; onToggle: () => void }) {
    const text = describeContent(file, lines)
    return (
        <section>
            <button
                type="button"
                aria-expanded={open}
                onClick={onToggle}
                className="group sticky top-0 z-1 flex w-full items-center gap-2 border-b border-line bg-card px-3.5 py-2 text-left text-control text-ink-3 focus-visible:-outline-offset-2"
            >
                <ChevronRightIcon className={`size-3.5 shrink-0 ${open ? 'rotate-90' : ''}`} />
                <ChangedFileLine file={file} />
            </button>
            {open && (text !== undefined || lines) && (
                <div className="border-b border-line">
                    {(file.from !== undefined || text) && (
                        <p className={`pt-3 pr-3.5 pl-9 text-control wrap-anywhere text-ink-3 ${text ? 'pb-3' : 'pb-1'}`}>
                            {file.from !== undefined && (
                                <>
                                    Renamed from <span className="font-mono text-code select-text">{file.from}</span>.{' '}
                                </>
                            )}
                            {text}
                        </p>
                    )}
                    {!text && lines && <DiffView lines={lines} code />}
                </div>
            )}
        </section>
    )
}

/** 没有改动可以逐行看的时候写什么。有的话是 undefined */
function describeContent({ look, from }: ChangedFile, lines: DiffLine[] | undefined): string | undefined {
    if (look === 'binary') return 'This is not a text file, so there is nothing to show here.'
    // 太大的，还有用 Git LFS 这类存的
    if (look === 'large') return 'This file is too large to show here, or Git stores it in another form.'
    if (!lines || lines.some(isChanged)) return undefined
    if (from !== undefined) return 'Only its name changed.'
    // 内容没变还算改了的，是能不能运行变了
    return lines.length === 0 ? 'This file is empty.' : 'Only its permissions changed.'
}
