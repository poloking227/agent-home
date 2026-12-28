import type { Bot } from '@agent-home/core'
import { useState, type ReactNode } from 'react'
import { isWaitingForUser, type SessionView } from '../chat/chatState'
import { BotAvatar } from './BotAvatar'
import { ChevronRightIcon, DocIcon, MemoryIcon, PlusIcon, PullIcon, SkillIcon, TrashIcon } from './icons'

/** 每个 bot 默认只列出最近这么多个会话，多的点 Show all 才显示。正在运行、等用户处理和正打开着的不受这个限制，否则会错过或找不到 */
const RECENT_COUNT = 5

/** 整个项目共用的东西，侧栏底部每样一个入口，点了右边换成它的页面 */
export type Asset = 'pulls' | 'docs' | 'memory' | 'skills'

type SidebarProps = {
    /** 顶部的项目菜单；还没有项目时没有，侧栏是空的 */
    projectMenu?: ReactNode
    bots: readonly Bot[]
    /** 当前项目的会话 */
    sessions: SessionView[]
    /** 正在看哪个 bot */
    botId: string
    /** 正在看哪个会话；null 表示停在 bot 自己的页面 */
    sessionId: string | null
    /** 正在看 Pull requests、Docs、Memory 或 Skills 的页面，这时 bot 和会话都不算选中；null 表示都不是 */
    asset: Asset | null
    /** 你自己开的 PR 里有几个要处理，0 就不写 */
    pullsToFix: number
    onNewBot: () => void
    onOpenBot: (botId: string) => void
    onOpenSession: (session: SessionView) => void
    onDeleteSession: (session: SessionView) => void
    onOpenAsset: (asset: Asset) => void
}

/** 左侧栏：第一层是 bot，展开后是和它的会话。整个项目共用的东西固定在底部 */
export function Sidebar({ projectMenu, bots, sessions, botId, sessionId, asset, pullsToFix, onNewBot, onOpenBot, onOpenSession, onDeleteSession, onOpenAsset }: SidebarProps) {
    return (
        <aside className="flex w-66 shrink-0 flex-col bg-sidebar">
            {/* 顶部留给 macOS 红绿灯按钮，同时是拖动窗口的区域 */}
            <div className="h-14 shrink-0 [-webkit-app-region:drag]" />
            {projectMenu && (
                <>
                    <div className="px-3">{projectMenu}</div>
                    <div className="flex h-10.5 items-center justify-between pt-4 pr-4.5 pb-0.5 pl-5.5 text-control text-ink-3">
                        Bots
                        {/* 正常时至少有 General。一个都没有说明没读出来，这时先不让新建，否则侧栏会只剩新建的那个 */}
                        {bots.length > 0 && (
                            <button type="button" title="New bot" onClick={onNewBot} className="flex size-6 items-center justify-center rounded-md hover:bg-hover">
                                <PlusIcon className="size-3.5" />
                            </button>
                        )}
                    </div>
                    <nav className="flex-1 overflow-y-auto px-3 pb-3">
                        {bots.map((bot) => (
                            <BotItem
                                key={bot.id}
                                bot={bot}
                                // 最近聊过的在前；草稿还没说过话，不列出来
                                sessions={sessions.filter((session) => session.botId === bot.id && !session.draft).sort((a, b) => b.updatedAt - a.updatedAt)}
                                selected={bot.id === botId && asset === null}
                                sessionId={sessionId}
                                onOpenBot={onOpenBot}
                                onOpenSession={onOpenSession}
                                onDeleteSession={onDeleteSession}
                            />
                        ))}
                    </nav>
                    {/* 和上面的加号一样，项目没读出来时没有 */}
                    {bots.length > 0 && (
                        <div className="shrink-0 border-t border-line px-3 py-2">
                            <AssetRow icon={<PullIcon />} name="Pull requests" selected={asset === 'pulls'} end={pullsToFix > 0 ? `${pullsToFix} to fix` : undefined} onOpen={() => onOpenAsset('pulls')} />
                            <AssetRow icon={<DocIcon />} name="Docs" selected={asset === 'docs'} onOpen={() => onOpenAsset('docs')} />
                            <AssetRow icon={<MemoryIcon />} name="Memory" selected={asset === 'memory'} onOpen={() => onOpenAsset('memory')} />
                            <AssetRow icon={<SkillIcon />} name="Skills" selected={asset === 'skills'} onOpen={() => onOpenAsset('skills')} />
                        </div>
                    )}
                </>
            )}
        </aside>
    )
}

/** 侧栏底部的一个入口。end 是右边的字，表示有几个等用户处理 */
function AssetRow({ icon, name, selected, end, onOpen }: { icon: ReactNode; name: string; selected: boolean; end?: string; onOpen: () => void }) {
    return (
        <button
            type="button"
            aria-current={selected}
            onClick={onOpen}
            className={`flex h-8.5 w-full items-center gap-2 rounded-lg px-2.5 text-left transition-colors duration-150 ${selected ? 'bg-selected font-medium' : 'hover:bg-hover'}`}
        >
            {/* 和 bot 的图标一样占 20，文字才能对齐 */}
            <span className="flex size-5 shrink-0 items-center justify-center text-ink-2">{icon}</span>
            {name}
            {end !== undefined && <span className="ml-auto text-xs font-normal text-warn">{end}</span>}
        </button>
    )
}

type BotItemProps = {
    bot: Bot
    /** 和这个 bot 的会话，新的在前 */
    sessions: SessionView[]
    selected: boolean
} & Pick<SidebarProps, 'sessionId' | 'onOpenBot' | 'onOpenSession' | 'onDeleteSession'>

/** 一个 bot 和它的会话。点名字进入 bot 的页面，点右边的箭头只展开或收起 */
function BotItem({ bot, sessions, selected, sessionId, onOpenBot, onOpenSession, onDeleteSession }: BotItemProps) {
    const [open, setOpen] = useState(true)
    const [showAll, setShowAll] = useState(false)
    const shown = sessions.filter((session, index) => showAll || index < RECENT_COUNT || session.running || session.id === sessionId)
    // 收起时看不到会话，把最要紧的状态提到 bot 这一行：等用户处理的优先，其次是正在运行的
    const urgent = open ? undefined : (sessions.find(isWaitingForUser) ?? sessions.find((session) => session.running))

    return (
        <div>
            <div className={`flex items-center rounded-lg pr-1.5 transition-colors duration-150 ${selected && sessionId === null ? 'bg-selected font-medium' : 'hover:bg-hover'}`}>
                <button
                    type="button"
                    aria-current={selected && sessionId === null}
                    onClick={() => {
                        setOpen(true)
                        onOpenBot(bot.id)
                    }}
                    className="flex h-8.5 min-w-0 flex-1 items-center gap-2 rounded-lg pl-2.5 text-left"
                >
                    <BotAvatar icon={bot.icon} />
                    <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                    {urgent && <SessionStatus session={urgent} />}
                </button>
                {sessions.length > 0 && (
                    <button
                        type="button"
                        aria-expanded={open}
                        title={`${open ? 'Hide' : 'Show'} chats with ${bot.name}`}
                        onClick={() => setOpen(!open)}
                        className="ml-1.5 flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-hover"
                    >
                        <ChevronRightIcon className={`size-3.5 ${open ? 'rotate-90' : ''}`} />
                    </button>
                )}
            </div>

            {open &&
                shown.map((session) => (
                    <div key={session.id} className="group relative">
                        <button
                            type="button"
                            aria-current={session.id === sessionId}
                            onClick={() => onOpenSession(session)}
                            className={`${SESSION_ROW} group-focus-within:pr-9 group-hover:pr-9 ${session.id === sessionId ? 'bg-selected font-medium text-ink' : 'text-ink-2 group-hover:bg-hover'}`}
                        >
                            <span title={session.title} className="min-w-0 flex-1 truncate">
                                {session.title}
                            </span>
                            {/* 删除按钮出现时让出位置 */}
                            <span className="shrink-0 group-focus-within:hidden group-hover:hidden">
                                <SessionStatus session={session} />
                            </span>
                        </button>
                        {/* 平时看不见也点不到，鼠标移上来或者用键盘切过来时出现。不能放在上面的按钮里面，按钮不能套按钮 */}
                        <button
                            type="button"
                            title="Delete chat"
                            aria-label={`Delete chat: ${session.title}`}
                            onClick={() => onDeleteSession(session)}
                            className="absolute top-[3px] right-1.5 flex size-6 items-center justify-center rounded-md text-ink-3 opacity-0 pointer-events-none group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-hover"
                        >
                            <TrashIcon className="size-3.5" />
                        </button>
                    </div>
                ))}
            {open && (showAll ? sessions.length > RECENT_COUNT : shown.length < sessions.length) && (
                <button type="button" onClick={() => setShowAll(!showAll)} className={`${SESSION_ROW} text-ink-3 hover:bg-hover`}>
                    {showAll ? 'Show fewer' : `Show all ${sessions.length}`}
                </button>
            )}
        </div>
    )
}

/** 会话这一层的行，左边缩进到和 bot 的名字对齐 */
const SESSION_ROW = 'flex h-7.5 w-full items-center gap-2 rounded-lg pr-2.5 pl-9.5 text-left text-control transition-colors duration-150'

/** 会话右边的状态。写出文字而不是只用颜色，分不清红绿的人也能看懂；空闲时不显示 */
function SessionStatus({ session }: { session: SessionView }) {
    if (session.status === 'starting') return <span className="shrink-0 text-xs font-normal text-ink-3">Starting</span>
    if (session.status === 'failed') return <span className="shrink-0 text-xs font-normal text-bad">Failed</span>
    if (isWaitingForUser(session)) return <span className="shrink-0 text-xs font-normal text-warn">Needs you</span>
    if (session.running) return <span className="shrink-0 text-xs font-normal text-ok">Running</span>
    return null
}
