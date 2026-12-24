import type { Memory } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { onBotSaved, readMemory, saveMemory } from '../bridge'
import { afterInsert, afterRemove, afterSave, applyEdit, canSave, formatDate, formatDateTime, hasChanges, insertAt, memoryLength, MEMORY_LIMIT, relocate, without, type MemoryEdit } from '../memory/memoryEdit'
import { EmptyState } from './EmptyState'
import { PlusIcon, TrashIcon } from './icons'

type MemoryPageProps = {
    projectId: string
    projectName: string
    /** 上次离开时没保存的那条，和它变化时的通知。只在打开时读一次 */
    initialEdit?: MemoryEdit
    onEditChange: (edit: MemoryEdit | undefined) => void
}

/** 没保存成的原因，显示在出问题的地方：正在写的那条里面，或者列表下面 */
type Problem = { place: 'edit' | 'list'; what: 'saved' | 'deleted'; reason: 'failed' | 'changed' }

/** 项目的记忆：一条条的列表，点一条就在原处改。每次改动马上存进文件 */
export function MemoryPage({ projectId, projectName, initialEdit, onEditChange }: MemoryPageProps) {
    /** null 表示还没读完，通常只有几毫秒，这时什么都不显示 */
    const [items, setItems] = useState<Memory[] | null>(null)
    const [loadFailed, setLoadFailed] = useState(false)
    /** 正在写的一条，一次只有一条 */
    const [edit, setEdit] = useState(initialEdit)
    /** 和 edit 一样，但随时都是最新的。读写文件要等，等完以后要用它：这期间用户可能又打了字 */
    const editRef = useRef(edit)
    /** 刚删掉的一条，可以撤销。做下一件事就没有了 */
    const [deleted, setDeleted] = useState<{ item: Memory; at: number }>()
    const [problem, setProblem] = useState<Problem>()
    /** 每加一，光标就回到输入框里 */
    const [focusCount, setFocusCount] = useState(0)
    /** 正在保存，连点时只算一次 */
    const savingRef = useRef(false)
    /** Add memory 按钮。列表下面和空页面上各有一个，不会同时出现 */
    const addRef = useRef<HTMLButtonElement>(null)
    /** 下次画面更新后，把焦点放到 Add memory 上 */
    const focusAddRef = useRef(false)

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
            setItems(loaded)
            setLoadFailed(false)
            setProblem(undefined)
            setDeleted(undefined)
            if (editRef.current) changeEdit(relocate(editRef.current, loaded))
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
            setItems(loaded)
            setLoadFailed(false)
            if (editRef.current) changeEdit(relocate(editRef.current, loaded))
        } catch (error) {
            // 留着原来的列表，保存时会发现变过了
            console.error('[memory] refreshing failed:', error)
        }
    }

    function changeEdit(next: MemoryEdit | undefined) {
        editRef.current = next
        setEdit(next)
        onEditChange(next)
    }

    /** 开始写一条。上一条改了还没保存的话不换，光标回到那里 */
    function startEdit(next: MemoryEdit) {
        if (!edit || !hasChanges(edit)) {
            changeEdit(next)
            setProblem(undefined)
            setDeleted(undefined)
        }
        setFocusCount((count) => count + 1)
    }

    // 写的时候没有 Add memory，要等画面换好它才在，所以放在这里
    useLayoutEffect(() => {
        if (!focusAddRef.current || !addRef.current) return
        focusAddRef.current = false
        addRef.current.focus()
    })

    /** 不想写了。正在保存时不关：存好以后会自己关，没存成的话文字还在 */
    function cancelEdit() {
        if (edit && !savingRef.current) closeEdit(edit)
    }

    /** 不写了。新加的话，焦点放到 Add memory 上，再按一次回车就能接着加下一条 */
    function closeEdit(closed: MemoryEdit) {
        changeEdit(undefined)
        setProblem(undefined)
        focusAddRef.current = closed.original === undefined
    }

    /** 存进文件，返回保存后的列表。没存成时显示原因，返回 undefined，画面上的列表不变 */
    async function save(next: Memory[], place: Problem['place'], what: Problem['what']): Promise<Memory[] | undefined> {
        if (!items || savingRef.current) return undefined
        savingRef.current = true
        setProblem(undefined)
        try {
            const result = await saveMemory(projectId, next, items)
            if (result.ok) {
                setItems(result.items)
                setDeleted(undefined)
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

    async function saveEdit() {
        if (!items || !edit || !canSave(edit)) return
        const next = applyEdit(items, edit, Date.now())
        const saved = next === items ? items : await save(next, 'edit', 'saved')
        if (!saved || !editRef.current) return
        const rest = afterSave(editRef.current, saved)
        if (rest) changeEdit(rest)
        else closeEdit(edit)
    }

    async function remove(at: number) {
        const item = items?.[at]
        if (!items || !item) return
        const saved = await save(without(items, at), 'list', 'deleted')
        if (!saved) return setDeleted(undefined)
        setDeleted({ item, at })
        if (editRef.current) changeEdit(afterRemove(editRef.current, at, saved))
    }

    async function undo() {
        if (!items || !deleted) return
        const saved = await save(insertAt(items, deleted.at, deleted.item), 'list', 'saved')
        if (saved && editRef.current) changeEdit(afterInsert(editRef.current, deleted.at, saved))
    }

    const editor = edit && (
        <MemoryEditor
            text={edit.text}
            canSave={canSave(edit)}
            focusCount={focusCount}
            problem={problem?.place === 'edit' ? problem : undefined}
            onChange={(text) => editRef.current && changeEdit({ ...editRef.current, text })}
            onSave={() => void saveEdit()}
            onCancel={cancelEdit}
            onReload={() => void load()}
        />
    )
    const adding = edit !== undefined && edit.original === undefined
    const add = () => startEdit({ at: items?.length ?? 0, text: '' })
    const length = memoryLength(items ?? [])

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
                ) : items?.length === 0 && !edit && !deleted && !problem ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="No memory yet" action="Add memory" onAction={add} actionRef={addRef}>
                            Add short facts and rules, like “Amounts are stored in cents.” Every bot in this project gets them in every chat. You can also tell a bot to remember something.
                        </EmptyState>
                    </div>
                ) : (
                    items && (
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
                            {(items.length > 0 || adding) && (
                                <div className="overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t">
                                    {items.map((item, index) =>
                                        edit && !adding && edit.at === index ? (
                                            <div key={index}>{editor}</div>
                                        ) : (
                                            // 用序号当 key：文字可能重复，而且每一行都没有自己的状态
                                            <MemoryRow key={index} item={item} onEdit={() => startEdit({ at: index, original: item.text, text: item.text })} onDelete={() => void remove(index)} />
                                        ),
                                    )}
                                    {adding && <div>{editor}</div>}
                                </div>
                            )}
                            <div className="-mt-3">
                                {problem?.place === 'list' && (
                                    <p className="mx-3.5 mb-1">
                                        <ProblemText problem={problem} onReload={() => void load()} />
                                    </p>
                                )}
                                <div className="flex items-center gap-3">
                                    {!adding && (
                                        <button ref={addRef} type="button" onClick={add} className="flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-control text-ink-2 hover:bg-hover">
                                            <PlusIcon />
                                            Add memory
                                        </button>
                                    )}
                                    {deleted && (
                                        <span role="status" className="ml-auto flex min-w-0 items-center text-control text-ink-3">
                                            <span className="truncate">Deleted “{deleted.item.text}”</span>
                                            <SmallButton onClick={() => void undo()}>Undo</SmallButton>
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                    )
                )}
            </div>
        </main>
    )
}

/** 一条记忆。点整行开始改；平时右边是日期，鼠标移上来或者用键盘切过来时换成删除按钮 */
function MemoryRow({ item, onEdit, onDelete }: { item: Memory; onEdit: () => void; onDelete: () => void }) {
    const { text, updatedAt, by } = item
    return (
        <div className="group relative">
            <button
                type="button"
                title={updatedAt === undefined ? 'Edit' : `Last changed ${by === undefined ? '' : `by ${by}, `}${formatDateTime(updatedAt)}`}
                onClick={onEdit}
                className="flex w-full items-baseline gap-4 px-3.5 py-2.5 text-left transition-colors duration-150 group-hover:bg-hover focus-visible:rounded-xl focus-visible:-outline-offset-2"
            >
                <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
                {/* 只是看不见，仍占着位置，否则文字会重新换行 */}
                <span className="min-w-19 shrink-0 text-right text-xs text-ink-3 group-focus-within:invisible group-hover:invisible">
                    {/* bot 写的有名字，用户写的没有 */}
                    {by !== undefined && <span className="mr-2 inline-block max-w-30 truncate align-bottom">{by}</span>}
                    {updatedAt !== undefined && formatDate(updatedAt)}
                </span>
            </button>
            <button
                type="button"
                title="Delete memory"
                aria-label={`Delete memory: ${text}`}
                onClick={onDelete}
                className="pointer-events-none absolute top-2 right-2.5 flex size-6 items-center justify-center rounded-md text-ink-3 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-hover"
            >
                <TrashIcon className="size-3.5" />
            </button>
        </div>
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

function SmallButton({ onClick, children }: { onClick: () => void; children: string }) {
    return (
        <button type="button" onClick={onClick} className="shrink-0 rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover">
            {children}
        </button>
    )
}
