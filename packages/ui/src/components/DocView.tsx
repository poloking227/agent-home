import type { Doc } from '@agent-home/core'
import { useEffect, useState } from 'react'
import { listDocs, onBotSaved, readDoc } from '../bridge'
import { formatDate, formatDateTime } from '../memory/memoryEdit'
import { DocHeader } from './DocHeader'
import { EmptyState } from './EmptyState'
import { Markdown } from './Markdown'

type DocViewProps = {
    projectId: string
    title: string
    /** 做完一件事才来的：存好了、不改了，或者恢复了以前的版本。那里的按钮没了，所以把焦点放到 Edit 上 */
    returned?: boolean
    onBack: () => void
    onHistory: () => void
    onEdit: (doc: Doc) => void
    /** 做完一件事回来，发现这一篇已经在别处被删掉了 */
    onGone: () => void
}

const BUTTON = 'min-h-8 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 hover:bg-hover'

/** 看一篇文档。每次打开都重新读，文件可能在别处被改过 */
export function DocView({ projectId, title, returned, onBack, onHistory, onEdit, onGone }: DocViewProps) {
    /** null 表示还没读完，通常只有几毫秒，这时只有标题，也不能改 */
    const [doc, setDoc] = useState<{ text: string; updatedAt?: number } | null>(null)
    const [loadFailed, setLoadFailed] = useState(false)
    /** 每加一就重新读一次 */
    const [attempt, setAttempt] = useState(0)

    // 开发模式下 React 会故意执行两遍，ignore 让第一遍的结果作废。再读一次、换到别的页面时也靠它
    useEffect(() => {
        let ignore = false
        void load(() => !ignore)
        return () => {
            ignore = true
        }
    }, [attempt])

    // 开着的时候 bot 改了它
    useEffect(() => onBotSaved('doc_saved', () => setAttempt((count) => count + 1)), [])

    async function load(isCurrent: () => boolean) {
        try {
            // 日期也重新读：列表可能是很久以前读的
            const info = (await listDocs(projectId)).find((item) => item.title === title)
            if (!isCurrent()) return
            if (!info && returned) return onGone()
            const text = await readDoc(projectId, title)
            if (!isCurrent()) return
            setDoc({ text, updatedAt: info?.updatedAt })
            setLoadFailed(false)
        } catch (error) {
            console.error('[docs] opening failed:', error)
            if (isCurrent()) setLoadFailed(true)
        }
    }

    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <DocHeader title={title} onBack={onBack}>
                {doc?.updatedAt !== undefined && (
                    <span title={`Last changed ${formatDateTime(doc.updatedAt)}`} className="text-xs text-ink-3">
                        {formatDate(doc.updatedAt)}
                    </span>
                )}
                {/* 读不出来时也有：可以恢复到以前能读的那一版 */}
                {(doc || loadFailed) && (
                    <button type="button" onClick={onHistory} className={BUTTON}>
                        History
                    </button>
                )}
                {doc && (
                    <button type="button" autoFocus={returned} onClick={() => onEdit({ title, text: doc.text })} className={BUTTON}>
                        Edit
                    </button>
                )}
            </DocHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {loadFailed ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="This doc could not be loaded" action="Try again" onAction={() => setAttempt((count) => count + 1)}>
                            {/* &#8209; 是不换行的连字符，免得 UTF-8 从中间断开 */}
                            Its file may be missing or damaged, or not saved as UTF&#8209;8 text. Bots may not be able to read it either. The history may still have an earlier version.
                        </EmptyState>
                    </div>
                ) : (
                    doc && <div className="mx-auto max-w-180 pt-7 pb-6">{doc.text.trim() ? <Markdown text={doc.text} streaming={false} /> : <p className="text-ink-3">This doc is empty.</p>}</div>
                )}
            </div>
        </main>
    )
}
