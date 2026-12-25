import type { Memory, ProjectMemory } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref, type RefObject } from 'react'
import { folderName, onBotSaved, readMemory, saveMemory } from '../bridge'
import {
    afterLoad,
    afterSave,
    applyEdit,
    canSave,
    editOf,
    findSame,
    findSaved,
    follow,
    formatDate,
    formatDateTime,
    hasChanges,
    memoryLength,
    MEMORY_LIMIT,
    moveAt,
    newEdit,
    putBack,
    rankOf,
    sideOf,
    without,
    writerOf,
    type MemoryEdit,
    type Side,
} from '../memory/memoryEdit'
import { EmptyState } from './EmptyState'
import { PeopleIcon, PersonIcon, PlusIcon, TrashIcon } from './icons'

type MemoryPageProps = {
    projectId: string
    projectName: string
    /** 主文件夹，团队的记忆在它里面 */
    mainFolder: string
    /** 上次离开时没保存的那条，和它变化时的通知。只在打开时读一次 */
    initialEdit?: MemoryEdit
    onEditChange: (edit: MemoryEdit | undefined) => void
}

/** 没做成的原因，显示在出问题的地方：正在写的那条里面，或者那一组的下面 */
type Problem = { place: 'edit' | Side; what: 'saved' | 'deleted' | 'moved'; reason: 'failed' | 'changed' }

/** 刚删掉或者刚挪走的一条。rank 是它原来在那一组里的第几条，movedTo 是挪过去以后的样子，删掉的没有 */
type Undoable = { item: Memory; rank: number; movedTo?: Memory }

/** 项目的记忆：一条条的列表，点一条就在原处改。每次改动马上存进文件。和团队共享的分两组，见 memoryEdit.ts 的 Side */
export function MemoryPage({ projectId, projectName, mainFolder, initialEdit, onEditChange }: MemoryPageProps) {
    /** null 表示还没读完，通常只有几毫秒，这时什么都不显示 */
    const [memory, setMemory] = useState<ProjectMemory | null>(null)
    const items = memory?.items
    const [loadFailed, setLoadFailed] = useState(false)
    /** 正在写的一条，一次只有一条 */
    const [edit, setEdit] = useState(initialEdit)
    /** 和 edit 一样，但随时都是最新的。读写文件要等，等完以后要用它：这期间用户可能又打了字 */
    const editRef = useRef(edit)
    /** 刚删掉或者刚挪走的一条，可以撤销。做下一件事就没有了 */
    const [undoable, setUndoable] = useState<Undoable>()
    const [problem, setProblem] = useState<Problem>()
    /** 每加一，光标就回到输入框里 */
    const [focusCount, setFocusCount] = useState(0)
    /** 正在保存，连点时只算一次 */
    const savingRef = useRef(false)
    /** 两组各有一个 Add memory 按钮。空页面上的也算自己的，它和列表下面的不会同时出现 */
    const addRefs = { shared: useRef<HTMLButtonElement>(null), own: useRef<HTMLButtonElement>(null) }
    const undoRef = useRef<HTMLButtonElement>(null)
    /** 下次画面更新后，把焦点放到这个按钮上。stay 是不要为了它滚动 */
    const focusNextRef = useRef<{ button: RefObject<HTMLButtonElement | null>; stay?: boolean }>(undefined)

    // 开发模式下 React 会故意执行两遍，ignore 让第一遍的结果作废
    useEffect(() => {
        let ignore = false
        void load(() => !ignore)
        return () => {
            ignore = true
        }
    }, [])

    /** 从文件里读出来。每次打开页面都重新读：文件可能在别处被改过 */
    async function load(isCurrent: () => boolean = () => true) {
        try {
            const loaded = await readMemory(projectId)
            if (!isCurrent()) return
            show(loaded)
            setProblem(undefined)
            setUndoable(undefined)
            setFocusCount((count) => count + 1)
        } catch (error) {
            console.error('[memory] loading failed:', error)
            if (isCurrent()) setLoadFailed(true)
        }
    }

    // 开着的时候 bot 记了新的。只换列表，不动正在写的字，也不抢光标
    useEffect(() => onBotSaved('memory_saved', () => void refresh()), [])

    async function refresh() {
        try {
            const loaded = await readMemory(projectId)
            show(loaded)
            // 团队的这次看不到了，和它有关的也就不能撤销
            if (!loaded.sharing || loaded.sharedFailed) setUndoable((prev) => (prev?.movedTo || prev?.item.shared ? undefined : prev))
        } catch (error) {
            // 留着原来的列表，保存时会发现变过了
            console.error('[memory] refreshing failed:', error)
        }
    }

    function show(loaded: ProjectMemory) {
        setMemory(loaded)
        setLoadFailed(false)
        if (editRef.current) changeEdit(afterLoad(editRef.current, loaded))
    }

    function changeEdit(next: MemoryEdit | undefined) {
        editRef.current = next
        setEdit(next)
        onEditChange(next)
    }

    /** 开始写一条。上一条改了还没保存的话不换，光标回到那里 */
    function startEdit(next: MemoryEdit) {
        focusNextRef.current = undefined
        if (!edit || !hasChanges(edit)) {
            changeEdit(next)
            setProblem(undefined)
            setUndoable(undefined)
        }
        setFocusCount((count) => count + 1)
    }

    // 要放焦点的按钮可能还没出来（写的时候没有 Add memory），要等画面换好，所以放在这里
    useLayoutEffect(() => {
        const next = focusNextRef.current
        if (!next?.button.current) return
        focusNextRef.current = undefined
        next.button.current.focus({ preventScroll: next.stay })
    })

    /** 不想写了。正在保存时不关：存好以后会自己关，没存成的话文字还在 */
    function cancelEdit() {
        if (edit && !savingRef.current) closeEdit(edit)
    }

    /** 不写了。新加的话，焦点放到那一组的 Add memory 上，再按一次回车就能接着加下一条 */
    function closeEdit(closed: MemoryEdit) {
        changeEdit(undefined)
        setProblem(undefined)
        focusNextRef.current = closed.original === undefined ? { button: addRefs[sideOf(closed)] } : undefined
    }

    /** 存进文件，返回保存后的列表。没存成时显示原因，返回 undefined，画面上的列表不变 */
    async function save(next: Memory[], place: Problem['place'], what: Problem['what']): Promise<Memory[] | undefined> {
        if (!items || savingRef.current) return undefined
        savingRef.current = true
        setProblem(undefined)
        try {
            const result = await saveMemory(projectId, next, items)
            if (result.ok) {
                setMemory((prev) => prev && { ...prev, items: result.items })
                setUndoable(undefined)
                return result.items
            }
            console.error('[memory] saving failed:', result.error)
            setProblem({ place, what, reason: result.changed ? 'changed' : 'failed' })
        } catch (error) {
            console.error('[memory] saving failed:', error)
            setProblem({ place, what, reason: 'failed' })
        } finally {
            savingRef.current = false
        }
        return undefined
    }

    /** 正在写团队的一条，但是团队的没读出来：不能存，文字先留着 */
    const editBlocked = edit?.shared === true && memory?.sharedFailed === true

    async function saveEdit() {
        if (!items || !edit || !canSave(edit) || editBlocked) return
        const next = applyEdit(items, edit, Date.now())
        const saved = next === items ? items : await save(next, 'edit', 'saved')
        if (!saved || !editRef.current) return
        const rest = afterSave(editRef.current, next, edit.original === undefined ? next.length - 1 : edit.at, saved)
        if (rest) changeEdit(rest)
        else closeEdit(edit)
    }

    async function remove(at: number) {
        const item = items?.[at]
        if (!items || !item) return
        const next = without(items, at)
        const saved = await save(next, sideOf(item), 'deleted')
        if (!saved) return setUndoable(undefined)
        setUndoable({ item, rank: rankOf(items, at) })
        if (editRef.current) changeEdit(follow(editRef.current, items, next, saved))
    }

    /** 挪到另一边。那一行跳到了另一组，所以在原来那一组的下面说明，焦点也放到那里 */
    async function move(at: number, byKeyboard: boolean) {
        const item = items?.[at]
        if (!items || !item) return
        const next = moveAt(items, at)
        const saved = await save(next, sideOf(item), 'moved')
        if (!saved) return setUndoable(undefined)
        const movedTo = saved[findSaved(next, at, saved)]
        if (movedTo) {
            setUndoable({ item, rank: rankOf(items, at), movedTo })
            // 用鼠标时不滚动：一条条接着挪的时候，列表不能每次都跳到下面去
            focusNextRef.current = { button: undoRef, stay: !byKeyboard }
        }
        if (editRef.current) changeEdit(follow(editRef.current, items, next, saved, { from: at, to: at }))
    }

    async function undo() {
        if (!items || !undoable) return
        const { item, rank, movedTo } = undoable
        const from = movedTo ? findSame(items, movedTo) : -1
        // 挪过去以后 bot 又改了它，放回来会盖掉
        if (movedTo && from < 0) return setProblem({ place: sideOf(item), what: 'moved', reason: 'changed' })
        const next = putBack(movedTo ? without(items, from) : items, item, rank)
        const saved = await save(next, sideOf(item), movedTo ? 'moved' : 'saved')
        if (!saved) return
        // 按钮没了，焦点不能跟着没了
        if (movedTo) focusNextRef.current = { button: addRefs[sideOf(item)], stay: true }
        if (editRef.current) changeEdit(follow(editRef.current, items, next, saved, movedTo && { from, to: next.indexOf(item) }))
    }

    const adding = edit !== undefined && edit.original === undefined
    const length = memoryLength(items ?? [])
    // 正在写的那一行 key 是固定的，不管在第几条：bot 删掉了上面的一条，它的序号会变，跟着换 key 的话输入框会重建，光标就跳走了
    const editing = edit && (
        <div key="edit">
            <MemoryEditor
                text={edit.text}
                canSave={canSave(edit) && !editBlocked}
                focusCount={focusCount}
                problem={problem?.place === 'edit' ? problem : undefined}
                onChange={(text) => editRef.current && changeEdit({ ...editRef.current, text })}
                onSave={() => void saveEdit()}
                onCancel={cancelEdit}
                onReload={() => void load()}
            />
        </div>
    )

    /** 一组里的每一行，包括正在写的那条。序号是整个数组里的 */
    function rowsOf(side: Side) {
        const isHere = edit !== undefined && sideOf(edit) === side
        const canMove = memory?.sharing && !memory.sharedFailed
        const rows = (items ?? []).flatMap((item, index) => {
            if (sideOf(item) !== side) return []
            if (isHere && !adding && edit.at === index) return editing ?? []
            // 用序号当 key：文字可能重复，而且每一行都没有自己的状态
            if (item.problem) return <BrokenRow key={index} file={item.file} problem={item.problem} />
            return (
                <MemoryRow
                    key={index}
                    item={item}
                    onEdit={() => startEdit(editOf(item, index))}
                    onMove={canMove ? (byKeyboard) => void move(index, byKeyboard) : undefined}
                    onDelete={() => void remove(index)}
                />
            )
        })
        if (isHere && editing && (adding || editBlocked)) rows.push(editing)
        return rows
    }

    function footOf(side: Side) {
        return (
            <MemoryFoot
                adding={adding && sideOf(edit) === side}
                addRef={addRefs[side]}
                onAdd={() => startEdit(newEdit(items ?? [], side))}
                problem={problem?.place === side ? problem : undefined}
                onReload={() => void load()}
                undoable={undoable && sideOf(undoable.item) === side ? undoable : undefined}
                undoRef={undoRef}
                onUndo={() => void undo()}
            />
        )
    }

    const ownRows = rowsOf('own')
    const sharedRows = rowsOf('shared')
    const repo = folderName(mainFolder)

    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
                <span className="font-medium">Memory</span>
                <span className="min-w-0 truncate text-ink-3">{projectName}</span>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {loadFailed ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="Memory could not be loaded" action="Try again" onAction={() => void load()}>
                            It is still on this computer. Check that you can open the .agent-home folder in your home folder. Until then, new chats start without it.
                        </EmptyState>
                    </div>
                ) : items?.length === 0 && !memory?.sharing && !edit && !undoable && !problem ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="No memory yet" action="Add memory" onAction={() => startEdit(newEdit(items, 'own'))} actionRef={addRefs.own}>
                            Add short facts and rules, like “Amounts are stored in cents.” Every bot in this project gets them in every chat. You can also tell a bot to remember something.
                        </EmptyState>
                    </div>
                ) : (
                    memory && (
                        <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                            <p className="text-ink-2">
                                Short facts and rules for every bot in this project. Bots add the ones you tell them in a chat. If two disagree, the newer one counts. A bot’s own instructions still come first.
                                Existing chats get changes with your next message.
                            </p>
                            {length > MEMORY_LIMIT && (
                                <div role="status" className="rounded-xl border border-line px-3.5 py-2.5 text-control text-ink-2">
                                    This memory is {length.toLocaleString('en-US')} characters long. Every chat carries all of it, so shorter works better. Try to stay under {MEMORY_LIMIT.toLocaleString('en-US')}.
                                </div>
                            )}
                            {memory.sharing ? (
                                <>
                                    <div className="flex flex-col gap-2">
                                        <p className="px-3.5 text-xs text-ink-3">Shared. Saved in {repo}, for everyone who works on it.</p>
                                        {memory.sharedFailed ? (
                                            <p className="px-3.5 text-control text-ink-2">
                                                <span role="alert" className="text-bad">
                                                    Shared memory could not be loaded. Check that you can open {repo}/.agents/agent-home. Until then, new chats start without it.
                                                </span>{' '}
                                                <SmallButton onClick={() => void load()}>Try again</SmallButton>
                                            </p>
                                        ) : (
                                            sharedRows.length === 0 && (
                                                <p className="px-3.5 text-control text-ink-2">Nothing shared yet. Add a rule that everyone’s bots should follow, or move one here from Only you.</p>
                                            )
                                        )}
                                        {sharedRows.length > 0 && <div className={LIST}>{sharedRows}</div>}
                                        {!memory.sharedFailed && footOf('shared')}
                                    </div>
                                    <div className="flex flex-col gap-2">
                                        <p className="px-3.5 text-xs text-ink-3">Only you. Saved on this computer.</p>
                                        {ownRows.length > 0 ? (
                                            <div className={LIST}>{ownRows}</div>
                                        ) : (
                                            <p className="px-3.5 text-control text-ink-2">Nothing here yet. Add what only your bots should know, like the language you want replies in.</p>
                                        )}
                                        {footOf('own')}
                                    </div>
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
        </main>
    )
}

const LIST = 'overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t'

type MemoryFootProps = {
    /** 正在这一组里写新的一条，这时没有 Add memory */
    adding: boolean
    addRef: Ref<HTMLButtonElement>
    onAdd: () => void
    problem?: Problem
    onReload: () => void
    undoable?: Undoable
    undoRef: Ref<HTMLButtonElement>
    onUndo: () => void
}

/** 列表下面：没做成的原因，添加，刚删掉或者刚挪走的可以撤销 */
function MemoryFoot({ adding, addRef, onAdd, problem, onReload, undoable, undoRef, onUndo }: MemoryFootProps) {
    return (
        <div>
            {problem && (
                <p className="mx-3.5 mb-1">
                    <ProblemText problem={problem} onReload={onReload} />
                </p>
            )}
            <div className="flex items-center gap-3">
                {!adding && (
                    <button ref={addRef} type="button" onClick={onAdd} className="flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-control text-ink-2 hover:bg-hover">
                        <PlusIcon />
                        Add memory
                    </button>
                )}
                {undoable && (
                    <span role="status" className="ml-auto flex min-w-0 items-center text-control text-ink-3">
                        <span className="truncate">
                            {undoable.movedTo ? (undoable.movedTo.shared ? 'Moved to Shared:' : 'Moved to Only you:') : 'Deleted'} “{undoable.item.text}”
                        </span>
                        <SmallButton ref={undoRef} onClick={onUndo}>
                            Undo
                        </SmallButton>
                    </span>
                )}
            </div>
        </div>
    )
}

type MemoryRowProps = {
    item: Memory
    onEdit: () => void
    /** 挪到另一边，没有共享的项目没有。byKeyboard 是用键盘按的 */
    onMove?: (byKeyboard: boolean) => void
    onDelete: () => void
}

const ROW_BUTTON =
    'pointer-events-none absolute top-2 flex size-6 items-center justify-center rounded-md text-ink-3 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-hover'

/** 一条记忆。点整行开始改；平时右边是日期，鼠标移上来或者用键盘切过来时换成删除按钮，共享的项目还有挪到另一边的 */
function MemoryRow({ item, onEdit, onMove, onDelete }: MemoryRowProps) {
    const { text, updatedAt, by, person, shared } = item
    const writer = writerOf(item)
    const moveTitle = shared ? 'Make private' : 'Share with the team'
    return (
        <div className="group relative">
            <button
                type="button"
                title={updatedAt === undefined ? 'Edit' : `Last changed ${writer === undefined ? '' : `by ${writer}, `}${formatDateTime(updatedAt)}`}
                onClick={onEdit}
                className="flex w-full items-baseline gap-4 px-3.5 py-2.5 text-left transition-colors duration-150 group-hover:bg-hover focus-visible:rounded-xl focus-visible:-outline-offset-2"
            >
                <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
                {/* 只是看不见，仍占着位置，否则文字会重新换行 */}
                <span className="min-w-19 shrink-0 text-right text-xs text-ink-3 group-focus-within:invisible group-hover:invisible">
                    {/* 队友和 bot 写的有名字，用户写的没有。队友的 bot 写的，写队友的名字 */}
                    {writer !== undefined && <span className="mr-2 inline-block max-w-30 truncate align-bottom">{person ?? by}</span>}
                    {updatedAt !== undefined && formatDate(updatedAt)}
                </span>
            </button>
            {onMove && (
                // 用键盘按的时候，detail 是 0
                <button type="button" title={moveTitle} aria-label={`${moveTitle}: ${text}`} onClick={(event) => onMove(event.detail === 0)} className={`${ROW_BUTTON} right-9.5`}>
                    {shared ? <PersonIcon className="size-3.5" /> : <PeopleIcon className="size-3.5" />}
                </button>
            )}
            <button type="button" title="Delete memory" aria-label={`Delete memory: ${text}`} onClick={onDelete} className={`${ROW_BUTTON} right-2.5`}>
                <TrashIcon className="size-3.5" />
            </button>
        </div>
    )
}

/** 团队的一个文件用不了，要在编辑器里解决，所以写出它在哪里，这里不能改 */
function BrokenRow({ file, problem }: { file?: string; problem: NonNullable<Memory['problem']> }) {
    return (
        <p className="px-3.5 py-2.5 wrap-anywhere text-bad">
            .agents/agent-home/memory/{file}{' '}
            {problem === 'conflict' ? 'has a merge conflict. Bots do not get this memory until you resolve it.' : 'could not be read. Bots do not get this memory until you fix it.'}
        </p>
    )
}

type MemoryEditorProps = {
    text: string
    canSave: boolean
    /** 变了就把光标放回输入框里 */
    focusCount: number
    problem?: Problem
    onChange: (text: string) => void
    onSave: () => void
    onCancel: () => void
    onReload: () => void
}

/** 正在写的一条，新加和修改共用 */
function MemoryEditor({ text, canSave, focusCount, problem, onChange, onSave, onCancel, onReload }: MemoryEditorProps) {
    const inputRef = useRef<HTMLTextAreaElement>(null)

    // 光标放在最后，接着写就行
    useLayoutEffect(() => {
        const input = inputRef.current
        input?.focus()
        input?.setSelectionRange(input.value.length, input.value.length)
    }, [focusCount])

    function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        // isComposing：中文输入法正在选字时按的回车和 Esc 是给输入法的
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
        // 一条记忆就是一行，所以 Shift 加回车也是保存，不换行
        event.preventDefault()
        if (event.key === 'Enter') onSave()
        else onCancel()
    }

    return (
        <div className="p-2">
            <textarea
                ref={inputRef}
                rows={1}
                value={text}
                aria-label="Memory"
                placeholder="Amounts are stored in cents."
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={handleKeyDown}
                className="field-sizing-content block min-h-8.5 w-full resize-none rounded-lg border border-line bg-page px-3 py-1.5 outline-none placeholder:text-ink-3 focus:border-ink/45"
            />
            {problem && (
                <p className="mx-1.5 mt-2">
                    <ProblemText problem={problem} onReload={onReload} />
                </p>
            )}
            <div className="mt-2 flex items-center justify-end gap-2">
                <span className="mr-auto ml-1.5 text-xs text-ink-3">Enter to save, Esc to cancel</span>
                <button type="button" onClick={onCancel} className="min-h-8 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 hover:bg-hover">
                    Cancel
                </button>
                <button
                    type="button"
                    disabled={!canSave}
                    onClick={onSave}
                    className="min-h-8 rounded-lg border border-transparent bg-ink px-3.5 text-control text-on-ink transition-colors duration-150 enabled:hover:bg-ink/85 disabled:bg-selected disabled:text-ink-3"
                >
                    Save
                </button>
            </div>
        </div>
    )
}

function ProblemText({ problem: { what, reason }, onReload }: { problem: Problem; onReload: () => void }) {
    return (
        <span role="alert" className="text-control text-bad">
            {reason === 'failed' ? (
                `This memory could not be ${what}. Try again.`
            ) : (
                <>
                    The memory has changed since you opened this page, so this was not {what}. <SmallButton onClick={onReload}>Reload</SmallButton>
                </>
            )}
        </span>
    )
}

function SmallButton({ ref, onClick, children }: { ref?: Ref<HTMLButtonElement>; onClick: () => void; children: string }) {
    return (
        <button ref={ref} type="button" onClick={onClick} className="shrink-0 rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover">
            {children}
        </button>
    )
}
