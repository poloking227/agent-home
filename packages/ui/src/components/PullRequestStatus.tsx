import type { PullRequestInfo } from '@agent-home/core'
import { describeStatus, formatReadAt, type Status, type Tone } from '../pulls/pullRequestView'
import { CheckIcon, PullClosedIcon, PullConflictIcon, PullDraftIcon, PullIcon, PullMergedIcon, RefreshIcon, SpinnerIcon, XIcon } from './icons'

/** 看 PR 的几个地方共用的小部件 */

export const TONE: Record<Tone, string> = { bad: 'text-bad', warn: 'text-warn', ok: 'text-ok', 'ink-2': 'text-ink-2', 'ink-3': 'text-ink-3' }
const STATUS_ICON = { x: XIcon, check: CheckIcon, spinner: SpinnerIcon }

/** 一句话的状态，比如 Checks failed。plain 是说不准现在怎样，不用颜色 */
export function StatusText({ status: { text, tone, icon }, plain = false }: { status: Status; plain?: boolean }) {
    const Icon = icon && STATUS_ICON[icon]
    return (
        <span className={`inline-flex items-center gap-1 ${plain ? 'text-ink-3' : TONE[tone]}`}>
            {Icon && <Icon className="size-3.5 shrink-0" />}
            {text}
        </span>
    )
}

/** 形状说它是哪一种，颜色跟着最要紧的那个状态。旁边一定要有字 */
export function PullRequestIcon({ pr, plain = false, className = 'size-4' }: { pr: PullRequestInfo; plain?: boolean; className?: string }) {
    const Icon = pr.state === 'merged' ? PullMergedIcon : pr.state === 'closed' ? PullClosedIcon : pr.conflict ? PullConflictIcon : pr.draft ? PullDraftIcon : PullIcon
    return <Icon className={`shrink-0 ${className} ${plain ? 'text-ink-3' : TONE[describeStatus(pr).tone]}`} />
}

type ReadTimeProps = {
    /** 什么时候读的，还没读到过时没有 */
    readAt?: number
    /** 现在读不到新的，这是以前的 */
    old: boolean
    busy: boolean
    onRefresh: () => void
}

/** 什么时候读的，和重新读的按钮。列表和右边那一栏的顶上都有 */
export function ReadTime({ readAt, old, busy, onRefresh }: ReadTimeProps) {
    return (
        <>
            <span className="shrink-0 text-xs text-ink-3">{busy ? 'Updating' : readAt === undefined ? '' : `${old ? 'Read at' : 'Updated'} ${formatReadAt(readAt)}`}</span>
            <button
                type="button"
                title="Update now"
                aria-label="Update now"
                aria-disabled={busy}
                onClick={() => {
                    if (!busy) onRefresh()
                }}
                className="flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-hover"
            >
                {busy ? <SpinnerIcon className="size-3.5" /> : <RefreshIcon className="size-3.5" />}
            </button>
        </>
    )
}

/** 读不到新的时，写明现在看到的是什么时候的 */
export function OldNote({ readAt, onRetry }: { readAt: number; onRetry: () => void }) {
    return (
        <>
            GitHub could not be reached, so this may be out of date. It was read at {formatReadAt(readAt)}.{' '}
            <button type="button" onClick={onRetry} className="rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover">
                Try again
            </button>
        </>
    )
}
