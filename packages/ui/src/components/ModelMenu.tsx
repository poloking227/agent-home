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

/** 当前模型和推理强度的名字，比如 "6.3 Astra · High" */
export function modelLabel(settings: ModelSettings): string {
    const model = settings.models.find((item) => item.id === settings.modelId)?.label ?? settings.modelId
    const effort = settings.efforts.find((item) => item.id === settings.effortId)?.label
    return effort ? `${model} · ${effort}` : model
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
                className="flex h-7 max-w-full items-center rounded-full px-2 text-xs text-black/55 hover:bg-black/5 dark:text-white/55 dark:hover:bg-white/10"
            >
                <span className="truncate">{modelLabel(settings)}</span>
            </button>

            {open && (
                <div
                    role="menu"
                    className="absolute bottom-full left-0 mb-3 flex max-h-[60vh] w-80 flex-col rounded-xl border border-black/10 bg-white p-1 shadow-lg shadow-black/15 dark:border-white/10 dark:bg-neutral-800 dark:shadow-black/50"
                >
                    <div className="px-2 pt-1 pb-0.5 text-[11px] font-semibold text-black/45 dark:text-white/45">Model</div>
                    {/* 模型可能很多，只让这一段滚动，下面的推理强度始终看得到 */}
                    <div className="min-h-0 overflow-y-auto">
                        {settings.models.map((model) => (
                            <button
                                key={model.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={model.id === settings.modelId}
                                onClick={() => model.id !== settings.modelId && onChangeModel(model.id)}
                                className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"
                            >
                                {/* 没选中的也占着位置，文字才能对齐 */}
                                <CheckIcon className={`mt-0.5 size-3.5 shrink-0 text-accent ${model.id === settings.modelId ? '' : 'invisible'}`} />
                                <span>
                                    <span className="block font-medium">{model.label}</span>
                                    {model.description && <span className="block text-xs text-black/50 dark:text-white/50">{model.description}</span>}
                                </span>
                            </button>
                        ))}
                    </div>

                    {settings.efforts.length > 0 && (
                        <div className="mt-1 border-t border-black/10 px-2 pt-2 pb-1.5 dark:border-white/10">
                            <div className="mb-1.5 text-[11px] font-semibold text-black/45 dark:text-white/45">Reasoning effort</div>
                            <div className="flex flex-wrap gap-1">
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
                                            className={`rounded-full px-2.5 py-0.5 text-xs ${selected ? 'bg-accent text-white' : 'bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15'}`}
                                        >
                                            {effort.label}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                    )}
                    {running && (
                        <div className="mt-1 border-t border-black/10 px-2 py-1.5 text-xs text-black/50 dark:border-white/10 dark:text-white/50">
                            Takes effect from the next turn. The current turn is not affected.
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}
