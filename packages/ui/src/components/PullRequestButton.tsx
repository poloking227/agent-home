import type { PullRequestInfo } from '@agent-home/core'
import { describeStatus, mostUrgent } from '../pulls/pullRequestView'
import { PullRequestIcon, StatusText } from './PullRequestStatus'

type PullRequestButtonProps = {
    /** 会话的 PR，还开着的在前。没有的话什么都不显示 */
    prs: PullRequestInfo[]
    /** 右边那一栏开着。那里已经写着状态了，这里只留编号 */
    open: boolean
    /** 现在读不到新的，这是以前的 */
    old: boolean
    onToggle: () => void
}

/** 聊天顶栏右边的入口。有几个时写几个，状态写最要紧的那个的；都合并了的写最近的那个 */
export function PullRequestButton({ prs, open, old, onToggle }: PullRequestButtonProps) {
    const live = prs.filter(({ state }) => !state)
    const shown = live.length > 0 ? live : prs.slice(0, 1)
    const urgent = mostUrgent(shown)
    if (!urgent) return null
    return (
        <button
            type="button"
            aria-expanded={open}
            title={open ? 'Close' : 'Show checks and reviews'}
            onClick={onToggle}
            className={`ml-auto flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line px-2.5 text-control transition-colors duration-150 [-webkit-app-region:no-drag] ${open ? 'bg-selected' : 'hover:bg-hover'}`}
        >
            <PullRequestIcon pr={urgent} plain={old} className="size-3.5" />
            {shown.length > 1 ? `${shown.length} PRs` : `PR ${urgent.number}`}
            {!open && (
                <>
                    <span className="text-ink-3">·</span>
                    <StatusText status={describeStatus(urgent)} plain={old} />
                </>
            )}
        </button>
    )
}
