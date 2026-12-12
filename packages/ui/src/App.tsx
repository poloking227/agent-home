import type { PermissionOption } from '@agent-home/core'
import { useRef, useState } from 'react'
import { folderName, pickFolder } from './bridge'
import { addUserMessage, applyEvent, choosePermission, makeId, type SessionView } from './chat/chatState'
import { INITIAL_SESSIONS, startFakeTurn, type FakeTurn } from './chat/fakeAgent'
import { ChatView } from './components/ChatView'
import { Sidebar } from './components/Sidebar'

/**
 * 整个界面的根组件。所有会话的数据都放在这里，子组件只负责显示，
 * 用户的操作通过 onXxx 回调传回这里，由这里更新数据。
 */
export function App() {
    const [sessions, setSessions] = useState<SessionView[]>(INITIAL_SESSIONS)
    const [selectedId, setSelectedId] = useState<string | null>(INITIAL_SESSIONS[0]?.id ?? null)
    // 每个会话正在进行的那一轮假对话。它不用显示在界面上，所以放 ref 而不是 state
    const turns = useRef(new Map<string, FakeTurn>())

    const selected = sessions.find((session) => session.id === selectedId)

    function handleSend(text: string) {
        if (!selected) return
        const sessionId = selected.id
        setSessions((prev) => addUserMessage(prev, sessionId, text))
        const turn = startFakeTurn(sessionId, text, (event) => {
            setSessions((prev) => applyEvent(prev, event))
        })
        turns.current.set(sessionId, turn)
    }

    function handleStop() {
        if (!selected) return
        turns.current.get(selected.id)?.stop()
    }

    function handleChoosePermission(requestId: string, option: PermissionOption) {
        if (!selected) return
        const sessionId = selected.id
        setSessions((prev) => choosePermission(prev, sessionId, requestId, option.id))
        turns.current.get(sessionId)?.respond(option)
    }

    // 先让用户选工作目录，选好了才新建会话；点了取消就什么都不做
    async function handleNewSession() {
        const cwd = await pickFolder()
        if (cwd === null) return
        const session: SessionView = { id: makeId('session'), title: folderName(cwd), agentName: 'Codex', cwd, running: false, items: [] }
        setSessions((prev) => [...prev, session])
        setSelectedId(session.id)
    }

    return (
        <div className="flex h-full text-[13px] text-neutral-900 antialiased select-none dark:text-neutral-100">
            <Sidebar sessions={sessions} selectedId={selectedId} onSelect={setSelectedId} onNewSession={handleNewSession} />
            {selected ? (
                <ChatView key={selected.id} session={selected} onSend={handleSend} onStop={handleStop} onChoosePermission={handleChoosePermission} />
            ) : (
                <main className="flex flex-1 items-center justify-center bg-content text-black/45 dark:text-white/45">点左上角的 + 新建一个会话</main>
            )}
        </div>
    )
}
