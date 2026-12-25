import type { DeletedDoc, DocInfo, DocRef, ProjectDocs } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from 'react'
import { deleteDoc, listDeletedDocs, listDocs, onBotSaved } from '../bridge'
import { draftKey, findUnsaved, keepAsOwn, moveWithDraft, startNewDraft, unlistedDrafts, type DocDraft, type DocDrafts } from '../docs/docDraft'
import { describeConflict, hasSharedTwin, isAsItWas, isSameDoc, keyOf, refOf } from '../docs/docRef'
import { formatDate, formatDateTime, otherSide, sideOf, type Side } from '../memory/memoryEdit'
import { DeleteDialog } from './DeleteDialog'
import { EmptyState } from './EmptyState'
import { PlusIcon, TrashIcon } from './icons'
import { FOOT_BUTTON, LIST, MoveButton, ROW_BUTTON, SideGroup, UndoNote } from './SideGroup'

type DocListProps = {
    projectId: string
    projectName: string
    /** 主文件夹的名字，团队的文档在它里面 */
    repo: string
    /** 项目里没保存的文档 */
    drafts: DocDrafts
    /** 做完一件事才来的：不写了，或者彻底删除了。那里的按钮没了，所以把焦点放到这一组的 New doc 上 */
    returned?: Side
    onOpen: (doc: DocRef) => void
    /** 开始写新的一篇，或者接着写没保存的 */
    onEdit: (draft: DocDraft) => void
    /** 点了右下角的 Deleted docs。docs 是这里已经读到的，null 是没有读出来 */
    onOpenDeleted: (docs: DeletedDoc[] | null) => void
}

/** 项目的文档列表。最近改过的在前，写了一半、没有文件的排在最前面。和团队共享的分两组，见 memoryEdit.ts 的 Side */
export function DocList({ projectId, projectName, repo, drafts, returned, onOpen, onEdit, onOpenDeleted }: DocListProps) {
    /** null 表示还没读完，通常只有几毫秒，这时什么都不显示 */
    const [docs, setDocs] = useState<ProjectDocs | null>(null)
    /** 删掉的文档，null 表示读不出来。读不出来时不能当成没有，右下角的 Deleted docs 照样要显示，否则用户会以为找不回来了 */
    const [deletedDocs, setDeletedDocs] = useState<DeletedDoc[] | null>([])
    const hasDeleted = deletedDocs === null || deletedDocs.length > 0
    const [loadFailed, setLoadFailed] = useState(false)
    /** 每加一就重新读一次 */
    const [attempt, setAttempt] = useState(0)
    /** 正要删除的那一篇 */
    const [deleting, setDeleting] = useState<DocInfo>()
    /** 刚挪走的一篇，是挪过去以后的样子，可以撤销。做下一件事，或者它后来又变过，就没有了 */
    const [moved, setMoved] = useState<DocInfo>()
    /** 没挪成的原因，写在点的那一组下面 */
    const [moveProblem, setMoveProblem] = useState<{ side: Side; error: string }>()
    /** 正在挪的那一篇，连点时只算一次 */
    const movingRef = useRef<DocInfo>(undefined)
    /** 两组各有一个 New doc。空页面上的也算自己的，它和列表下面的不会同时出现 */
    const newRefs = { shared: useRef<HTMLButtonElement>(null), own: useRef<HTMLButtonElement>(null) }
    const undoRef = useRef<HTMLButtonElement>(null)
    /** 下次画面更新后，把焦点放到这个按钮上。stay 是不要为了它滚动 */
    const focusNextRef = useRef<{ button: RefObject<HTMLButtonElement | null>; stay?: boolean }>(returned && { button: newRefs[returned] })

    // 开发模式下 React 会故意执行两遍，ignore 让第一遍的结果作废。再读一次、换到别的页面时也靠它
    useEffect(() => {
        let ignore = false
        void load(() => !ignore)
        return () => {
            ignore = true
        }
    }, [attempt])

    // 开着的时候 bot 改了文档
    useEffect(() => onBotSaved('doc_saved', reload), [])

    function reload() {
        setAttempt((count) => count + 1)
    }

    /** 每次打开列表都重新读：文件可能在别处被改过 */
    async function load(isCurrent: () => boolean) {
        try {
            // 可能刚点了 Save 就过来了，先等它存好
            await drafts.saving
            // 两样都读到了再一起显示，免得先闪一下空白页，或者 Deleted docs 晚一点才冒出来
            const [loaded, loadedDeleted] = await Promise.all([listDocs(projectId), loadDeleted()])
            if (!isCurrent()) return
            if (!loaded.sharing) keepAsOwn(drafts)
            // 团队的这次看不到了，也就不能撤销
            if (!loaded.sharing || loaded.sharedFailed) clearMoved()
            // 挪完以后又变过的也不能撤销：新写的可能只和用户自己有关，不能跟着放回仓库里
            setMoved((prev) => (prev && isAsItWas(prev, loaded.items) ? prev : undefined))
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

    // 要放焦点的按钮可能还没出来（列表读出来以后才有 New doc），要等画面换好，所以放在这里
    useLayoutEffect(() => {
        const next = focusNextRef.current
        // 团队的读不出来时，那一组没有 New doc，用自己的
        const button = next?.button.current ?? newRefs.own.current
        if (!next || !button) return
        focusNextRef.current = undefined
        button.focus({ preventScroll: next.stay })
    })

    function clearMoved() {
        setMoved(undefined)
        setMoveProblem(undefined)
    }

    /** 正在挪的那一篇，挪完之前不能打开也不能删：这里写的还是原来那一边，接着写的会存错地方 */
    const isMoving = (doc: DocInfo) => movingRef.current !== undefined && isSameDoc(movingRef.current, doc)

    function open(doc: DocInfo) {
        if (isMoving(doc)) return
        const unsaved = findUnsaved(drafts, doc)
        if (unsaved) onEdit(unsaved)
        else onOpen(refOf(doc))
    }

    function askDelete(doc: DocInfo) {
        if (isMoving(doc)) return
        clearMoved()
        setDeleting(doc)
    }

    /** 删除一篇。列表里去掉它之前先重新读 Deleted docs：删的是最后一篇的话，免得先闪一下空白页 */
    async function remove(doc: DocInfo) {
        await deleteDoc(projectId, refOf(doc))
        setDeletedDocs(await loadDeleted())
    }

    function handleDeleted(doc: DocInfo) {
        drafts.delete(keyOf(doc))
        setDocs((prev) => prev && { ...prev, items: prev.items.filter((item) => !isSameDoc(item, doc)) })
        setDeleting(undefined)
        focusNextRef.current = { button: newRefs[sideOf(doc)] }
    }

    /** 把一篇换到另一边，返回换好以后的样子。没换成时，在 side 那一组的下面写原因 */
    async function changeSide(doc: DocInfo, side: Side): Promise<DocInfo | undefined> {
        if (movingRef.current) return undefined
        movingRef.current = doc
        setMoveProblem(undefined)
        const result = await moveWithDraft(projectId, drafts, doc)
        movingRef.current = undefined
        if (!result.ok) {
            setMoveProblem({ side, error: result.error })
            return undefined
        }
        setDocs((prev) => prev && { ...prev, items: prev.items.map((item) => (isSameDoc(item, doc) ? result.doc : item)) })
        // 可能正好在重新读，读到的是挪之前的，再读一次它才会作废
        reload()
        return result.doc
    }

    /** 挪到另一边。那一行跳到了另一组，所以在原来那一组的下面说明，焦点也放到那里 */
    async function move(doc: DocInfo, byKeyboard: boolean) {
        const result = await changeSide(doc, sideOf(doc))
        setMoved(result)
        // 用鼠标时不滚动：一篇篇接着挪的时候，列表不能每次都跳到下面去
        if (result) focusNextRef.current = { button: undoRef, stay: !byKeyboard }
    }

    async function undoMove() {
        if (!moved) return
        const side = otherSide(moved)
        if (!(await changeSide(moved, side))) return
        setMoved(undefined)
        // 按钮没了，焦点不能跟着没了
        focusNextRef.current = { button: newRefs[side], stay: true }
    }

    const items = docs?.items ?? []
    const unlisted = unlistedDrafts(drafts, items)
    const addNew = (side: Side) => onEdit(startNewDraft(drafts, side))

    /** 一组里的每一行 */
    function rowsOf(side: Side) {
        const canMove = docs?.sharing && !docs.sharedFailed
        return [
            ...unlisted
                .filter((draft) => sideOf(draft) === side)
                // 正在合并冲突的那一篇，下面也有一行，所以 key 不能一样
                .map((draft) => <DocRow key={`draft/${draftKey(draft)}`} title={draft.title.trim()} hint="Keep writing" note="Not saved yet" onOpen={() => onEdit(draft)} />),
            ...items
                .filter((doc) => sideOf(doc) === side)
                .map((doc) => {
                    if (doc.problem) return <ConflictRow key={keyOf(doc)} title={doc.title} />
                    return (
                        <DocRow
                            key={keyOf(doc)}
                            title={doc.title}
                            hint={`Last changed ${formatDateTime(doc.updatedAt)}`}
                            date={formatDate(doc.updatedAt)}
                            note={findUnsaved(drafts, doc) ? 'Unsaved changes' : hasSharedTwin(doc, items) ? 'Same title as a shared doc' : undefined}
                            onOpen={() => open(doc)}
                            move={canMove ? { side, onMove: (byKeyboard) => void move(doc, byKeyboard) } : undefined}
                            onDelete={() => askDelete(doc)}
                        />
                    )
                }),
        ]
    }

    /** 一组的下面。Deleted docs 两组共用，放在最下面 */
    function footOf(side: Side) {
        const movedAway = moved && otherSide(moved) === side ? moved : undefined
        return (
            <div>
                {moveProblem?.side === side && (
                    <p role="alert" className="mx-3.5 mb-1 wrap-anywhere text-control text-bad">
                        {moveProblem.error}
                    </p>
                )}
                <div className="flex items-center gap-3">
                    <button ref={newRefs[side]} type="button" onClick={() => addNew(side)} className={FOOT_BUTTON}>
                        <PlusIcon />
                        New doc
                    </button>
                    {movedAway && <UndoNote movedTo={sideOf(movedAway)} name={movedAway.title} undoRef={undoRef} onUndo={() => void undoMove()} />}
                    {side === 'own' && hasDeleted && (
                        <button type="button" onClick={() => onOpenDeleted(deletedDocs)} className={`${FOOT_BUTTON} ${movedAway ? '' : 'ml-auto'}`}>
                            Deleted docs
                        </button>
                    )}
                </div>
            </div>
        )
    }

    const ownRows = rowsOf('own')

    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
                <span className="font-medium">Docs</span>
                <span className="min-w-0 truncate text-ink-3">{projectName}</span>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {loadFailed ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="Docs could not be loaded" action="Try again" onAction={reload}>
                            They are still on this computer. Check that you can open the .agent-home folder in your home folder. Until then, new chats start without them.
                        </EmptyState>
                    </div>
                ) : docs && !docs.sharing && ownRows.length === 0 && !hasDeleted ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="No docs yet" action="New doc" onAction={() => addNew('own')} actionRef={newRefs.own}>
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
                            {docs.sharing ? (
                                <>
                                    <SideGroup
                                        side="shared"
                                        repo={repo}
                                        rows={rowsOf('shared')}
                                        empty="Nothing shared yet. Write a doc that everyone’s bots should follow, or move one here from Only you."
                                        failure={docs.sharedFailed && `Shared docs could not be loaded. Check that you can open ${repo}/.agents/agent-home. Until then, new chats start without them.`}
                                        onRetry={reload}
                                    >
                                        {footOf('shared')}
                                    </SideGroup>
                                    <SideGroup side="own" repo={repo} rows={ownRows} empty="Nothing here yet. Docs you keep here are only for your bots.">
                                        {footOf('own')}
                                    </SideGroup>
                                </>
                            ) : (
                                <>
                                    {ownRows.length > 0 && <div className={LIST}>{ownRows}</div>}
                                    <div className="-mt-3">{footOf('own')}</div>
                                </>
                            )}
                        </div>
                    )
                )}
            </div>
            {deleting && (
                <DeleteDialog
                    kind="doc"
                    title={`Delete “${deleting.title}”?`}
                    problem="The doc could not be deleted. It has to be kept in its history first. Check that you can open the .agent-home folder in your home folder, then try again."
                    onDelete={() => remove(deleting)}
                    onDeleted={() => handleDeleted(deleting)}
                    onClose={() => setDeleting(undefined)}
                >
                    Bots in this project can no longer read it.{deleting.shared && ' It is shared, so it is also gone for everyone else once this change is committed.'} You can restore it later from Deleted docs.
                    {findUnsaved(drafts, deleting) && ' Your unsaved changes to it will be lost.'}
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
    /** 用来代替日期的一句话，比如有没保存的内容 */
    note?: string
    /** 出现时就把焦点放在这一行上 */
    autoFocus?: boolean
    onOpen: () => void
    /** 挪到另一边的按钮，side 是现在在哪一边。没有共享的项目没有 */
    move?: Pick<ComponentProps<typeof MoveButton>, 'side' | 'onMove'>
    /** 没有就没有删除按钮：没保存过的没有文件可删，点开以后再放弃；删掉的也是点开以后再彻底删除 */
    onDelete?: () => void
}

/** 列表里的一篇，Deleted docs 也用它。点整行打开；平时右边是日期，鼠标移上来或者用键盘切过来时换成删除按钮，共享的项目还有挪到另一边的 */
export function DocRow({ title, hint, date, note, autoFocus, onOpen, move, onDelete }: DocRowProps) {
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
            {move && <MoveButton {...move} name={title} />}
            {onDelete && (
                <button type="button" title="Delete doc" aria-label={`Delete doc: ${title}`} onClick={onDelete} className={`${ROW_BUTTON} right-2.5`}>
                    <TrashIcon className="size-3.5" />
                </button>
            )}
        </div>
    )
}

/** 团队的一篇正在合并冲突，在这里点不开，也不能挪和删 */
function ConflictRow({ title }: { title: string }) {
    return <p className="px-3.5 py-2.5 wrap-anywhere text-bad">{describeConflict(title)}</p>
}
