import type { PermissionOption } from '@agent-home/core'
import type { ChatItem } from '../chat/chatState'
import { ShieldIcon } from './icons'

type PermissionCardProps = {
    item: Extract<ChatItem, { kind: 'permission' }>
    agentName: string
    onChoose: (option: PermissionOption) => void
}

/**
 * 权限请求卡片。按钮来自 agent 给的 options，有几个就画几个，文字也用 agent 给的。
 * 用户选过、或者请求作废之后，缩成一行留在聊天记录里：它不再需要处理，不能还那么显眼。
 */
export function PermissionCard({ item, agentName, onChoose }: PermissionCardProps) {
    const chosen = item.options.find((option) => option.id === item.chosenOptionId)

    if (chosen || item.expired) {
        return (
            <div className="flex min-h-9 items-center gap-2.5 rounded-xl border border-line px-3.5 py-1.5 text-[13px] text-ink-3">
                <ShieldIcon className="size-4 shrink-0" />
                <span title={item.title} className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-ink-2 select-text">
                    {item.title}
                </span>
                <span title={chosen?.label} className="max-w-1/2 shrink-0 truncate">
                    {chosen ? `You chose: ${chosen.label}` : 'The turn ended before you chose'}
                </span>
            </div>
        )
    }

    // 第一个"允许"类选项作为主按钮
    const primaryId = item.options.find((option) => option.kind.startsWith('allow'))?.id
    return (
        <div className="rounded-xl border border-line p-4">
            <div className="flex items-center gap-2">
                {/* 橙色只用在"等用户处理"的地方 */}
                <span className="size-[7px] shrink-0 rounded-full bg-warn" />
                {agentName} needs your approval
            </div>
            <div className="mt-2.5 mb-3.5 max-h-40 overflow-y-auto rounded-lg bg-card px-3 py-2 font-mono text-[12.5px] wrap-anywhere whitespace-pre-wrap select-text">{item.title}</div>
            <div className="flex flex-wrap gap-2">
                {item.options.map((option) => (
                    <button
                        key={option.id}
                        type="button"
                        onClick={() => onChoose(option)}
                        className={`min-h-8 max-w-full rounded-lg border px-3.5 py-1.5 text-left text-[13px] wrap-anywhere transition-colors duration-150 ${
                            option.id === primaryId ? 'border-transparent bg-ink text-on-ink hover:bg-ink/85' : 'border-line hover:bg-hover'
                        }`}
                    >
                        {option.label}
                    </button>
                ))}
            </div>
        </div>
    )
}
