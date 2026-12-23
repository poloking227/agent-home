import type { PermissionOption } from '@agent-home/core'
import type { ChatItem } from '../chat/chatState'
import { ShieldIcon } from './icons'

type PermissionCardProps = {
    item: Extract<ChatItem, { kind: 'permission' }>
    /** 这一轮对话是否还在进行；已经结束（比如用户点了停止）时，没选过的卡片不能再点 */
    active: boolean
    onChoose: (option: PermissionOption) => void
}

/**
 * 权限请求卡片。按钮来自 agent 给的 options，有几个就画几个。
 * 用户选过之后，按钮换成一行"You chose: …"，卡片留在聊天记录里。
 */
export function PermissionCard({ item, active, onChoose }: PermissionCardProps) {
    const chosen = item.options.find((option) => option.id === item.chosenOptionId)
    // 第一个"允许"类选项作为主按钮（强调色）
    const primaryId = item.options.find((option) => option.kind.startsWith('allow'))?.id

    return (
        <div className="rounded-2xl border border-black/10 bg-black/[0.03] p-3.5 dark:border-white/10 dark:bg-white/5">
            <div className="mb-2 flex items-center gap-1.5 font-semibold">
                <ShieldIcon className="size-4 text-orange-500" />
                Approval needed
            </div>
            <div className="mb-3 rounded-lg bg-black/5 px-2.5 py-1.5 font-mono text-xs select-text dark:bg-white/10">{item.title}</div>

            {chosen ? (
                <div className="text-xs text-black/50 dark:text-white/50">You chose: {chosen.label}</div>
            ) : !active ? (
                <div className="text-xs text-black/50 dark:text-white/50">The turn ended before you chose</div>
            ) : (
                // flex-row-reverse：第一个选项排在最右边，符合 macOS 主按钮靠右的习惯
                <div className="flex flex-row-reverse flex-wrap gap-2">
                    {item.options.map((option) => (
                        <button key={option.id} type="button" onClick={() => onChoose(option)} className={buttonClass(option, option.id === primaryId)}>
                            {option.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}

function buttonClass(option: PermissionOption, primary: boolean): string {
    const base = 'rounded-full px-3.5 py-1 text-[13px]'
    if (primary) return `${base} bg-accent text-white hover:brightness-110`
    if (option.kind.startsWith('reject')) return `${base} bg-black/5 text-red-500 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15`
    return `${base} bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15`
}
