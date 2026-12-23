import type { ModelSettings, PermissionMode } from '@agent-home/core'
import { useState, type KeyboardEvent } from 'react'
import { ArrowUpIcon, StopIcon } from './icons'
import { ModelMenu, modelLabel } from './ModelMenu'
import { PermissionModeMenu, permissionModeLabel } from './PermissionModeMenu'

type ComposerProps = {
    agentName: string
    running: boolean
    /** 会话还不能用（正在启动或启动失败），此时不能输入 */
    disabled: boolean
    /** 会话还没启动好时没有值，此时不显示权限模式按钮 */
    permissionMode?: PermissionMode
    /** agent 不支持选模型，或会话还没启动好时没有值，此时不显示模型按钮 */
    modelSettings?: ModelSettings
    /** 最近一次切换失败的是哪一项，要告诉用户现在实际用的是什么 */
    switchFailed?: 'permissionMode' | 'model'
    onSend: (text: string) => void
    onStop: () => void
    onChangePermissionMode: (mode: PermissionMode) => void
    onChangeModel: (modelId: string) => void
    onChangeEffort: (effortId: string) => void
}

/** 底部悬浮的玻璃输入框。正在输入的文字只有它自己关心，所以用它自己的 state 保存 */
export function Composer({
    agentName,
    running,
    disabled,
    permissionMode,
    modelSettings,
    switchFailed,
    onSend,
    onStop,
    onChangePermissionMode,
    onChangeModel,
    onChangeEffort,
}: ComposerProps) {
    const [text, setText] = useState('')
    const canSend = text.trim() !== '' && !running && !disabled

    // 切换失败时，提示里要写的"现在实际用的是什么"；没有失败时是 undefined，不显示提示
    const stillUsing =
        switchFailed === 'permissionMode' && permissionMode ? permissionModeLabel(permissionMode) : switchFailed === 'model' && modelSettings ? modelLabel(modelSettings) : undefined

    function send() {
        if (!canSend) return
        onSend(text.trim())
        setText('')
    }

    function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        // isComposing：中文输入法正在选字时按的回车是确认选字，不能当成发送
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            send()
        }
    }

    return (
        // 外层铺满底部但不挡鼠标（pointer-events-none），只有中间的输入框能点
        <div className="pointer-events-none absolute inset-x-0 bottom-0 px-5 pb-4">
            {stillUsing && (
                <div role="alert" className="mx-auto mb-1.5 max-w-3xl px-4 text-xs text-red-500">
                    Could not switch. Still using {stillUsing}.
                </div>
            )}
            {/* 上面一行打字，下面一排按钮 */}
            <div className="pointer-events-auto mx-auto max-w-3xl rounded-[22px] border border-white/70 bg-white/70 p-1.5 shadow-lg shadow-black/10 backdrop-blur-xl backdrop-saturate-150 dark:border-white/10 dark:bg-neutral-800/70 dark:shadow-black/40">
                <textarea
                    rows={1}
                    value={text}
                    disabled={disabled}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={`Message ${agentName}`}
                    className="field-sizing-content block max-h-40 min-h-7 w-full resize-none bg-transparent px-2.5 py-1 leading-5 outline-none placeholder:text-black/35 dark:placeholder:text-white/35"
                />
                <div className="mt-1 flex items-center gap-1">
                    {permissionMode && <PermissionModeMenu mode={permissionMode} running={running} onChange={onChangePermissionMode} />}
                    {modelSettings && <ModelMenu settings={modelSettings} running={running} onChangeModel={onChangeModel} onChangeEffort={onChangeEffort} />}
                    {running ? (
                        <button type="button" onClick={onStop} title="Stop" className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900">
                            <StopIcon />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={send}
                            title="Send"
                            className={`ml-auto flex size-7 shrink-0 items-center justify-center rounded-full text-white ${canSend ? 'bg-accent' : 'bg-black/15 dark:bg-white/15'}`}
                        >
                            <ArrowUpIcon />
                        </button>
                    )}
                </div>
            </div>
        </div>
    )
}
