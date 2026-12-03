import type { SessionView } from '../chat/chatState'
import { PlusIcon } from './icons'

type SidebarProps = {
    sessions: SessionView[]
    selectedId: string | null
    onSelect: (sessionId: string) => void
    onNewSession: () => void
}

/** 左侧会话列表。只负责显示和把点击告诉 App，选中哪个会话由 App 记着 */
export function Sidebar({ sessions, selectedId, onSelect, onNewSession }: SidebarProps) {
    return (
        <aside className="flex w-56 shrink-0 flex-col border-r border-black/10 dark:border-white/10">
            {/* 顶部留给 macOS 红绿灯按钮，同时是拖动窗口的区域 */}
            <div className="h-13 shrink-0 [-webkit-app-region:drag]" />

            <div className="flex items-center justify-between px-4 pb-1">
                <span className="text-[11px] font-semibold text-black/45 dark:text-white/45">会话</span>
                <button
                    type="button"
                    onClick={onNewSession}
                    title="新会话"
                    className="rounded-md p-1 text-black/55 hover:bg-black/5 dark:text-white/55 dark:hover:bg-white/10"
                >
                    <PlusIcon />
                </button>
            </div>

            <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5">
                {sessions.map((session) => {
                    const selected = session.id === selectedId
                    return (
                        <button
                            key={session.id}
                            type="button"
                            onClick={() => onSelect(session.id)}
                            className={`rounded-lg px-2.5 py-1.5 text-left ${selected ? 'bg-accent text-white' : 'hover:bg-black/5 dark:hover:bg-white/10'}`}
                        >
                            <div className="truncate font-medium">{session.title}</div>
                            <div className={`flex items-center gap-1.5 text-[11px] ${selected ? 'text-white/80' : 'text-black/45 dark:text-white/45'}`}>
                                {session.running && <span className="size-1.5 rounded-full bg-green-500" />}
                                {session.agentName} · {session.running ? '运行中' : '空闲'}
                            </div>
                        </button>
                    )
                })}
            </nav>
        </aside>
    )
}
