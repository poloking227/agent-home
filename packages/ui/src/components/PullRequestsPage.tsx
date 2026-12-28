import type { ProjectPullRequests, PullRequestInfo } from '@agent-home/core'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { formatDate, formatDateTime } from '../memory/memoryEdit'
import { count, describeChecks, describeHidden, describeReviews, listOpen, nameOf } from '../pulls/pullRequestView'
import { EmptyState } from './EmptyState'
import { SpinnerIcon } from './icons'
import { PullRequestPane, type Merging, type PaneItem } from './PullRequestPane'
import { PullRequestSetup } from './PullRequestSetup'
import { OldNote, PullRequestIcon, ReadTime, StatusText } from './PullRequestStatus'

type PullRequestsPageProps = {
    projectName: string
    /** 还没读出上次存着的时没有，通常只有几十毫秒 */
    data: ProjectPullRequests | undefined
    /** 正在读，用户等着看结果 */
    busy: boolean
    onRefresh: () => void
    /** 右边点开的是哪一个 */
    opened: string | null
    onOpen: (key: string | null) => void
    /** 右边那一栏里要用的：做过它的会话，和交给谁去修 */
    itemOf: (pr: PullRequestInfo) => PaneItem
    merging: Merging
}

/** 别人开的先列这么多个 */
const OTHERS_SHOWN = 10

/** 项目里还开着的 PR，和它们的检查、审查。点一个，在右边打开 */
export function PullRequestsPage({ projectName, data, busy, onRefresh, opened, onOpen, itemOf, merging }: PullRequestsPageProps) {
    const isSetup = data?.problem === 'no-gh' || data?.problem === 'signed-out'
    const isReady = data?.onGithub === true && data.listedAt !== undefined && !isSetup
    const shown = data?.items.find(({ key }) => key === opened)
    const isOpen = shown !== undefined
    /** 从哪一行点开的，关掉以后焦点回到那里。窗口窄时，关掉以后列表才重新显示出来 */
    const openerRef = useRef<Element | null>(null)
    useEffect(() => {
        if (isOpen) return
        if (openerRef.current instanceof HTMLElement) openerRef.current.focus({ preventScroll: true })
        openerRef.current = null
    }, [isOpen])

    function open(key: string | null) {
        if (key !== null) openerRef.current = document.activeElement
        onOpen(key)
    }

    return (
        <>
            <main className={`flex min-w-0 flex-1 flex-col ${shown ? 'max-[1100px]:hidden' : ''}`}>
                <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
                    <span className="shrink-0 font-medium">Pull requests</span>
                    <span className="min-w-0 truncate text-ink-3">{projectName}</span>
                    {isReady && (
                        <span className="ml-auto flex shrink-0 items-center gap-2">
                            <ReadTime readAt={data.listedAt} old={data.listProblem !== undefined} busy={busy} onRefresh={onRefresh} />
                        </span>
                    )}
                </header>
                <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">{data && <Content data={data} busy={busy} onRefresh={onRefresh} opened={opened} onOpen={open} itemOf={itemOf} />}</div>
            </main>
            {data && shown && <PullRequestPane data={data} items={[itemOf(shown)]} inChat={false} busy={busy} merging={merging} onRefresh={onRefresh} onClose={() => onOpen(null)} />}
        </>
    )
}

function Content({ data, busy, onRefresh, opened, onOpen, itemOf }: Omit<PullRequestsPageProps, 'projectName' | 'data' | 'merging'> & { data: ProjectPullRequests }) {
    const [all, setAll] = useState(false)
    const { mine, others } = listOpen(data)
    if (!data.onGithub) {
        return (
            <Middle>
                <EmptyState title="No repositories on GitHub">Pull requests from other sites cannot be shown here yet. The folders in this project are not in a repository on GitHub.</EmptyState>
            </Middle>
        )
    }
    if (data.problem === 'no-gh' || data.problem === 'signed-out' || (data.listedAt === undefined && !busy)) {
        return (
            <Middle>
                <PullRequestSetup problem={data.problem ?? 'failed'} onRetry={onRefresh} />
            </Middle>
        )
    }
    if (data.listedAt === undefined) {
        return (
            <div className="mx-auto flex max-w-180 items-center gap-2 pt-7 text-control text-ink-3">
                <SpinnerIcon />
                Reading pull requests from GitHub
            </div>
        )
    }
    const isOld = data.listProblem !== undefined
    if (mine.length + others.length + data.hidden.length === 0 && !isOld) {
        return (
            <Middle>
                <EmptyState title="No open pull requests">When you create one from a chat, its checks and reviews show up here. So do the ones other people open.</EmptyState>
            </Middle>
        )
    }
    const shown = all ? others : others.slice(0, OTHERS_SHOWN)
    const rows = (prs: PullRequestInfo[]) => (
        <div className="@container overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t">
            {prs.map((pr) => (
                <Row key={pr.key} pr={pr} name={nameOf(pr, data)} selected={pr.key === opened} onOpen={() => onOpen(pr.key === opened ? null : pr.key)} chat={itemOf(pr).chats[0]} />
            ))}
        </div>
    )
    return (
        <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
            <p className="text-ink-2">Open pull requests in this project’s repositories on GitHub, with their checks and reviews.</p>
            {isOld && (
                <div role="status" className="rounded-xl border border-line px-3.5 py-2.5 text-control text-ink-2">
                    <OldNote readAt={data.listedAt} onRetry={onRefresh} />
                </div>
            )}
            {mine.length + others.length === 0 && !isOld && <p className="text-control text-ink-2">No open pull requests.</p>}
            {mine.length > 0 && <Group title="Opened by you">{rows(mine)}</Group>}
            {others.length > 0 && (
                <Group title="Opened by others">
                    {rows(shown)}
                    {shown.length < others.length && (
                        <button type="button" onClick={() => setAll(true)} className="flex h-8 items-center self-start rounded-lg px-2.5 text-control text-ink-2 hover:bg-hover">
                            Show {others.length - shown.length} more
                        </button>
                    )}
                </Group>
            )}
            {(data.more.length > 0 || data.hidden.length > 0) && (
                <div className="flex flex-col gap-1 px-3.5 text-control text-ink-3">
                    {data.more.map(({ repository, count: rest }) => (
                        <p key={repository}>
                            {repository} has {count(rest, 'more open pull request')}.{' '}
                            <a href={`https://github.com/${repository}/pulls`} target="_blank" rel="noreferrer" className="text-link hover:underline">
                                See all on GitHub
                            </a>
                        </p>
                    ))}
                    {data.hidden.map((item) => (
                        <p key={`${item.repo} ${item.why}`}>{describeHidden(item)}</p>
                    ))}
                </div>
            )}
        </div>
    )
}

/** 占满一整页，内容放在正中 */
function Middle({ children }: { children: ReactNode }) {
    return <div className="flex min-h-full flex-col">{children}</div>
}

function Group({ title, children }: { title: string; children: ReactNode }) {
    return (
        <div className="flex flex-col gap-2">
            <p className="px-3.5 text-xs text-ink-3">{title}</p>
            {children}
        </div>
    )
}

type RowProps = {
    pr: PullRequestInfo
    /** 编号，前面可能有仓库 */
    name: string
    selected: boolean
    onOpen: () => void
    /** 最近聊过的、做过它的会话 */
    chat?: PaneItem['chats'][number]
}

/** 列表里的一个：上面是标题，下面是检查、审查这些，放不下就换行，不能藏起来 */
function Row({ pr, name, selected, onOpen, chat }: RowProps) {
    const checks = describeChecks(pr)
    const reviews = describeReviews(pr)
    // 选中的底色更深，提示的颜色在上面看不清
    const quiet = selected ? 'text-ink-2' : 'text-ink-3'
    return (
        <div className="relative">
            <button
                type="button"
                aria-expanded={selected}
                onClick={onOpen}
                className={`flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors duration-150 focus-visible:rounded-xl focus-visible:-outline-offset-2 ${selected ? 'bg-selected' : 'hover:bg-hover'}`}
            >
                <PullRequestIcon pr={pr} className="mt-0.5 size-4" />
                <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-4">
                        <span title={pr.title} className="min-w-0 flex-1 truncate">
                            {pr.title}
                        </span>
                        <span title={`Last updated ${formatDateTime(pr.updatedAt)}`} className={`shrink-0 text-xs ${quiet}`}>
                            {formatDate(pr.updatedAt)}
                        </span>
                    </span>
                    <span className={`mt-0.5 flex flex-wrap gap-x-3 text-control text-ink-2 ${chat ? 'pr-21 @max-[400px]:pr-0' : ''}`}>
                        <span className={quiet}>
                            {name}
                            {pr.by !== undefined && ` by ${pr.by}`}
                        </span>
                        {pr.draft && <span className={quiet}>Draft</span>}
                        {checks ? <StatusText status={checks} /> : <span className={quiet}>No checks</span>}
                        {reviews && <StatusText status={reviews} />}
                        {pr.unresolved > 0 && <span>{count(pr.unresolved, 'unresolved comment')}</span>}
                        {pr.conflict && <StatusText status={{ text: `Conflicts with ${pr.into}`, tone: 'bad', icon: 'x' }} />}
                    </span>
                </span>
            </button>
            {chat && (
                // 右边打开时列表很窄。那一栏里也能去会话，所以先让出来
                <button type="button" title={`${chat.bot.name}: ${chat.title}`} onClick={chat.onOpen} className="absolute right-1.5 bottom-2 rounded-md px-2 py-1 text-xs text-ink-2 transition-colors duration-150 hover:bg-hover @max-[400px]:hidden">
                    Open chat
                </button>
            )}
        </div>
    )
}
