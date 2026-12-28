import type { ReactNode } from 'react'
import type { Status } from '../pulls/pullRequestView'
import { TONE } from './PullRequestStatus'

/** 右边那一栏里，每一部分共用的样子 */

export const ROW = 'flex min-h-9 w-full items-center gap-2.5 px-3.5 py-1.5 text-left text-control transition-colors duration-150 focus-visible:rounded-xl focus-visible:-outline-offset-2'
export const BUTTON = 'min-h-8 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 enabled:hover:bg-hover disabled:text-ink-3'

/** 小标题、一句话和按钮，下面是一行行的。没有内容时没有下面的框 */
export function Part({ title, status, action, children }: { title: string; status: Status; action?: ReactNode; children?: ReactNode }) {
    const isEmpty = Array.isArray(children) ? children.flat().every((child) => !child) : !children
    return (
        <section>
            <header className={`flex min-h-8 items-center gap-2.5 ${isEmpty ? '' : 'mb-1.5'}`}>
                <h3 className="shrink-0 font-medium">{title}</h3>
                <span className={`truncate text-control ${TONE[status.tone]}`}>{status.text}</span>
                {action}
            </header>
            {!isEmpty && <div className="overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t">{children}</div>}
        </section>
    )
}
