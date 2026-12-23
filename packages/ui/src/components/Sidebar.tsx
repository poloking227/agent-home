import { folderName } from '../bridge'
import { isWaitingForUser, type SessionView } from '../chat/chatState'
import { PlusIcon } from './icons'

type SidebarProps = {
    sessions: SessionView[]
    selectedId: string | null
    onSelect: (id: string) => void
    onNewSession: () => void
}

/** 左侧会话列表，按工作目录分组。只负责显示和把点击告诉 App，选中哪个会话由 App 记着 */
export function Sidebar({ sessions, selectedId, onSelect, onNewSession }: SidebarProps) {
    // 按完整路径分组，不同位置的同名文件夹不会混在一起；Map 会保持先后顺序
    const groups = new Map<string, SessionView[]>()
    for (const session of sessions) {
        const group = groups.get(session.cwd)
        if (group) group.push(session)
        else groups.set(session.cwd, [session])
    }

    return (
        <aside className="flex w-66 shrink-0 flex-col bg-sidebar">
            {/* 顶部留给 macOS 红绿灯按钮，同时是拖动窗口的区域 */}
            <div className="h-14 shrink-0 [-webkit-app-region:drag]" />

            <div className="px-3 pb-5">
                <button type="button" onClick={onNewSession} className="flex h-8.5 w-full items-center gap-2 rounded-lg px-2.5 text-ink-2 transition-colors duration-150 hover:bg-hover">
                    <PlusIcon />
                    New session
                </button>
            </div>

            <nav className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 pb-3">
                {[...groups].map(([cwd, group]) => (
                    <div key={cwd}>
                        <div title={cwd} className="truncate px-2.5 py-1 text-[13px] text-ink-3">
                            {folderName(cwd)}
                        </div>
                        {group.map((session) => (
                            <button
                                key={session.id}
                                type="button"
                                aria-current={session.id === selectedId}
                                onClick={() => onSelect(session.id)}
                                className={`flex h-8.5 w-full items-center gap-2 rounded-lg px-2.5 text-left transition-colors duration-150 ${
                                    session.id === selectedId ? 'bg-selected font-medium text-ink' : 'text-ink-2 hover:bg-hover'
                                }`}
                            >
                                <span title={session.title} className="min-w-0 flex-1 truncate">
                                    {session.title}
                                </span>
                                <SessionStatus session={session} />
                            </button>
                        ))}
                    </div>
                ))}
            </nav>
        </aside>
    )
}

/** 会话右边的状态。写出文字而不是只用颜色，分不清红绿的人也能看懂；空闲时不显示 */
function SessionStatus({ session }: { session: SessionView }) {
    if (session.status === 'starting') return <span className="shrink-0 text-xs font-normal text-ink-3">Starting</span>
    if (session.status === 'failed') return <span className="shrink-0 text-xs font-normal text-bad">Failed</span>
    if (isWaitingForUser(session)) return <span className="shrink-0 text-xs font-normal text-warn">Needs you</span>
    if (session.running) return <span className="shrink-0 text-xs font-normal text-ok">Running</span>
    return null
}
