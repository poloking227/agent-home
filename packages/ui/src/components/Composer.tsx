import type { AgentId, ModelSettings, PermissionMode } from '@agent-home/core'
import { useState, type KeyboardEvent } from 'react'
import { ArrowUpIcon, StopIcon } from './icons'
import { ModelMenu, modelLabel } from './ModelMenu'
import { PermissionModeMenu, permissionModeLabel } from './PermissionModeMenu'

type ComposerProps = {
    botName: string
    /** 权限的说明每家不一样 */
    agentId: AgentId
    /** 打开时输入框里已有的文字。之后的变化由 Composer 自己管，用 onTextChange 通知外面记下来 */
    initialText: string
    onTextChange: (text: string) => void
    running: boolean
    /** 会话启动失败，或者聊天记录还没读出来，不能输入。正在启动时可以，发出的消息会等启动好再送出去 */
    disabled: boolean
    /** 会话还没启动好时没有值，此时不显示权限模式按钮 */
    permissionMode?: PermissionMode
    /** agent 不支持选模型，或会话还没启动好时没有值，此时不显示模型按钮 */
    modelSettings?: ModelSettings
    /** 最近一次切换失败的是哪一项，要告诉用户现在实际用的是什么 */
    switchFailed?: 'permissionMode' | 'model'
    /** 启动时有什么没能照 bot 的设定来，比如模型没有了 */
    notice?: string
    onSend: (text: string) => void
    onStop: () => void
    onChangePermissionMode: (mode: PermissionMode) => void
    onChangeModel: (modelId: string) => void
    onChangeEffort: (effortId: string) => void
}

/** 底部的输入框。正在输入的文字只有它自己关心，所以用它自己的 state 保存 */
export function Composer({
    botName,
    agentId,
    initialText,
    onTextChange,
    running,
    disabled,
    permissionMode,
    modelSettings,
    switchFailed,
    notice,
    onSend,
    onStop,
    onChangePermissionMode,
    onChangeModel,
    onChangeEffort,
}: ComposerProps) {
    const [text, setText] = useState(initialText)
    const canSend = text.trim() !== '' && !running && !disabled

    // 切换失败时，提示里要写的"现在实际用的是什么"；没有失败时是 undefined，不显示提示
    const stillUsing =
        switchFailed === 'permissionMode' && permissionMode ? permissionModeLabel(permissionMode) : switchFailed === 'model' && modelSettings ? modelLabel(modelSettings) : undefined

    function change(next: string) {
        setText(next)
        onTextChange(next)
    }

    function send() {
        if (!canSend) return
        change('')
        onSend(text.trim())
    }

    function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        // isComposing：中文输入法正在选字时按的回车是确认选字，不能当成发送
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            send()
        }
    }

    return (
        <div className="px-6 pb-5">
            <div className="mx-auto max-w-180">
                {notice && (
                    <div role="status" className="mb-2 px-3.5 text-control text-ink-2">
                        {notice}
                    </div>
                )}
                {stillUsing && (
                    <div role="alert" className="mb-2 px-3.5 text-control text-bad">
                        Could not switch. Still using {stillUsing}.
                    </div>
                )}
                {/* 上面一行打字，下面一排按钮。光标在里面时边线变深，用键盘切过来也看得出 */}
                <div className="rounded-[14px] border border-line bg-page transition-colors duration-150 has-[textarea:focus]:border-ink/45 p-2 shadow-[0_8px_24px_#0000000f]">
                    <textarea
                        rows={1}
                        value={text}
                        disabled={disabled}
                        onChange={(event) => change(event.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder={`Message ${botName}`}
                        className="field-sizing-content block max-h-40 min-h-7 w-full resize-none bg-transparent px-1.5 py-1 leading-5 outline-none placeholder:text-ink-3"
                    />
                    {/* min-h：会话没准备好时没有左边的按钮，高度也不变，启动完不会跳一下 */}
                    <div className="mt-2 flex min-h-7.5 items-center gap-0.5">
                        {permissionMode && <PermissionModeMenu agentId={agentId} mode={permissionMode} running={running} onChange={onChangePermissionMode} />}
                        {modelSettings && <ModelMenu settings={modelSettings} running={running} onChangeModel={onChangeModel} onChangeEffort={onChangeEffort} />}
                        {running ? (
                            <button type="button" onClick={onStop} title="Stop" className="ml-auto flex size-7.5 shrink-0 items-center justify-center rounded-lg bg-ink text-on-ink transition-colors duration-150 hover:bg-ink/85">
                                <StopIcon />
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={send}
                                title="Send"
                                className={`ml-auto flex size-7.5 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 ${canSend ? 'bg-ink text-on-ink hover:bg-ink/85' : 'bg-selected text-ink-3'}`}
                            >
                                <ArrowUpIcon />
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}
