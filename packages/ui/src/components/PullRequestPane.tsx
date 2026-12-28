import type { Bot, MergeDraft, ProjectPullRequests, PullRequestFix, PullRequestInfo, PullRequestReview } from '@agent-home/core'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { folderName } from '../bridge'
import { formatDate } from '../memory/memoryEdit'
import { describeLeftOut, describeMerge, type MergeProgress } from '../pulls/pullRequestMerge'
import { count, describeCheck, describeReviews, describeStatus, groupChecks, hasTrouble, nameOf, type Tone } from '../pulls/pullRequestView'
import { BotAvatar } from './BotAvatar'
import { CheckIcon, ChevronRightIcon, CircleIcon, OutIcon, SpinnerIcon, XIcon } from './icons'
import { MergeDialog } from './MergeDialog'
import { FolderPart, usePullRequestFolder } from './PullRequestFolder'
import { BUTTON, Part, ROW } from './PullRequestPart'
import { PullRequestSetup } from './PullRequestSetup'
import { OldNote, PullRequestIcon, ReadTime, StatusText, TONE } from './PullRequestStatus'

/** 做过一个 PR 的会话，点了就过去 */
export type PullChat = { id: string; title: string; bot: Pick<Bot, 'name' | 'icon'>; onOpen: () => void }

/** 右边那一栏里的一个 PR */
export type PaneItem = {
    pr: PullRequestInfo
    /** 交给哪个 bot 去修，busy 是它正在干活，wait 是要等别的会话做完，这两种都不能点。没有对应的会话，或者不是用户自己开的，就没有 */
    fixer?: { name: string; busy: boolean; wait: boolean; onFix: (what: PullRequestFix['what']) => void }
    /** 标题下面的话，比如改好了还没推上去 */
    notes: string[]
    chats: PullChat[]
    /** 这个会话改了还没提交的文件，和提交了没推送的。没有就去看这台电脑上的文件夹 */
    left?: { files: number; commits: number }
    /** 变了就重新看这台电脑上的文件夹，比如 bot 做完了一轮，或者又提交了 */
    watch?: string
    /** 在这里点了合并；看着的时候合并好了，不管是谁合的；folder 离开了旧分支 */
    onMerging?: () => void
    onMerged?: () => void
    onLeft?: (folder: string) => void
}

/** 合并要用的，整个 App 一份，见 usePullRequests */
export type Merging = {
    projectId: string
    progress: ReadonlyMap<string, MergeProgress>
    /** 返回合好了没有 */
    onMerge: (draft: MergeDraft) => Promise<boolean>
    /** 不知道合了没有，再问一次 */
    onCheck: (key: string) => Promise<void>
    /** 用户看到没合成的原因了 */
    onForget: (key: string) => void
}

type PullRequestPaneProps = {
    data: ProjectPullRequests
    /** 至少一个 */
    items: PaneItem[]
    /** 就在一个会话里：下面只列别的会话 */
    inChat: boolean
    /** 有几个时，先展开哪一个。没有就是第一个 */
    expand?: string
    busy: boolean
    merging: Merging
    onRefresh: () => void
    onClose: () => void
}

/** 右边的一栏，和看改动的是同一个位置。项目的列表里点开的只有一个；会话里是它的全部 PR，一个接一个 */
export function PullRequestPane({ data, items, inChat, expand, busy, merging, onRefresh, onClose }: PullRequestPaneProps) {
    const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map())
    const closeRef = useRef<HTMLButtonElement>(null)
    const boxRef = useRef<HTMLDivElement>(null)
    const only = items.length === 1 ? items[0]?.pr : undefined
    const live = items.filter(({ pr }) => !pr.state)
    const readAt = Math.min(...(live.length > 0 ? live : items).map(({ pr }) => pr.readAt))
    const old = data.problem !== undefined

    // 窗口窄时左边被盖住了，点的那个按钮也看不到了，焦点要放到这边来
    useEffect(() => {
        closeRef.current?.focus({ preventScroll: true })
    }, [])
    // 在列表里换了一个，从头看起。不能直接返回 scrollTo 的结果：它是一个 Promise，React 会把它当成清理的函数来调用
    useEffect(() => {
        boxRef.current?.scrollTo(0, 0)
    }, [only?.key])

    const isOpen = ({ key, state }: PullRequestInfo, index: number): boolean => opened.get(key) ?? (expand === undefined ? index === 0 && !state : key === expand)

    return (
        <aside aria-label="Pull requests" className="flex w-[calc((100vw-264px)*0.56)] shrink-0 flex-col border-l border-line max-[1100px]:w-auto max-[1100px]:min-w-0 max-[1100px]:flex-1 max-[1100px]:border-l-0">
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line pr-3.5 pl-5 [-webkit-app-region:drag]">
                {only ? (
                    <>
                        <PullRequestIcon pr={only} plain={old} />
                        <span className="min-w-0 truncate font-medium">{data.several ? nameOf(only, data) : `Pull request #${only.number}`}</span>
                        <span className="shrink-0 text-control">
                            <StatusText status={describeStatus(only)} plain={old} />
                        </span>
                    </>
                ) : (
                    <span className="shrink-0 font-medium">{items.length} pull requests</span>
                )}
                <span className="flex-1" />
                <ReadTime readAt={readAt} old={old} busy={busy} onRefresh={onRefresh} />
                <button
                    ref={closeRef}
                    type="button"
                    title="Close"
                    aria-label="Close"
                    onClick={onClose}
                    className="flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-hover"
                >
                    <XIcon className="size-3.5" />
                </button>
            </header>
            {data.problem === 'failed' && (
                <p role="status" className="border-b border-line px-5 py-2 text-control text-ink-3">
                    <OldNote readAt={readAt} onRetry={onRefresh} />
                </p>
            )}
            <div ref={boxRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                {data.problem === 'no-gh' || data.problem === 'signed-out' ? (
                    <PullRequestSetup problem={data.problem} onRetry={onRefresh} />
                ) : (
                    items.map((item, index) =>
                        only ? (
                            <Details key={item.pr.key} {...item} inChat={inChat} unread={old} merging={merging} titled />
                        ) : (
                            <section key={item.pr.key} className={isOpen(item.pr, index) ? 'border-b border-line' : ''}>
                                <button
                                    type="button"
                                    aria-expanded={isOpen(item.pr, index)}
                                    onClick={() => setOpened((prev) => new Map(prev).set(item.pr.key, !isOpen(item.pr, index)))}
                                    className="sticky top-0 z-1 flex w-full items-center gap-2 border-b border-line bg-card px-3.5 py-2 text-left text-control text-ink-3 focus-visible:-outline-offset-2"
                                >
                                    <ChevronRightIcon className={`size-3.5 shrink-0 ${isOpen(item.pr, index) ? 'rotate-90' : ''}`} />
                                    <PullRequestIcon pr={item.pr} plain={old} className="size-3.5" />
                                    <span className="shrink-0">{nameOf(item.pr, data)}</span>
                                    <span title={item.pr.title} className="truncate text-ink">
                                        {item.pr.title}
                                    </span>
                                    <span className="ml-auto shrink-0 text-xs">
                                        <StatusText status={describeStatus(item.pr)} plain={old} />
                                    </span>
                                </button>
                                {isOpen(item.pr, index) && <Details {...item} inChat={inChat} unread={old} merging={merging} onAsk={() => setOpened((prev) => new Map(prev).set(item.pr.key, true))} />}
                            </section>
                        ),
                    )
                )}
            </div>
        </aside>
    )
}

type DetailsProps = PaneItem & { inChat: boolean; unread: boolean; merging: Merging; titled?: boolean; /** 点了 Merge。有几个时，合并以后也要留着展开的样子 */ onAsk?: () => void }

/** 一个 PR 的全部内容。有几个时标题已经写在上面了，titled 是没有写。unread 是现在读不到新的 */
function Details({ pr, fixer, notes, chats, left, watch = '', onMerging, onMerged, onLeft, inChat, unread, merging, titled = false, onAsk }: DetailsProps) {
    const { projectId, progress: all, onMerge, onCheck, onForget } = merging
    const progress = all.get(pr.key) ?? {}
    const [asking, setAsking] = useState(false)
    const boxRef = useRef<HTMLDivElement>(null)
    // 还开着的，只有在项目的列表里才要看文件夹，会话里已经知道了；合并了的看它能不能离开旧分支
    const { folder, reload } = usePullRequestFolder(projectId, pr, !pr.fork && (pr.state === 'merged' ? !pr.lasting : !pr.state && left === undefined && pr.by === undefined), `${watch} ${fixer?.busy}`)
    const missing = left ?? { files: folder?.files ?? 0, commits: folder?.own ?? 0 }
    const merge = describeMerge(pr, { old: unread, missing: missing.files + missing.commits > 0, progress })
    const isAsking = asking && !pr.state

    // 看着它从开着变成合并了
    const wasOpenRef = useRef(!pr.state)
    useEffect(() => {
        if (wasOpenRef.current && pr.state === 'merged') onMerged?.()
        wasOpenRef.current = !pr.state
    }, [pr.state])

    // 合好了，或者别人合了、关掉了：窗口自己关掉。按钮也没有了，焦点放到这一部分上
    useEffect(() => {
        if (!asking || !pr.state) return
        setAsking(false)
        boxRef.current?.focus({ preventScroll: true })
    }, [asking, pr.state])

    const { title, url, branch, into, state, conflict, draft, by, closedBy, closedAt, createdAt } = pr
    const who = (name: string | undefined): string => (name === undefined || name === '' ? 'you' : name)
    const fix = (what: PullRequestFix['what']) =>
        fixer &&
        !state && (
            <button type="button" disabled={fixer.busy || fixer.wait} onClick={() => fixer.onFix(what)} className={`ml-auto max-w-3/5 shrink-0 truncate ${BUTTON}`}>
                Ask {fixer.name} to fix
            </button>
        )
    const says = [
        ...(fixer?.busy && hasTrouble(pr) ? [`${fixer.name} is working. You can ask it to fix things here when it finishes.`] : []),
        ...notes,
        ...(progress.kept && state ? [`${branch} is still on GitHub, because it could not be deleted. You can delete it there.`] : []),
    ]
    return (
        <div ref={boxRef} tabIndex={-1} className="flex flex-col gap-5 px-5 pt-5 pb-7 outline-none">
            <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1">
                    {titled && <h2 className="mb-1 text-base font-medium wrap-anywhere select-text">{title}</h2>}
                    <p className="text-control wrap-anywhere text-ink-3 select-text">
                        {state
                            ? `${state === 'merged' ? `Merged into ${into}` : 'Closed without merging'}${closedBy === undefined ? '' : ` by ${who(closedBy)}`}${closedAt === undefined ? '' : ` on ${formatDate(closedAt)}`}`
                            : `${branch} into ${into}${conflict === false ? ', no conflicts' : ''}`}
                    </p>
                    <p className="text-control text-ink-3">
                        {draft && !state ? 'Draft opened' : 'Opened'} by {who(by)} on {formatDate(createdAt)}
                    </p>
                </div>
                <a href={url} target="_blank" rel="noreferrer" title="Opens GitHub in your browser" className="flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 hover:bg-hover">
                    Open on GitHub
                    <OutIcon className="size-3.5 text-ink-3" />
                </a>
            </div>
            {says.map((text) => (
                <p key={text} role="status" className="text-control text-ink-2">
                    {text}
                </p>
            ))}
            {state === 'merged' && !pr.lasting && <FolderPart projectId={projectId} pr={pr} folder={folder} onReload={reload} onLeft={(target) => onLeft?.(target)} />}
            {!state && (
                <>
                    {/* 放在最上面，不用翻过检查和评论才找得到。都好了，按钮才是黑色的 */}
                    <Part
                        title="Merge"
                        status={merge}
                        action={
                            <button
                                type="button"
                                disabled={!merge.canMerge}
                                onClick={() => {
                                    onAsk?.()
                                    setAsking(true)
                                }}
                                className={`ml-auto shrink-0 ${merge.isReady ? 'min-h-8 rounded-lg border border-transparent bg-ink px-3.5 text-control text-on-ink transition-colors duration-150 hover:bg-ink/85' : BUTTON}`}
                            >
                                Merge
                            </button>
                        }
                    >
                        {merge.more !== undefined && <div className={`${ROW} text-ink-2`}>{merge.more}</div>}
                    </Part>
                    {conflict && (
                        <Part title="Conflicts" status={{ text: `with ${into}`, tone: 'bad' }} action={fix('conflicts')}>
                            <div className={`${ROW} text-ink-2`}>GitHub cannot merge this until the conflicts are resolved.</div>
                        </Part>
                    )}
                    <Checks pr={pr} action={pr.checks.some(({ result }) => result === 'failed') && fix('checks')} />
                    {/* 有没解决的评论时按钮在评论那里，不重复 */}
                    <Reviews pr={pr} action={pr.unresolved === 0 && pr.reviews.some(({ said }) => said === 'changes') && fix('comments')} />
                    {pr.unresolved > 0 && <Comments pr={pr} unread={unread} action={fix('comments')} />}
                </>
            )}
            {(chats.length > 0 || !inChat) && (
                <Part title={inChat ? 'Other chats' : 'Chats'} status={{ text: chats.length === 0 ? 'No chat in this project worked on it' : inChat ? 'Also worked on this pull request' : '', tone: 'ink-3' }}>
                    {chats.map(({ id, title, bot, onOpen }) => (
                        <button key={id} type="button" onClick={onOpen} className={`${ROW} hover:bg-hover`}>
                            <BotAvatar icon={bot.icon} />
                            <span className="truncate">{title}</span>
                            <span className="ml-auto shrink-0 text-xs text-ink-3">{bot.name}</span>
                        </button>
                    ))}
                </Part>
            )}
            {isAsking && (
                <MergeDialog
                    pr={pr}
                    progress={progress}
                    left={describeLeftOut({ ...missing, where: left || !folder ? 'changed in this chat' : `in ${folderName(folder.folder)}`, busy: fixer?.busy ? fixer.name : undefined })}
                    onMerge={(draft) => {
                        onMerging?.()
                        return onMerge(draft)
                    }}
                    onCheck={() => onCheck(pr.key)}
                    onClose={() => {
                        setAsking(false)
                        onForget(pr.key)
                    }}
                />
            )}
        </div>
    )
}

const MORE = 'w-full px-3.5 py-2 text-left text-control text-ink-3 transition-colors duration-150 hover:text-ink focus-visible:-outline-offset-2'
const RESULT_ICON = {
    failed: <XIcon className="size-4 shrink-0 text-bad" />,
    cancelled: <XIcon className="size-4 shrink-0 text-ink-2" />,
    running: <SpinnerIcon className="size-4 shrink-0 text-ink-2" />,
    waiting: <CircleIcon className="size-4 shrink-0 text-ink-3" />,
    passed: <CheckIcon className="size-4 shrink-0 text-ok" />,
    skipped: <CircleIcon className="size-4 shrink-0 text-ink-3" />,
}

function Checks({ pr, action }: { pr: PullRequestInfo; action: ReactNode }) {
    const [all, setAll] = useState(false)
    const { shown, folded, summary } = groupChecks(pr)
    const rows = all ? [...shown, ...folded] : shown
    return (
        <Part title="Checks" status={summary} action={action}>
            {rows.map((check) => (
                <OutRow key={check.name} url={check.url} className={ROW}>
                    {RESULT_ICON[check.result]}
                    <span title={check.name} className="truncate">
                        {check.name}
                    </span>
                    <span className="ml-auto shrink-0 text-xs text-ink-3">{describeCheck(check)}</span>
                </OutRow>
            ))}
            {!all && folded.length > 0 && (
                <button key="more" type="button" onClick={() => setAll(true)} className={MORE}>
                    Show {folded.length} that passed{folded.some(({ result }) => result === 'skipped') && ' or were skipped'}
                </button>
            )}
        </Part>
    )
}

const SAID: Record<PullRequestReview['said'], { text: string; tone: Tone }> = {
    approved: { text: 'Approved', tone: 'ok' },
    changes: { text: 'Requested changes', tone: 'warn' },
    commented: { text: 'Commented', tone: 'ink-3' },
    asked: { text: 'Asked to review', tone: 'ink-3' },
}

function Reviews({ pr, action }: { pr: PullRequestInfo; action: ReactNode }) {
    const status = describeReviews(pr) ?? { text: pr.reviews.length > 0 ? '' : pr.draft ? 'Not ready for review yet' : 'No one has been asked to review it', tone: 'ink-3' as const }
    return (
        <Part title="Reviews" status={status} action={action}>
            {pr.reviews.map(({ who, you, said, text }) => (
                <div key={who} className={`px-3.5 text-control ${text === undefined ? 'flex min-h-9 items-center py-1.5' : 'py-2'}`}>
                    <div className="flex flex-1 items-center gap-2.5">
                        <span className="truncate">{you ? 'You' : who}</span>
                        <span className={`ml-auto shrink-0 text-xs ${TONE[SAID[said].tone]}`}>{SAID[said].text}</span>
                    </div>
                    {text !== undefined && <p className="mt-0.5 line-clamp-3 wrap-anywhere text-ink-2 select-text">{text}</p>}
                </div>
            ))}
        </Part>
    )
}

/** 先列这么多条，其余的点了再展开 */
const COMMENTS_SHOWN = 5

function Comments({ pr: { comments, unresolved }, unread, action }: { pr: PullRequestInfo; unread: boolean; action: ReactNode }) {
    const [all, setAll] = useState(false)
    const shown = all ? comments : comments?.slice(0, COMMENTS_SHOWN)
    const rest = (comments?.length ?? 0) - (shown?.length ?? 0)
    return (
        <Part title="Comments" status={{ text: `${unresolved} unresolved`, tone: 'ink-2' }} action={action}>
            {shown ? (
                shown.map(({ who, path, line, text, url }, index) => (
                    <OutRow key={url ?? index} url={url} className="block w-full px-3.5 py-2 text-left text-control transition-colors duration-150 focus-visible:rounded-xl focus-visible:-outline-offset-2">
                        <span className="flex items-center gap-2.5">
                            <span className="shrink-0">{who}</span>
                            <CommentPlace path={path} line={line} />
                        </span>
                        <span className="mt-0.5 line-clamp-3 wrap-anywhere text-ink-2">{text}</span>
                    </OutRow>
                ))
            ) : (
                <div className={`${ROW} text-ink-3`}>
                    {!unread && <SpinnerIcon className="size-4 shrink-0" />}
                    {unread ? 'What they say could not be read. Try again, or open them on GitHub.' : `Reading ${count(unresolved, 'comment')} from GitHub`}
                </div>
            )}
            {rest > 0 && (
                <button key="more" type="button" onClick={() => setAll(true)} className={MORE}>
                    Show {rest} more
                </button>
            )}
        </Part>
    )
}

/** 放不下时缩短前面的文件夹，和改动的卡片一样 */
function CommentPlace({ path, line }: { path: string; line?: number }) {
    const nameAt = path.lastIndexOf('/') + 1
    return (
        <span title={path} className="ml-auto flex min-w-0 font-mono text-code">
            <span className="truncate text-ink-3">{path.slice(0, nameAt)}</span>
            <span className="max-w-full shrink-0 truncate">
                {path.slice(nameAt)}
                {line !== undefined && `:${line}`}
            </span>
        </span>
    )
}

/** 点了在浏览器里打开。没有网址的只是一行字 */
function OutRow({ url, className, children }: { url?: string; className: string; children: ReactNode }) {
    if (url === undefined) return <div className={className}>{children}</div>
    return (
        <a href={url} target="_blank" rel="noreferrer" title="Opens GitHub in your browser" className={`${className} hover:bg-hover`}>
            {children}
        </a>
    )
}
