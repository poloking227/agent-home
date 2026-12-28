import type { Bot, DiffLine, PermissionMode, PermissionOption, ProjectPullRequests, PullRequestFix, RepositoryState } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AGENTS } from '../agents'
import { folderName } from '../bridge'
import { isWaitingForUser, type ChatItem, type SessionView } from '../chat/chatState'
import { BLOCKED, canCommit, changedInChat, isChangedInChat } from '../chat/repositoryView'
import { useRepositories } from '../chat/useRepositories'
import { describeSent, fixMessage, pullsOfChat, type ChatPull } from '../pulls/pullRequestView'
import { describePlace, mustWait, NARROW_WIDTH } from '../pulls/pullRequestPlace'
import { BotAvatar } from './BotAvatar'
import { ChangesCards, type ChangesItem } from './ChangesCards'
import { ChangesPane } from './ChangesPane'
import { CommitDialog } from './CommitDialog'
import { Composer } from './Composer'
import { EmptyState } from './EmptyState'
import { ErrorText } from './ErrorText'
import { SpinnerIcon } from './icons'
import { Markdown } from './Markdown'
import { PermissionCard } from './PermissionCard'
import { PullRequestButton } from './PullRequestButton'
import { PullRequestDialog } from './PullRequestDialog'
import { PullRequestPane, type Merging, type PullChat } from './PullRequestPane'
import { SavedRows } from './SavedRows'
import { ThoughtBlock } from './ThoughtBlock'
import { ToolCallGroup } from './ToolCallRow'

type ChatViewProps = {
    session: SessionView
    /** 和哪个 bot 聊 */
    bot: Bot
    /** 点了右上角的 Edit bot。自带的 General 不能改，没有这个按钮 */
    onEditBot: () => void
    /** 上次离开时没发出去的文字，和它变化时的通知。只在打开时读一次 */
    initialText: string
    onTextChange: (text: string) => void
    /** fix 是点了按钮让 bot 去修一个 PR */
    onSend: (text: string, fix?: PullRequestFix) => void
    onStop: () => void
    /** 启动失败后再试一次 */
    onRetry: () => void
    /** 会话接不上了，带着没发出去的话换一个新会话 */
    onStartOver: () => void
    /** 聊天记录没读出来，再读一次 */
    onReload: () => void
    onChoosePermission: (requestId: string, option: PermissionOption) => void
    /** 撤销 bot 对记忆的一次修改 */
    onUndoMemory: (changeId: string) => Promise<void>
    /** 把 bot 存的一条记忆挪到另一边：团队的变成自己的，自己的变成团队的 */
    onMoveMemory: (changeId: string) => Promise<void>
    /** 去看 bot 改过的文档，打不开时返回原因 */
    onOpenDoc: (doc: SavedDoc) => Promise<string | undefined>
    /** 某一轮里第 file 个文件具体改了什么，读不出来时抛出错误 */
    onLoadChange: (changeId: string, file: number) => Promise<DiffLine[]>
    /** 撤销一轮里一个仓库的改动，redo 是再改回来 */
    onUndoChanges: (changeId: string, redo: boolean) => Promise<void>
    onChangePermissionMode: (mode: PermissionMode) => void
    onChangeModel: (modelId: string) => void
    onChangeEffort: (effortId: string) => void
    pulls: ChatPulls
}

/** 看这个会话的 PR 要用的 */
export type ChatPulls = {
    /** 还没读出上次存着的时没有 */
    data: ProjectPullRequests | undefined
    busy: boolean
    /** 右边那一栏开着。由 App 记着：从项目的列表里点过来时，一开始就是打开的。expand 是先展开哪一个 */
    open: { expand?: string } | null
    onToggle: (open: boolean) => void
    onRefresh: () => void
    /** 推送完了，或者开好了 PR */
    onPushed: () => void
    /** 别的会话也做过它 */
    otherChats: (key: string) => PullChat[]
    /** 别的会话正在这个文件夹里干活 */
    isTaken: (folder: string) => boolean
    merging: Merging
}

/** 离底部不超过这么多像素，就算用户"在底部"，新内容来了自动跟着滚 */
const NEAR_BOTTOM_PX = 80

/** 右侧聊天区：顶栏 + 聊天记录 + 输入框。还没发过消息时，中间显示的是 bot 的介绍，也就是 bot 的页面。显示的全部内容都来自 props 里的 session */
export function ChatView({ session, bot, onEditBot, initialText, onTextChange, onSend, onStop, onRetry, onStartOver, onReload, onChoosePermission, onUndoMemory, onMoveMemory, onOpenDoc, onLoadChange, onUndoChanges, onChangePermissionMode, onChangeModel, onChangeEffort, pulls }: ChatViewProps) {
    const scrollRef = useRef<HTMLDivElement>(null)
    // 是否跟着新内容滚动。用户往上翻就停下，翻回底部再继续。它不影响显示，所以用 ref 而不是 state
    // bot 的页面要从头看起，职责可能很长，所以一开始不跟；发出消息后下面会改成 true
    const followRef = useRef(!session.draft)
    /** 右边打开着哪一次改动，点的是第几个文件 */
    const [review, setReview] = useState<{ changeId: string; file: number } | null>(null)
    /** 从哪里点开的，关掉以后焦点回到那里 */
    const openerRef = useRef<Element | null>(null)
    const reviewedAt = session.items.findIndex((item) => item.kind === 'changes' && item.id === review?.changeId)
    const reviewed = session.items[reviewedAt]
    const repositories = useRepositories(session)
    /** 正在提交或者开 PR 的是哪个仓库。state 是打开窗口时的样子：之后万一读不出来了，窗口也要留着，填好的才不会丢 */
    const [publishing, setPublishing] = useState<{ kind: 'commit' | 'pull-request'; folder: string; repo?: string; state: RepositoryState } | null>(null)
    /** 第几次点 Commit。要先读一下仓库，读的时候又点了另一个仓库的，前一次不算 */
    const startingRef = useRef(0)
    /** 右边那一栏开着时在这里合并的 */
    const [mergedHere, setMergedHere] = useState<ReadonlySet<string>>(new Set())
    const ownPulls = pulls.data && !session.draft ? pullsOfChat(pulls.data, session.sessionId, mergedHere) : []
    /** 右边只有一栏，看改动的时候先不看它 */
    const isPullsOpen = pulls.open !== null && ownPulls.length > 0 && !review
    const isPaneOpen = review !== null || isPullsOpen

    const last = session.items.at(-1)

    // 合并了，不管是谁合的、右边开没开着：左边卡片上写的要跟着变
    const merged = pulls.data && ownPulls.filter(({ pr }) => pr.state === 'merged').map(({ pr, place }) => `${pr.key}\n${place.folder}`)
    const knownMergedRef = useRef<string[]>(undefined)
    useEffect(() => {
        const known = knownMergedRef.current
        knownMergedRef.current = merged
        if (known) for (const item of merged ?? []) if (!known.includes(item)) void repositories.refresh(item.slice(item.indexOf('\n') + 1))
    }, [merged?.join('\n')])

    useEffect(() => {
        if (!isPullsOpen) setMergedHere((prev) => (prev.size > 0 ? new Set() : prev))
    }, [isPullsOpen])

    // 用户手动滚动和下面自动滚动都会走到这里；自动滚动后本来就在底部，结果不变
    function handleScroll() {
        const box = scrollRef.current
        // 窗口窄时，右边打开的一栏会盖住聊天，这时没有高度，不能算在底部
        if (box && box.clientHeight > 0) followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX
    }

    // 内容一变就滚到底部。
    // 用 useLayoutEffect：在画面显示之前滚好，不会先闪一下旧位置
    useLayoutEffect(() => {
        // 用户自己刚发了消息，不管之前翻到哪，都回到底部
        if (last?.kind === 'user') followRef.current = true
        const box = scrollRef.current
        if (box && followRef.current) box.scrollTop = box.scrollHeight
    }, [session.items, session.running, session.status, last])

    // 输入框变高（打了好几行字、出现提示）时，聊天区会变矮，最后几行就露不出来了，要重新贴到底部。
    // 这种变化没有对应的数据，只能让浏览器在尺寸变化时通知
    useEffect(() => {
        const box = scrollRef.current
        if (!box) return
        const observer = new ResizeObserver(() => {
            if (followRef.current) box.scrollTop = box.scrollHeight
        })
        observer.observe(box)
        return () => observer.disconnect()
    }, [])

    // 窗口窄时，关掉以后聊天才重新显示出来，这时焦点才放得回去
    useEffect(() => {
        if (isPaneOpen) return
        if (openerRef.current instanceof HTMLElement) openerRef.current.focus({ preventScroll: true })
        openerRef.current = null
    }, [isPaneOpen])

    function togglePulls() {
        openerRef.current = document.activeElement
        setReview(null)
        pulls.onToggle(!isPullsOpen)
    }

    /** 交给这个会话的 bot 去修 */
    function askFix({ pr }: ChatPull, what: PullRequestFix['what']) {
        onSend(fixMessage(pr, what), { key: pr.key, what })
        // 窗口窄时这一栏盖住了聊天，先关掉，看得到 bot 在做什么
        if (window.innerWidth < NARROW_WIDTH) pulls.onToggle(false)
    }

    /** branch 是用户看到的，或者刚提交到的分支 */
    async function push(folder: string, branch: string) {
        if (await repositories.push(folder, branch)) pulls.onPushed()
    }

    /** 每个仓库最新的那张卡片，只有它写着现在的样子，也只能从那里提交。键是仓库的文件夹 */
    const newestCards = new Map(session.items.flatMap((item) => (item.kind === 'changes' ? [[item.change.folder, item.id]] : [])))

    function repositoryOf({ id, change }: ChangesItem) {
        const view = newestCards.get(change.folder) === id ? repositories.views.get(change.folder) : undefined
        // 正在干活的时候文件还在变，等这一轮结束
        return view ? { view, canCommit: !session.running && canCommit(view, changedInChat(session.items, change.folder)) } : undefined
    }

    async function startCommit({ change: { folder, repo } }: ChangesItem) {
        const starting = ++startingRef.current
        const state = await repositories.prepareCommit(folder)
        if (state && starting === startingRef.current) setPublishing({ kind: 'commit', folder, repo, state })
    }

    const waitingForUser = isWaitingForUser(session)
    const agentName = AGENTS[session.agentId].name

    const chat = (
        <main className={`flex min-w-0 flex-1 flex-col ${isPaneOpen ? 'max-[1100px]:hidden' : ''}`}>
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
                <span className="min-w-0 truncate font-medium">{session.draft ? bot.name : session.title}</span>
                <span title={session.folders.join('\n')} className="max-w-2/5 shrink-0 truncate text-ink-3">
                    {session.draft ? session.folders.map(folderName).join(', ') : bot.name}
                </span>
                {session.draft && !bot.builtIn && (
                    // 顶栏是拖动窗口的区域，不去掉的话点不了
                    <button
                        type="button"
                        onClick={onEditBot}
                        className="ml-auto min-h-8 shrink-0 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 [-webkit-app-region:no-drag] hover:bg-hover"
                    >
                        Edit bot
                    </button>
                )}
                {pulls.data && <PullRequestButton prs={ownPulls.map(({ pr }) => pr)} open={isPullsOpen} old={pulls.data.problem !== undefined} onToggle={togglePulls} />}
            </header>

            {/* scrollbar-gutter：两边都给滚动条留位置，出现滚动条时内容不会左移，始终和输入框对齐 */}
            <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {session.draft ? (
                    <BotPage session={session} bot={bot} onRetry={onRetry} />
                ) : session.history === 'failed' ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="This chat could not be loaded" action="Try again" onAction={onReload}>
                            Its file may be missing or damaged. Check that you can open the .agent-home folder in your home folder.
                        </EmptyState>
                    </div>
                ) : (
                    <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                        {groupItems(session).map((group) =>
                            group.kind === 'tools' ? (
                                <ToolCallGroup key={group.items[0]?.id} items={group.items} active={group.active} paused={waitingForUser} />
                            ) : group.kind === 'saved' ? (
                                <SavedRows key={group.items[0]?.id} items={group.items} onUndo={({ id }) => onUndoMemory(id)} onMove={({ id }) => onMoveMemory(id)} onOpenDoc={({ doc }) => onOpenDoc(doc)} />
                            ) : group.kind === 'changes' ? (
                                <ChangesCards
                                    key={group.items[0]?.id}
                                    items={group.items}
                                    onReview={({ id }, file) => {
                                        openerRef.current = document.activeElement
                                        pulls.onToggle(false)
                                        setReview({ changeId: id, file })
                                    }}
                                    onUndo={({ id, undone }) => onUndoChanges(id, Boolean(undone))}
                                    repositoryOf={repositoryOf}
                                    onCommit={(item) => void startCommit(item)}
                                    onPush={({ change }) => {
                                        const branch = repositories.views.get(change.folder)?.state?.branch
                                        if (branch !== undefined) void push(change.folder, branch)
                                    }}
                                    onCreatePullRequest={({ change: { folder, repo } }) => {
                                        const { pr, state } = repositories.views.get(folder) ?? {}
                                        if (pr?.how === 'app' && state) setPublishing({ kind: 'pull-request', folder, repo, state })
                                        else void repositories.openPage(folder)
                                    }}
                                    onOpenPullRequest={({ change }) => void repositories.openPage(change.folder)}
                                />
                            ) : (
                                <ChatItemView
                                    key={group.item.id}
                                    item={group.item}
                                    botName={bot.name}
                                    streaming={session.running && group.item === last}
                                    onChoosePermission={onChoosePermission}
                                />
                            ),
                        )}
                        {/* 等用户批准时不显示：卡片已经说清楚了，agent 也确实停着 */}
                        {session.running && !waitingForUser && session.status === 'ready' && <div className="text-control text-ink-3">{bot.name} is working</div>}
                        {/* agent 还没启动好，用户就已经发了消息 */}
                        {session.running && session.status === 'starting' && (
                            <div className="flex items-center gap-2 text-control text-ink-3">
                                <SpinnerIcon />
                                Starting {agentName}
                            </div>
                        )}
                        {session.status === 'failed' && (
                            <div role="alert" className="rounded-xl border border-line p-4">
                                <div className="text-bad">{session.gone ? 'This chat cannot be continued' : `${agentName} could not start`}</div>
                                <div className="mt-1 text-ink-2">
                                    <ErrorText text={session.error ?? ''} />
                                </div>
                                <button
                                    type="button"
                                    onClick={session.gone ? onStartOver : onRetry}
                                    className="mt-3.5 min-h-8 rounded-lg bg-ink px-3.5 text-control text-on-ink transition-colors duration-150 hover:bg-ink/85"
                                >
                                    {session.gone ? 'Start a new chat' : 'Try again'}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <Composer
                botName={bot.name}
                agentId={session.agentId}
                initialText={initialText}
                onTextChange={onTextChange}
                running={session.running}
                disabled={session.status === 'failed' || session.history !== undefined}
                permissionMode={session.permissionMode}
                modelSettings={session.modelSettings}
                switchFailed={session.switchFailed}
                notice={session.notice}
                onSend={onSend}
                onStop={onStop}
                onChangePermissionMode={onChangePermissionMode}
                onChangeModel={onChangeModel}
                onChangeEffort={onChangeEffort}
            />
        </main>
    )

    const publishedView = publishing ? repositories.views.get(publishing.folder) : undefined
    const publishedState = publishedView?.state ?? publishing?.state
    const reviewedRepository = reviewed?.kind === 'changes' ? repositoryOf(reviewed) : undefined
    const publishedFiles = publishing ? changedInChat(session.items, publishing.folder) : new Set<string>()

    return (
        <>
            {chat}
            {review && reviewed?.kind === 'changes' && (
                <ChangesPane
                    key={review.changeId}
                    item={reviewed}
                    asked={session.items.slice(0, reviewedAt).reduce((asked, item) => (item.kind === 'user' ? item.text : asked), '')}
                    target={review}
                    onLoad={(file) => onLoadChange(review.changeId, file)}
                    onClose={() => setReview(null)}
                    onCommit={reviewedRepository?.canCommit ? () => void startCommit(reviewed) : undefined}
                    blocked={reviewedRepository?.view.blocked && BLOCKED[reviewedRepository.view.blocked]}
                />
            )}
            {pulls.data && isPullsOpen && (
                <PullRequestPane
                    data={pulls.data}
                    items={ownPulls.map((item) => {
                        const { pr, place } = item
                        const state = repositories.views.get(place.folder)?.state
                        const canFix = pr.by === undefined && session.status !== 'failed' && session.history === undefined
                        const isHere = state?.branch === pr.branch
                        const changed = isHere ? changedInChat(session.items, place.folder) : new Set<string>()
                        const where = { branch: state?.branch ?? place.branch, taken: pulls.isTaken(place.folder) }
                        const uncommitted = isHere ? state.files.filter((file) => isChangedInChat(file, changed)).length : 0
                        const ahead = isHere ? state.ahead : 0
                        return {
                            pr,
                            // 不知道的，和文件夹停在别的分支上的，由那一栏自己去看
                            left: isHere ? { files: uncommitted, commits: ahead } : undefined,
                            worker: session.running ? bot.name : where.taken ? 'Another chat' : undefined,
                            watch: JSON.stringify([state?.branch, state?.files.length, state?.ahead, session.running, where.taken]),
                            onMerging: () => setMergedHere((prev) => new Set(prev).add(pr.key)),
                            onLeft: (folder) => void repositories.finish(folder, 'Switched'),
                            fixer: canFix ? { name: bot.name, busy: session.running, wait: mustWait(pr, where), onFix: (what) => askFix(item, what) } : undefined,
                            notes: session.running
                                ? []
                                : describePlace(pr, {
                                      folder: folderName(place.folder),
                                      ...where,
                                      bot: canFix ? bot.name : undefined,
                                      uncommitted,
                                      ahead,
                                  }),
                            chats: pulls.otherChats(pr.key),
                        }
                    })}
                    inChat
                    expand={pulls.open?.expand}
                    busy={pulls.busy}
                    merging={pulls.merging}
                    onRefresh={pulls.onRefresh}
                    onClose={() => pulls.onToggle(false)}
                />
            )}
            {publishing?.kind === 'commit' && publishedState && (
                <CommitDialog
                    key={publishing.folder}
                    repository={repositories.refOf(publishing.folder)}
                    repo={publishing.repo}
                    state={publishedState}
                    changed={publishedFiles}
                    agentName={agentName}
                    onRefresh={() => repositories.refresh(publishing.folder)}
                    pullRequest={publishedView?.pr?.how === 'app' && !publishedView.pr.pr?.merged ? publishedView.pr.pr?.number : undefined}
                    onCommitted={(isPushing, branch) => {
                        setPublishing(null)
                        void (isPushing && branch !== undefined ? push(publishing.folder, branch) : repositories.finish(publishing.folder, 'Committed'))
                    }}
                    onClose={() => setPublishing(null)}
                />
            )}
            {publishing?.kind === 'pull-request' && publishedState && (
                <PullRequestDialog
                    key={publishing.folder}
                    repository={repositories.refOf(publishing.folder)}
                    state={publishedState}
                    // 开的是点开窗口时看到的那个分支
                    branch={publishing.state.branch ?? ''}
                    uncommitted={publishedState.files.filter((file) => isChangedInChat(file, publishedFiles)).length}
                    agentName={agentName}
                    onRefresh={() => void repositories.refresh(publishing.folder)}
                    onCreated={() => {
                        setPublishing(null)
                        void repositories.refresh(publishing.folder)
                        pulls.onPushed()
                    }}
                    onClose={() => {
                        setPublishing(null)
                        void repositories.refresh(publishing.folder)
                    }}
                />
            )}
        </>
    )
}

type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type SavedItem = Extract<ChatItem, { kind: 'saved-memory' | 'saved-doc' }>
/** bot 改过的一篇文档 */
export type SavedDoc = Extract<ChatItem, { kind: 'saved-doc' }>['doc']

/** 界面上的一块：连在一起的几个步骤，连着存的几样东西，同一轮里几个仓库的改动，或者单独一项其他内容 */
type ItemGroup = { kind: 'tools'; items: ToolItem[]; active: boolean } | { kind: 'saved'; items: SavedItem[] } | { kind: 'changes'; items: ChangesItem[] } | { kind: 'single'; item: Exclude<ChatItem, ToolItem | SavedItem | ChangesItem> }

/** 把相邻的工具调用合成一组，连着存的几样东西、同一轮里几个仓库的改动也是。active 表示这组属于正在进行的那一轮，也就是在最后一条用户消息之后 */
function groupItems(session: SessionView): ItemGroup[] {
    const lastUserIndex = session.items.map((item) => item.kind).lastIndexOf('user')
    const groups: ItemGroup[] = []
    session.items.forEach((item, index) => {
        const previous = groups.at(-1)
        if (item.kind === 'saved-memory' || item.kind === 'saved-doc') {
            if (previous?.kind === 'saved') previous.items.push(item)
            else groups.push({ kind: 'saved', items: [item] })
            return
        }
        if (item.kind === 'changes') {
            if (previous?.kind === 'changes') previous.items.push(item)
            else groups.push({ kind: 'changes', items: [item] })
            return
        }
        if (item.kind !== 'tool') {
            groups.push({ kind: 'single', item })
            return
        }
        if (previous?.kind === 'tools') previous.items.push(item)
        else groups.push({ kind: 'tools', items: [item], active: session.running && index > lastUserIndex })
    })
    return groups
}

/** bot 的页面：还没发消息时，聊天区中间显示它的介绍；启动失败时显示原因 */
function BotPage({ session, bot, onRetry }: { session: SessionView; bot: Bot; onRetry: () => void }) {
    const agentName = AGENTS[session.agentId].name
    // min-h-full：内容少时撑满，好让它居中；内容多时跟着变高，可以滚动
    return (
        <div className="flex min-h-full flex-col">
            {session.status === 'failed' ? (
                <EmptyState title={`${agentName} could not start`} action="Try again" onAction={onRetry}>
                    <ErrorText text={session.error ?? ''} />
                </EmptyState>
            ) : (
                // 启动中不特别说明：用户可以直接打字，发出去以后再显示 Starting
                <EmptyState icon={<BotAvatar icon={bot.icon} size="large" />} title={bot.name} note={`Runs on ${agentName}`}>
                    {/* 职责是用户写的，可能有好几段，保留换行 */}
                    <span className="wrap-anywhere whitespace-pre-line select-text">{bot.builtIn ? 'Helps with anything in this project.' : bot.instructions || 'No instructions yet.'}</span>
                </EmptyState>
            )}
        </div>
    )
}

type ChatItemViewProps = {
    item: Exclude<ChatItem, ToolItem | SavedItem | ChangesItem>
    botName: string
    /** 这一项的文字是否还在增加：是聊天记录的最后一项，并且这一轮没结束 */
    streaming: boolean
    onChoosePermission: (requestId: string, option: PermissionOption) => void
}

/** 按聊天记录的种类选择对应的画法 */
function ChatItemView({ item, botName, streaming, onChoosePermission }: ChatItemViewProps) {
    switch (item.kind) {
        case 'user':
            return <div className="max-w-140 self-end rounded-xl border border-line bg-card px-3.5 py-2.5 leading-5.5 wrap-anywhere whitespace-pre-wrap select-text">{item.text}</div>
        case 'agent':
            return <Markdown text={item.text} streaming={streaming} />
        case 'thought':
            return <ThoughtBlock item={item} thinking={streaming} />
        case 'permission':
            return <PermissionCard item={item} botName={botName} onChoose={(option) => onChoosePermission(item.id, option)} />
        case 'notice':
            return <div className={`text-center text-xs ${item.reason === 'cancelled' || item.reason === 'interrupted' ? 'text-ink-3' : 'text-bad'}`}>{NOTICE_TEXT[item.reason]}</div>
        case 'memory':
            return <div className="text-center text-xs text-ink-3">Memory updated</div>
        case 'docs':
            return <div className="text-center text-xs text-ink-3">Docs updated</div>
        case 'skills':
            return <div className="text-center text-xs text-ink-3">Skills updated</div>
        case 'fix-sent':
            return <div className="text-center text-xs text-ink-3">{describeSent(item)}</div>
        case 'not-recorded':
            return <div className="text-center text-xs text-ink-3">The changes {item.repo !== undefined && `to ${item.repo} `}in this turn could not be recorded</div>
        default: {
            const unreachable: never = item
            return unreachable
        }
    }
}

/** 一轮对话没有正常结束时，聊天记录里显示的提示 */
const NOTICE_TEXT: Record<Extract<ChatItem, { kind: 'notice' }>['reason'], string> = {
    cancelled: 'Turn stopped',
    interrupted: 'Agent Home was closed before this turn finished',
    error: 'Something went wrong and the turn ended',
    max_tokens: 'The reply was too long and was cut off',
    max_turn_requests: 'The turn ended because it reached the request limit',
    refusal: 'The model refused this request',
}
