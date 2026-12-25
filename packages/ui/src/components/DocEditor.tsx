import type { DocRef } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { canSave, changeTitle, clearProblem, draftKey, hasChanges, MAX_TITLE_LENGTH, saveDraft, type DocDraft, type DocDrafts } from '../docs/docDraft'
import { refOf } from '../docs/docRef'
import { Dialog, DialogButton } from './Dialog'
import { DocHeader } from './DocHeader'

type DocEditorProps = {
    projectId: string
    /** 主文件夹的名字，团队的文档在它里面 */
    repo: string
    /** 项目里没保存的文档。每打一个字都记进去，所以离开这个页面不会丢 */
    drafts: DocDrafts
    /** 要写的那一篇。只在打开时读一次 */
    initialDraft: DocDraft
    /** 点了左上角的 Docs，没保存的留着 */
    onBack: () => void
    /** 存好了，doc 是保存以后的 */
    onSaved: (doc: DocRef) => void
    /** 不写了，没保存的不要了 */
    onDiscard: (draft: DocDraft) => void
}

const INPUT = 'mt-1.5 w-full rounded-lg border border-line bg-page text-sm text-ink outline-none placeholder:text-ink-3 focus:border-ink/45'
const SMALL_BUTTON = 'rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover'

/**
 * 写一篇文档，新建和修改共用。点 Save 或者按 ⌘S（Windows 上是 Ctrl+S）才存进文件，免得 bot 读到写了一半的内容。
 * 点 Save 存好以后离开，按 ⌘S 则留在这里：手还在键盘上，换了页面的话，接着打的字就没有地方去了。
 */
export function DocEditor({ projectId, repo, drafts, initialDraft, onBack, onSaved, onDiscard }: DocEditorProps) {
    const [draft, setDraft] = useState(initialDraft)
    /** 和 draft 一样，但随时都是最新的。保存要等，等完以后画面可能还没更新，用户就又打了字 */
    const draftRef = useRef(draft)
    /** 正在保存，连点时只算一次 */
    const savingRef = useRef(false)
    /** 刚按 ⌘S 存好，还没有接着写，顶栏显示 Saved */
    const [saved, setSaved] = useState(false)
    /** 正在问要不要放弃 */
    const [asking, setAsking] = useState(false)
    const titleRef = useRef<HTMLInputElement>(null)
    const textRef = useRef<HTMLTextAreaElement>(null)

    // 新建时先写标题。修改时从头看起：光标在正文的开头，滚动条也在最上面
    useLayoutEffect(() => {
        if (!initialDraft.previous) {
            titleRef.current?.focus()
        } else if (textRef.current) {
            textRef.current.setSelectionRange(0, 0)
            textRef.current.focus()
            textRef.current.scrollTop = 0
        }
    }, [])

    // 焦点可能在按钮上，也可能哪里都不在，所以监听整个页面
    useEffect(() => {
        function handleKeyDown(event: KeyboardEvent) {
            // 开着大写锁定时 key 是 S
            if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 's') return
            // isComposing：中文输入法正在选字。页面里有 dialog 就是开着窗口，这时按键是给窗口的
            if (event.isComposing || document.querySelector('dialog')) return
            event.preventDefault()
            void save({ stay: true })
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
    })

    function change(next: DocDraft) {
        draftRef.current = next
        drafts.set(draftKey(next), next)
        setDraft(next)
    }

    /** 用户接着写了 */
    function edit(next: DocDraft) {
        change(next)
        setSaved(false)
    }

    /** overwrite 表示文件在别处被改过也照样保存，用户点了 Save anyway。stay 表示存好以后留在这里 */
    async function save({ overwrite = false, stay = false } = {}) {
        const sent = draftRef.current
        // 没填标题时按钮点不了，但是按 ⌘S 会走到这里
        if (savingRef.current || !canSave(sent)) return
        savingRef.current = true
        change(clearProblem(sent))
        const { draft: next, done } = await saveDraft(projectId, drafts, sent, overwrite)
        savingRef.current = false
        draftRef.current = next
        setDraft(next)
        if (done && !stay && next.previous) return onSaved(refOf(next.previous))
        // 没有改动时什么也没写，不能说存好了，除非刚才就写着
        setSaved((before) => done && (before || hasChanges(sent)))
    }

    /** 正在保存时不能放弃：存好以后会自己离开，没存成的话内容还在 */
    function discard() {
        if (!savingRef.current) onDiscard(draftRef.current)
    }

    function cancel() {
        if (savingRef.current) return
        if (!hasChanges(draftRef.current)) return discard()
        // 窗口关掉时，浏览器把焦点放回打开之前的地方。先放到正文里，点了 Keep editing 就能接着写
        textRef.current?.focus({ preventScroll: true })
        setAsking(true)
    }

    const { previous, title, text, shared, problem } = draft
    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <DocHeader title={previous?.title ?? 'New doc'} onBack={onBack}>
                <span role="status" className="text-xs text-ink-3">
                    {saved && 'Saved'}
                </span>
                <button type="button" onClick={cancel} className="min-h-8 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 hover:bg-hover">
                    Cancel
                </button>
                <button
                    type="button"
                    disabled={!canSave(draft)}
                    onClick={() => void save()}
                    className="min-h-8 rounded-lg border border-transparent bg-ink px-3.5 text-control text-on-ink transition-colors duration-150 enabled:hover:bg-ink/85 disabled:bg-selected disabled:text-ink-3"
                >
                    Save
                </button>
            </DocHeader>
            {/* 正文的框占满剩下的高度，太长就在框里滚动，上面的按钮一直看得到 */}
            <div className="mx-auto flex min-h-0 w-full max-w-192 flex-1 flex-col px-6 py-5">
                <label className="block text-control text-ink-2">
                    Title
                    <input
                        ref={titleRef}
                        value={title}
                        maxLength={MAX_TITLE_LENGTH}
                        placeholder="Coupon rules"
                        onChange={(event) => edit(changeTitle(draftRef.current, event.target.value))}
                        className={`${INPUT} block px-3 py-1.5`}
                    />
                </label>
                {problem ? (
                    <div role="alert" className="mt-1.5 text-control text-bad">
                        {problem.error}
                        {problem.changed && (
                            <div className="mt-0.5 -ml-2 flex gap-1">
                                <button type="button" onClick={() => void save({ overwrite: true })} className={SMALL_BUTTON}>
                                    Save anyway
                                </button>
                                <button type="button" onClick={discard} className={SMALL_BUTTON}>
                                    Discard my changes
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    <p className="mt-2 text-xs text-ink-3">{shared && `Shared with everyone who works on ${repo}. `}Bots see only the title until they open the doc.</p>
                )}
                <label className="mt-4 flex min-h-0 flex-1 flex-col text-control text-ink-2">
                    Text
                    <textarea
                        ref={textRef}
                        value={text}
                        placeholder="Write in Markdown."
                        onChange={(event) => edit({ ...draftRef.current, text: event.target.value })}
                        className={`${INPUT} min-h-0 flex-1 resize-none px-3.5 py-2.5 leading-5.5`}
                    />
                </label>
            </div>
            {asking && <DiscardDialog title={previous?.title} onDiscard={discard} onClose={() => setAsking(false)} />}
        </main>
    )
}

/** 改了还没保存就点 Cancel 时，问一下要不要放弃。title 是原来的标题，新建的没有 */
function DiscardDialog({ title, onDiscard, onClose }: { title?: string; onDiscard: () => void; onClose: () => void }) {
    return (
        <Dialog title={title === undefined ? 'Discard this doc?' : 'Discard your changes?'} width="max-w-100" onClose={onClose}>
            <p className="mt-1.5 wrap-anywhere text-ink-2">
                {title === undefined ? 'It has not been saved yet. What you wrote will be lost.' : `What you changed in “${title}” since it was last saved will be lost.`}
            </p>
            <div className="mt-5 flex justify-end gap-2">
                <DialogButton onClick={onClose}>Keep editing</DialogButton>
                <DialogButton kind="danger" onClick={onDiscard}>
                    Discard
                </DialogButton>
            </div>
        </Dialog>
    )
}
