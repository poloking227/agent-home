import type { DeletedDoc, DocInfo } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { deleteDoc, listDeletedDocs, listDocs, onBotSaved } from '../bridge'
import { draftKey, findUnsaved, startDraft, unlistedDrafts, type DocDraft, type DocDrafts } from '../docs/docDraft'
import { formatDate, formatDateTime } from '../memory/memoryEdit'
import { DeleteDialog } from './DeleteDialog'
import { EmptyState } from './EmptyState'
import { PlusIcon, TrashIcon } from './icons'

type DocListProps = {
    projectId: string
    projectName: string
    /** 项目里没保存的文档 */
    drafts: DocDrafts
    /** 做完一件事才来的：不写了，或者彻底删除了。那里的按钮没了，所以把焦点放到 New doc 上 */
    returned?: boolean
    onOpen: (title: string) => void
    /** 开始写新的一篇，或者接着写没保存的 */
    onEdit: (draft: DocDraft) => void
    /** 点了右下角的 Deleted docs。docs 是这里已经读到的，null 是没有读出来 */
    onOpenDeleted: (docs: DeletedDoc[] | null) => void
}

/** 列表下面的按钮 */
const FOOT_BUTTON = 'flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-control text-ink-2 hover:bg-hover'

/** 项目的文档列表。最近改过的在前，写了一半、没有文件的排在最前面 */
export function DocList({ projectId, projectName, drafts, returned, onOpen, onEdit, onOpenDeleted }: DocListProps) {
    /** null 表示还没读完，通常只有几毫秒，这时什么都不显示 */
    const [docs, setDocs] = useState<DocInfo[] | null>(null)
    /** 删掉的文档，null 表示读不出来。读不出来时不能当成没有，右下角的 Deleted docs 照样要显示，否则用户会以为找不回来了 */
    const [deletedDocs, setDeletedDocs] = useState<DeletedDoc[] | null>([])
    const hasDeleted = deletedDocs === null || deletedDocs.length > 0
    const [loadFailed, setLoadFailed] = useState(false)
    /** 每加一就重新读一次 */
    const [attempt, setAttempt] = useState(0)
    /** 正要删除的那一篇的标题 */
    const [deleting, setDeleting] = useState<string>()
    /** New doc 按钮。列表下面和空页面上各有一个，不会同时出现 */
    const newRef = useRef<HTMLButtonElement>(null)
    /** 下次画面更新后，把焦点放到 New doc 上 */
    const focusNewRef = useRef(returned)

    // 开发模式下 React 会故意执行两遍，ignore 让第一遍的结果作废。再读一次、换到别的页面时也靠它
    useEffect(() => {
        let ignore = false
        void load(() => !ignore)
        return () => {
            ignore = true
        }
    }, [attempt])

    // 开着的时候 bot 改了文档
    useEffect(() => onBotSaved('doc_saved', () => setAttempt((count) => count + 1)), [])

    /** 每次打开列表都重新读：文件可能在别处被改过 */
    async function load(isCurrent: () => boolean) {
        try {
            // 可能刚点了 Save 就过来了，先等它存好
            await drafts.saving
            // 两样都读到了再一起显示，免得先闪一下空白页，或者 Deleted docs 晚一点才冒出来
            const [loaded, loadedDeleted] = await Promise.all([listDocs(projectId), loadDeleted()])
            if (!isCurrent()) return
            setDocs(loaded)
            setDeletedDocs(loadedDeleted)
            setLoadFailed(false)
        } catch (error) {
            console.error('[docs] loading failed:', error)
            if (isCurrent()) setLoadFailed(true)
        }
    }

    /** 读不出来时返回 null，不影响文档的列表 */
    async function loadDeleted(): Promise<DeletedDoc[] | null> {
        try {
            return await listDeletedDocs(projectId)
        } catch (error) {
            console.error('[docs] loading the deleted docs failed:', error)
            return null
        }
    }

    // 列表读出来以后才有 New doc，所以放在这里等它出现
    useLayoutEffect(() => {
        if (!focusNewRef.current || !newRef.current) return
        focusNewRef.current = false
        newRef.current.focus()
    })

    /** 删除一篇。列表里去掉它之前先重新读 Deleted docs：删的是最后一篇的话，免得先闪一下空白页 */
    async function remove(title: string) {
        await deleteDoc(projectId, title)
        setDeletedDocs(await loadDeleted())
    }

    function handleDeleted(title: string) {
        drafts.delete(title)
        setDocs((prev) => prev && prev.filter((doc) => doc.title !== title))
        setDeleting(undefined)
        focusNewRef.current = true
    }

    const addNew = () => onEdit(startDraft(drafts))
    const unlisted = unlistedDrafts(drafts, docs ?? [])

    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
                <span className="font-medium">Docs</span>
                <span className="min-w-0 truncate text-ink-3">{projectName}</span>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {loadFailed ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="Docs could not be loaded" action="Try again" onAction={() => setAttempt((count) => count + 1)}>
                            They are still on this computer. Check that you can open the .agent-home folder in your home folder. Until then, new chats start without them.
                        </EmptyState>
                    </div>
                ) : docs?.length === 0 && unlisted.length === 0 && !hasDeleted ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="No docs yet" action="New doc" onAction={addNew} actionRef={newRef}>
                            Keep longer things here, like rules and designs. Bots see the titles and open a doc when they need it. You can also ask a bot to write one.
                        </EmptyState>
                    </div>
                ) : (
                    docs && (
                        <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                            <p className="text-ink-2">
                                Longer documents for every bot in this project. Bots see the titles and open a doc when they need it, so say in the title what it covers. They also update a doc when their work
                                makes it out of date. Existing chats get changes with your next message.
                            </p>
                            {(docs.length > 0 || unlisted.length > 0) && (
                                <div className="overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t">
                                    {unlisted.map((draft) => (
                                        <DocRow key={draftKey(draft)} title={draft.title.trim()} hint="Keep writing" note="Not saved yet" onOpen={() => onEdit(draft)} />
                                    ))}
                                    {docs.map(({ title, updatedAt }) => {
                                        const unsaved = findUnsaved(drafts, title)
                                        return (
                                            <DocRow
                                                key={title}
                                                title={title}
                                                hint={`Last changed ${formatDateTime(updatedAt)}`}
                                                date={formatDate(updatedAt)}
                                                note={unsaved && 'Unsaved changes'}
                                                onOpen={() => (unsaved ? onEdit(unsaved) : onOpen(title))}
                                                onDelete={() => setDeleting(title)}
                                            />
                                        )
                                    })}
                                </div>
                            )}
                            <div className="-mt-3 flex items-center gap-3">
                                <button ref={newRef} type="button" onClick={addNew} className={FOOT_BUTTON}>
                                    <PlusIcon />
                                    New doc
                                </button>
                                {hasDeleted && (
                                    <button type="button" onClick={() => onOpenDeleted(deletedDocs)} className={`ml-auto ${FOOT_BUTTON}`}>
                                        Deleted docs
                                    </button>
                                )}
                            </div>
                        </div>
                    )
                )}
            </div>
            {deleting !== undefined && (
                <DeleteDialog
                    kind="doc"
                    title={`Delete “${deleting}”?`}
                    problem="The doc could not be deleted. It has to be kept in its history first. Check that you can open the .agent-home folder in your home folder, then try again."
                    onDelete={() => remove(deleting)}
                    onDeleted={() => handleDeleted(deleting)}
                    onClose={() => setDeleting(undefined)}
                >
                    Bots in this project can no longer read it. You can restore it later from Deleted docs.{findUnsaved(drafts, deleting) && ' Your unsaved changes to it will be lost.'}
                </DeleteDialog>
            )}
        </main>
    )
}

type DocRowProps = {
    title: string
    /** 鼠标停在上面时的说明，可以没有 */
    hint?: string
    /** 右边的日期，删掉的文档写什么时候删的。没保存过的没有 */
    date?: string
    /** 有没保存的内容时，用来代替日期的一句话 */
    note?: string
    /** 出现时就把焦点放在这一行上 */
    autoFocus?: boolean
    onOpen: () => void
    /** 没有就没有删除按钮：没保存过的没有文件可删，点开以后再放弃；删掉的也是点开以后再彻底删除 */
    onDelete?: () => void
}

/** 列表里的一篇，Deleted docs 也用它。点整行打开；平时右边是日期，鼠标移上来或者用键盘切过来时换成删除按钮 */
export function DocRow({ title, hint, date, note, autoFocus, onOpen, onDelete }: DocRowProps) {
    return (
        <div className="group relative">
            <button
                type="button"
                title={hint}
                autoFocus={autoFocus}
                onClick={onOpen}
                className="flex w-full items-baseline gap-4 px-3.5 py-2.5 text-left transition-colors duration-150 group-hover:bg-hover focus-visible:rounded-xl focus-visible:-outline-offset-2"
            >
                <span title={title || undefined} className={`min-w-0 flex-1 truncate ${title ? '' : 'text-ink-3'}`}>
                    {title || 'Untitled'}
                </span>
                {/* 只是看不见，仍占着位置，否则标题会变长 */}
                <span className={`min-w-19 shrink-0 text-right text-xs ${note ? 'text-ink-2' : 'text-ink-3'} ${onDelete ? 'group-focus-within:invisible group-hover:invisible' : ''}`}>{note ?? date}</span>
            </button>
            {onDelete && (
                <button
                    type="button"
                    title="Delete doc"
                    aria-label={`Delete doc: ${title}`}
                    onClick={onDelete}
                    className="pointer-events-none absolute top-2 right-2.5 flex size-6 items-center justify-center rounded-md text-ink-3 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-hover"
                >
                    <TrashIcon className="size-3.5" />
                </button>
            )}
        </div>
    )
}
