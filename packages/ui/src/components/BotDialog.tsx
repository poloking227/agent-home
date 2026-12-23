import type { AgentModel, Bot, PermissionMode, SaveBotResult } from '@agent-home/core'
import { useRef, useState, type ReactNode } from 'react'
import codexLogo from '../assets/agents/codex.svg'
import { saveBot } from '../bridge'
import { Dialog, DialogButton } from './Dialog'
import { PERMISSION_MODES } from './PermissionModeMenu'

type BotDialogProps = {
    projectId: string
    /** 要修改的 bot；没有就是新建 */
    bot?: Bot
    /** 可选的模型。agent 一次都还没启动好时没有，这时只能用默认的 */
    models?: AgentModel[]
    onSaved: (bot: Bot) => void
    /** 点了左下角的删除，还没有确认。新建时没有 */
    onDelete?: () => void
    onClose: () => void
}

const FIELD = 'mt-1.5 block w-full rounded-lg border border-line bg-page px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-ink/45 disabled:text-ink-3'

/** 新建和编辑 bot 共用的窗口 */
export function BotDialog({ projectId, bot, models, onSaved, onDelete, onClose }: BotDialogProps) {
    const [name, setName] = useState(bot?.name ?? '')
    const [instructions, setInstructions] = useState(bot?.instructions ?? '')
    // 模型和强度为 '' 表示用默认的：<select> 的值只能是字符串，不能是 undefined
    const [modelId, setModelId] = useState(bot?.modelId ?? '')
    const [effortId, setEffortId] = useState(bot?.effortId ?? '')
    const [permissionMode, setPermissionMode] = useState<PermissionMode>(bot?.permissionMode ?? 'ask')
    const [failure, setFailure] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    /** 和 saving 一样，但立刻生效，防止连点建出好几个。原因见 ProjectDialog */
    const savingRef = useRef(false)

    const model = models?.find((item) => item.id === modelId)
    const efforts = model?.efforts ?? []

    function handleModelChange(next: string) {
        setModelId(next)
        // 原来的强度新模型不一定支持，不支持就回到默认
        if (!models?.find((item) => item.id === next)?.efforts?.some((effort) => effort.id === effortId)) setEffortId('')
    }

    async function handleSave() {
        if (savingRef.current) return
        savingRef.current = true
        setFailure(null)
        setSaving(true)
        const draft = { id: bot?.id, name, instructions, modelId: modelId || undefined, effortId: effortId || undefined, permissionMode }
        const result = await saveBot(projectId, draft).catch((error: unknown): SaveBotResult => {
            console.error('[bots] saving failed:', error)
            return { ok: false, error: 'The bot could not be saved. Try again.' }
        })
        if (result.ok) {
            onSaved(result.bot)
        } else {
            savingRef.current = false
            setSaving(false)
            setFailure(result.error)
        }
    }

    return (
        <Dialog title={bot ? 'Edit bot' : 'New bot'} width="max-w-130" onClose={() => !saving && onClose()}>
            {/* 保存期间不能再改：保存的是点按钮那一刻的内容，之后改的会丢。contents 让它不影响布局 */}
            <fieldset disabled={saving} className="contents">
                <Field label="Name">
                    <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Frontend" className={FIELD} />
                </Field>
                <Field label="What it does">
                    <textarea
                        value={instructions}
                        onChange={(event) => setInstructions(event.target.value)}
                        placeholder="Builds pages in shop-web. Follows the design guide."
                        className={`${FIELD} min-h-24 resize-y`}
                    />
                </Field>

                {/* 目前只支持 Codex。以后有多个时，每个一格，点了切换 */}
                <div className="mt-4 text-[13px] text-ink-2">Runs on</div>
                <div role="radiogroup" aria-label="Runs on" className="mt-1.5 grid grid-cols-3 gap-2">
                    <button type="button" role="radio" aria-checked="true" className="flex min-h-10 items-center gap-2.5 rounded-lg border border-ink/45 bg-selected px-3 text-left font-medium">
                        <img src={codexLogo} alt="" className="size-4.5 shrink-0" />
                        Codex
                    </button>
                </div>

                <div className="grid grid-cols-[1.4fr_1fr_1fr] gap-x-3">
                    <Field label="Model">
                        <select value={modelId} onChange={(event) => handleModelChange(event.target.value)} className={FIELD}>
                            <option value="">Default</option>
                            {/* 设定的模型不在列表里：可能下线了，也可能是列表还没拿到。都要列出来，不然会显示成别的 */}
                            {modelId && !model && <option value={modelId}>{models ? `${modelId} (not available)` : modelId}</option>}
                            {models?.map((item) => (
                                <option key={item.id} value={item.id}>
                                    {item.label}
                                </option>
                            ))}
                        </select>
                    </Field>
                    <Field label="Effort">
                        <select value={effortId} disabled={efforts.length === 0 && effortId === ''} onChange={(event) => setEffortId(event.target.value)} className={FIELD}>
                            <option value="">Default</option>
                            {effortId && !efforts.some((effort) => effort.id === effortId) && <option value={effortId}>{model ? `${effortId} (not available)` : effortId}</option>}
                            {efforts.map((effort) => (
                                <option key={effort.id} value={effort.id}>
                                    {effort.label}
                                </option>
                            ))}
                        </select>
                    </Field>
                    <Field label="Permission">
                        {/* 选项只来自下面这几个，值一定是 PermissionMode */}
                        <select value={permissionMode} onChange={(event) => setPermissionMode(event.target.value as PermissionMode)} className={FIELD}>
                            {PERMISSION_MODES.map((item) => (
                                <option key={item.mode} value={item.mode}>
                                    {item.label}
                                </option>
                            ))}
                        </select>
                    </Field>
                </div>
            </fieldset>

            <div role="alert">
                {permissionMode === 'full-access' && <p className="mt-2 text-[13px] text-bad">With full access, this bot runs any command and edits any file without asking you.</p>}
                {failure && <p className="mt-2 text-[13px] text-bad">{failure}</p>}
            </div>
            <p className="mt-2 text-xs text-ink-3">You can still switch the model, effort and permission in a session.{bot && ' Changes apply to new sessions.'}</p>

            <div className="mt-5 flex justify-end gap-2">
                {onDelete && (
                    <DialogButton className="mr-auto text-bad" disabled={saving} onClick={onDelete}>
                        Delete bot
                    </DialogButton>
                )}
                <DialogButton disabled={saving} onClick={onClose}>
                    Cancel
                </DialogButton>
                <DialogButton kind="primary" disabled={saving || name.trim() === ''} onClick={() => void handleSave()}>
                    {bot ? 'Save' : 'Create bot'}
                </DialogButton>
            </div>
        </Dialog>
    )
}

/** 一项设定：上面是名字，下面是输入框。用 label 包住，点名字也能选中输入框 */
function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="mt-4 block min-w-0 text-[13px] text-ink-2">
            {label}
            {children}
        </label>
    )
}
