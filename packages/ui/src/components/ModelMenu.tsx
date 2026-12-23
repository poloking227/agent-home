import type { ModelSettings } from '@agent-home/core'
import { CheckIcon } from './icons'
import { usePopupMenu } from './usePopupMenu'

type ModelMenuProps = {
    settings: ModelSettings
    /** 是否正在进行一轮对话；切换要到下一轮才生效，菜单里会提示 */
    running: boolean
    onChangeModel: (modelId: string) => void
    onChangeEffort: (effortId: string) => void
}

/** 当前模型和推理强度的名字，比如 "6.3 Astra, High" */
export function modelLabel(settings: ModelSettings): string {
    const model = settings.models.find((item) => item.id === settings.modelId)?.label ?? settings.modelId
    const effort = settings.efforts.find((item) => item.id === settings.effortId)?.label
    return effort ? `${model}, ${effort}` : model
}

/**
 * 输入框里的模型按钮，点开后上面选模型，下面选推理强度。
 * 选了以后菜单不关：两项常常要一起调，而且换模型后可选的强度会变，留着能马上看到。
 */
export function ModelMenu({ settings, running, onChangeModel, onChangeEffort }: ModelMenuProps) {
    const { open, setOpen, rootRef } = usePopupMenu()

    return (
        <div ref={rootRef} className="relative min-w-0">
            <button
                type="button"
                onClick={() => setOpen(!open)}
                title="Model and reasoning effort"
                aria-haspopup="menu"
                aria-expanded={open}
                className={`flex h-7 max-w-full items-center rounded-lg px-2 text-control text-ink-2 transition-colors duration-150 hover:bg-hover ${open ? 'bg-hover' : ''}`}
            >
                <span className="truncate">{modelLabel(settings)}</span>
            </button>

            {open && (
                <div role="menu" className="absolute bottom-full left-0 z-10 mb-2 flex max-h-[60vh] w-80 animate-menu-in flex-col rounded-xl border border-line bg-page p-1 shadow-[0_8px_24px_#00000018] motion-reduce:animate-none">
                    <div className="px-2 pt-2 pb-1 text-xs text-ink-3">Model</div>
                    {/* 模型可能很多，只让这一段滚动，下面的推理强度始终看得到 */}
                    <div className="min-h-0 overflow-y-auto">
                        {settings.models.map((model) => {
                            const selected = model.id === settings.modelId
                            return (
                                <button
                                    key={model.id}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    onClick={() => !selected && onChangeModel(model.id)}
                                    className={`flex w-full items-start gap-2 rounded-lg p-2 text-left focus-visible:-outline-offset-2 ${selected ? 'bg-selected' : 'hover:bg-hover'}`}
                                >
                                    {/* 没选中的也占着位置，文字才能对齐 */}
                                    <CheckIcon className={`mt-0.5 size-4 shrink-0 text-link ${selected ? '' : 'invisible'}`} />
                                    <span>
                                        <span className="block">{model.label}</span>
                                        {model.description && <span className={`mt-0.5 block text-xs ${selected ? 'text-ink-2' : 'text-ink-3'}`}>{model.description}</span>}
                                    </span>
                                </button>
                            )
                        })}
                    </div>

                    {settings.efforts.length > 0 && (
                        <div className="mt-1 border-t border-line px-1 pt-2 pb-1">
                            <div className="px-1 pb-1.5 text-xs text-ink-3">Reasoning effort</div>
                            <div className="flex flex-wrap gap-0.5">
                                {settings.efforts.map((effort) => {
                                    const selected = effort.id === settings.effortId
                                    return (
                                        <button
                                            key={effort.id}
                                            type="button"
                                            role="menuitemradio"
                                            aria-checked={selected}
                                            title={effort.description}
                                            onClick={() => !selected && onChangeEffort(effort.id)}
                                            className={`min-h-7 flex-auto rounded-lg px-1 text-center text-xs focus-visible:-outline-offset-2 ${selected ? 'bg-ink text-on-ink' : 'text-ink-2 hover:bg-hover'}`}
                                        >
                                            {effort.label}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                    )}
                    {running && <div className="mt-1 border-t border-line px-2 py-2 text-xs text-ink-3">Takes effect from the next turn. The current turn is not affected.</div>}
                </div>
            )}
        </div>
    )
}
