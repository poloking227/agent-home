import type { ChatItem } from '../chat/chatState'
import { CheckCircleIcon, CircleIcon, SpinnerIcon, XCircleIcon } from './icons'

type ToolCallRowProps = { item: Extract<ChatItem, { kind: 'tool' }> }

/** 一次工具调用：状态图标 + 命令。同一个 toolCallId 的新事件到来时，这一行会原地变化 */
export function ToolCallRow({ item }: ToolCallRowProps) {
    return (
        <div className="flex items-center gap-2 text-xs text-black/55 dark:text-white/55">
            <StatusIcon status={item.status} />
            <span className="truncate font-mono select-text">{item.title}</span>
        </div>
    )
}

function StatusIcon({ status }: { status: ToolCallRowProps['item']['status'] }) {
    switch (status) {
        case 'pending':
            return <CircleIcon className="size-3.5 shrink-0 text-black/30 dark:text-white/30" />
        case 'in_progress':
            return <SpinnerIcon className="size-3.5 shrink-0 text-accent" />
        case 'completed':
            return <CheckCircleIcon className="size-3.5 shrink-0 text-green-600 dark:text-green-500" />
        case 'failed':
            return <XCircleIcon className="size-3.5 shrink-0 text-red-500" />
    }
}
