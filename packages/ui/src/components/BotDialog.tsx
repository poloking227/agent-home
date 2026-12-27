import type { AgentId, AgentInfo, Bot, BotIcon, PermissionMode, SaveBotResult } from '@agent-home/core'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { AgentModels } from '../agents'
import { listAgents, saveBot } from '../bridge'
import { AgentPicker } from './AgentPicker'
import { nextBotIcon } from './botIcons'
import { BotIconPicker } from './BotIconPicker'
import { Dialog, DialogButton } from './Dialog'
import { PERMISSION_MODES } from './PermissionModeMenu'

type BotDialogProps = {
    projectId: string
    /** 要修改的 bot；没有就是新建 */
    bot?: Bot
    /** 项目的全部 bot，新建时用来挑一个还没用过的图标 */
    bots: readonly Bot[]
    /** 每个 agent 可选的模型。还不知道的没有，这时只能用默认的 */
    models: AgentModels
    /** 选了某个 agent，还不知道它有哪些模型的话，去问一下 */
    onAskModels: (agentId: AgentId) => void
    onSaved: (bot: Bot) => void
    /** 点了左下角的删除，还没有确认。新建时没有 */
    onDelete?: () => void
    onClose: () => void
}

const INPUT = 'block w-full rounded-lg border border-line bg-page px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-ink/45 disabled:text-ink-3'
/** 放在 Field 里的，和上面的名字隔开一点 */
const FIELD = `mt-1.5 ${INPUT}`

/** 新建和编辑 bot 共用的窗口 */
export function BotDialog({ projectId, bot, bots, models: allModels, onAskModels, onSaved, onDelete, onClose }: BotDialogProps) {
    const [name, setName] = useState(bot?.name ?? '')
    // classic 是 General 的，它不能编辑，走不到这里；写上只是为了让类型对得上
    const [icon, setIcon] = useState<BotIcon>(() => (bot && bot.icon !== 'classic' ? bot.icon : nextBotIcon(bots)))
    const nameId = useId()
    const nameRef = useRef<HTMLInputElement>(null)
    const [instructions, setInstructions] = useState(bot?.instructions ?? '')
    const [agentId, setAgentId] = useState<AgentId>(bot?.agentId ?? 'codex')
    /** 本机的 agent，null 表示还在查，要几百毫秒 */
    const [agents, setAgents] = useState<AgentInfo[] | null>(null)
    /** 用户自己选过了，查完以后不要再替用户换 */
    const pickedRef = useRef(bot !== undefined)
    // 模型和强度为 '' 表示用默认的：<select> 的值只能是字符串，不能是 undefined
    const [modelId, setModelId] = useState(bot?.modelId ?? '')
    const [effortId, setEffortId] = useState(bot?.effortId ?? '')
    const [permissionMode, setPermissionMode] = useState<PermissionMode>(bot?.permissionMode ?? 'ask')
    const [failure, setFailure] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    /** 和 saving 一样，但立刻生效，防止连点建出好几个。原因见 ProjectDialog */
    const savingRef = useRef(false)

    const models = allModels[agentId]
    const model = models?.find((item) => item.id === modelId)
    const efforts = model?.efforts ?? []

    // 对话框打开时，浏览器会把焦点放在第一个能操作的东西上，也就是图标按钮。用户要先填的是名字
    useEffect(() => nameRef.current?.focus(), [])

    // 每次打开窗口都重新查，用户可能刚装好或者升级了
    useEffect(() => {
        let ignore = false
        listAgents()
            .catch((error: unknown): AgentInfo[] => {
                console.error('[agents] listing agents failed:', error)
                return []
            })
            .then((result) => {
                if (ignore) return
                setAgents(result)
                // 新建时默认是 Codex；没装 Codex、装了别的，就换成那个
                const installed = result.find((agent) => agent.path !== undefined)
                if (!pickedRef.current && installed && !result.find((agent) => agent.id === 'codex')?.path) setAgentId(installed.id)
            })
        return () => {
            ignore = true
        }
    }, [])

    useEffect(() => onAskModels(agentId), [agentId])

    function handleAgentChange(next: AgentId) {
        pickedRef.current = true
        setAgentId(next)
        // 各家的模型不一样，回到默认
        setModelId('')
        setEffortId('')
    }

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
        const draft = { id: bot?.id, name, icon, instructions, agentId, modelId: modelId || undefined, effortId: effortId || undefined, permissionMode }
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
                <div className="mt-4 text-control text-ink-2">
                    {/* 不用 Field：它整个是一个 label，把图标按钮也包进去的话，点按钮会跑到输入框里 */}
                    <label htmlFor={nameId}>Name</label>
                    <div className="mt-1.5 flex gap-2">
                        <BotIconPicker icon={icon} onChange={setIcon} />
                        <input id={nameId} ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} placeholder="Frontend" className={INPUT} />
                    </div>
                </div>
                <Field label="What it does">
                    <textarea
                        value={instructions}
                        onChange={(event) => setInstructions(event.target.value)}
                        placeholder="Builds pages in shop-web. Follows the design guide."
                        className={`${FIELD} min-h-24 resize-y`}
                    />
                </Field>

                <AgentPicker agents={agents} value={agentId} onChange={handleAgentChange} />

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
                {permissionMode === 'full-access' && <p className="mt-2 text-control text-bad">With full access, this bot runs any command and edits any file without asking you.</p>}
                {failure && <p className="mt-2 text-control text-bad">{failure}</p>}
            </div>
            <p className="mt-2 text-xs text-ink-3">You can still switch the model, effort and permission in a chat.{bot && ' Changes apply to new chats.'}</p>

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
        <label className="mt-4 block min-w-0 text-control text-ink-2">
            {label}
            {children}
        </label>
    )
}
