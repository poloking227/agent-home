import type { ProjectSkills, SaveSkillsResult } from '@agent-home/core'
import { useRef, useState } from 'react'
import { saveSkills } from '../bridge'
import { describeSearched, matchSkills, toggle } from '../skills/skillList'
import { Dialog, DialogButton } from './Dialog'
import { CheckIcon } from './icons'

type SkillPickerProps = {
    projectId: string
    /** 刚刚找出来的 */
    skills: ProjectSkills
    /** 存好了，chosen 是现在选用的全部 */
    onSaved: (chosen: string[]) => void
    onClose: () => void
}

/** 从这台电脑上的 skill 里选。打勾和去掉都行，点 Save 才算数 */
export function SkillPicker({ projectId, skills: { chosen, installed, searched }, onSaved, onClose }: SkillPickerProps) {
    /** 打了勾的名字。选用过、但已经找不到了的也在里面，保存时不能丢 */
    const [picked, setPicked] = useState(chosen)
    const [find, setFind] = useState('')
    const [failed, setFailed] = useState(false)
    const [saving, setSaving] = useState(false)
    /** 和 saving 一样，但立刻生效，连点时拦得住第二次 */
    const savingRef = useRef(false)
    const listRef = useRef<HTMLDivElement>(null)

    async function handleSave() {
        if (savingRef.current) return
        savingRef.current = true
        setFailed(false)
        setSaving(true)
        const result = await saveSkills(projectId, picked).catch((error: unknown): SaveSkillsResult => ({ ok: false, error: String(error) }))
        if (result.ok) return onSaved(result.chosen)
        console.error('[skills] saving failed:', result.error)
        savingRef.current = false
        setSaving(false)
        setFailed(true)
    }

    if (installed.length === 0) {
        return (
            <Dialog title="No skills on this computer" width="max-w-100" onClose={onClose}>
                <p className="mt-1.5 text-ink-2">Agent Home looks in {describeSearched(searched)}. Install a skill there, then open this window again.</p>
                <div className="mt-5 flex justify-end">
                    <DialogButton onClick={onClose}>Close</DialogButton>
                </div>
            </Dialog>
        )
    }

    const shown = matchSkills(installed, find)
    return (
        // 高度固定，搜索时窗口才不会忽大忽小
        <Dialog title="Choose skills" width="max-w-130" height="h-[min(640px,calc(100vh-48px))]" onClose={() => !saving && onClose()}>
            {/* 减掉的是标题那一行。只有中间的列表滚动，搜索和按钮一直看得到 */}
            <div className="flex h-[calc(100%-24px)] flex-col">
                <p className="mt-2 text-xs text-ink-3">From {describeSearched(searched)}.</p>
                <input
                    autoFocus
                    value={find}
                    aria-label="Search skills"
                    placeholder={`Search ${installed.length} ${installed.length === 1 ? 'skill' : 'skills'}`}
                    onChange={(event) => {
                        setFind(event.target.value)
                        listRef.current?.scrollTo(0, 0)
                    }}
                    className="mt-3 block w-full rounded-lg border border-line px-3 py-1.5 outline-none placeholder:text-ink-3 focus:border-ink/45"
                />
                <div ref={listRef} className="-mx-2 mt-2 min-h-0 flex-1 overflow-y-auto">
                    {shown.map(({ name, description }) => {
                        const checked = picked.includes(name)
                        return (
                            <button
                                key={name}
                                type="button"
                                role="checkbox"
                                aria-checked={checked}
                                // 存的是点 Save 那时的，之后再打的勾不会存
                                disabled={saving}
                                title={description}
                                onClick={() => setPicked((prev) => toggle(prev, name))}
                                className="flex w-full items-start gap-2 rounded-lg p-2 text-left enabled:hover:bg-hover focus-visible:-outline-offset-2"
                            >
                                <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border ${checked ? 'border-transparent bg-link text-page' : 'border-ink/45'}`}>
                                    {checked && <CheckIcon className="size-3 stroke-2" />}
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate">{name}</span>
                                    <span className="mt-0.5 block truncate text-xs text-ink-3">{description}</span>
                                </span>
                            </button>
                        )
                    })}
                    {shown.length === 0 && <p className="px-2 py-6 text-center text-control wrap-anywhere text-ink-3">No skills match “{find.trim()}”.</p>}
                </div>
                {failed && (
                    <p role="alert" className="mt-2 text-control text-bad">
                        Your choice could not be saved. Try again.
                    </p>
                )}
                <div className="mt-3 flex items-center justify-end gap-2">
                    <span role="status" className="mr-auto text-control text-ink-3">
                        {picked.length} selected
                    </span>
                    <DialogButton disabled={saving} onClick={onClose}>
                        Cancel
                    </DialogButton>
                    <DialogButton kind="primary" disabled={saving} onClick={() => void handleSave()}>
                        Save
                    </DialogButton>
                </div>
            </div>
        </Dialog>
    )
}
