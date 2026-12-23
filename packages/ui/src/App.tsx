import type { ModelSettings, PermissionMode, PermissionOption } from '@agent-home/core'
import { useEffect, useState } from 'react'
import { createSession, pickFolder } from './bridge'
import { addUserMessage, applyEvent, changeModelSettings, changePermissionMode, choosePermission, failSwitch, finishStarting, retryStarting, startingSession, type SessionView } from './chat/chatState'
import { ChatView } from './components/ChatView'
import { EmptyState } from './components/EmptyState'
import { Sidebar } from './components/Sidebar'

/**
 * 整个界面的根组件。所有会话的数据都放在这里，子组件只负责显示，
 * 用户的操作通过 onXxx 回调传回这里，由这里更新数据，并通过 window.agentHome 告诉主进程。
 */
export function App() {
    const [sessions, setSessions] = useState<SessionView[]>([])
    const [selectedId, setSelectedId] = useState<string | null>(null)

    const selected = sessions.find((session) => session.id === selectedId)

    // 订阅 agent 的事件，所有会话共用这一个订阅。
    // 最后的 [] 表示只在组件第一次显示时执行一次；return 的是取消订阅的函数，组件卸载时由 React 调用
    useEffect(() => {
        return window.agentHome?.onSessionEvent((event) => {
            setSessions((prev) => applyEvent(prev, event))
        })
    }, [])

    function handleSend(text: string) {
        // sessionId 启动成功后才有；没有的时候输入框是禁用的，正常走不到这里
        if (!selected?.sessionId) return
        const { id, sessionId } = selected
        setSessions((prev) => addUserMessage(prev, id, text))
        window.agentHome?.sendPrompt(sessionId, text).catch((error: unknown) => {
            // 消息没发出去，主进程就不会发 turn_end，要自己补一个，否则界面会一直显示 is working…
            console.error('[App] sendPrompt failed:', error)
            setSessions((prev) => applyEvent(prev, { sessionId, event: { type: 'turn_end', reason: 'error' } }))
        })
    }

    // 这里不改界面：真正停下来以后，主进程会发来 turn_end，由 applyEvent 更新
    function handleStop() {
        if (!selected?.sessionId) return
        void window.agentHome?.cancelTurn(selected.sessionId)
    }

    function handleChoosePermission(requestId: string, option: PermissionOption) {
        if (!selected?.sessionId) return
        const { id, sessionId } = selected
        setSessions((prev) => choosePermission(prev, id, requestId, option.id))
        void window.agentHome?.respondPermission(sessionId, requestId, option.id)
    }

    // 等主进程确认切换成功才更新界面。失败时按钮仍显示原来的模式，并提示用户没有换成
    async function handleChangePermissionMode(mode: PermissionMode) {
        if (!selected?.sessionId) return
        const { id, sessionId } = selected
        try {
            await window.agentHome?.setPermissionMode(sessionId, mode)
            setSessions((prev) => changePermissionMode(prev, id, mode))
        } catch (error) {
            console.error('[App] setPermissionMode failed:', error)
            setSessions((prev) => failSwitch(prev, id, 'permissionMode'))
        }
    }

    // 模型和推理强度的切换只差调用哪个方法，共用这一段；同样等确认成功才更新界面
    async function switchModel(change: (sessionId: string) => Promise<ModelSettings> | undefined) {
        if (!selected?.sessionId) return
        const { id, sessionId } = selected
        try {
            const settings = await change(sessionId)
            if (settings) setSessions((prev) => changeModelSettings(prev, id, settings))
        } catch (error) {
            console.error('[App] switching model failed:', error)
            setSessions((prev) => failSwitch(prev, id, 'model'))
        }
    }

    // 先让用户选工作目录；点了取消就什么都不做。
    // 选好后会话立刻出现在列表里，不等 agent 启动完（要几秒），否则用户会以为没点上
    async function handleNewSession() {
        const cwd = await pickFolder()
        if (cwd === null) return
        const session = startingSession(cwd)
        setSessions((prev) => [...prev, session])
        setSelectedId(session.id)
        await launch(session.id, cwd)
    }

    // 启动 agent，把结果记到界面 id 为 id 的会话上。新建和重试共用
    async function launch(id: string, cwd: string) {
        const result = await createSession(cwd)
        setSessions((prev) => finishStarting(prev, id, result))
    }

    function handleRetry() {
        if (!selected) return
        setSessions((prev) => retryStarting(prev, selected.id))
        void launch(selected.id, selected.cwd)
    }

    return (
        <div className="flex h-full bg-page text-sm text-ink antialiased select-none">
            <Sidebar sessions={sessions} selectedId={selectedId} onSelect={setSelectedId} onNewSession={handleNewSession} />
            {selected ? (
                <ChatView
                    key={selected.id}
                    session={selected}
                    onSend={handleSend}
                    onStop={handleStop}
                    onRetry={handleRetry}
                    onChoosePermission={handleChoosePermission}
                    onChangePermissionMode={handleChangePermissionMode}
                    onChangeModel={(modelId) => void switchModel((sessionId) => window.agentHome?.setModel(sessionId, modelId))}
                    onChangeEffort={(effortId) => void switchModel((sessionId) => window.agentHome?.setEffort(sessionId, effortId))}
                />
            ) : (
                <main className="flex min-w-0 flex-1 flex-col">
                    <div className="h-13 shrink-0 [-webkit-app-region:drag]" />
                    <EmptyState title="Start a session" action="Choose a folder" onAction={handleNewSession}>
                        Pick a project folder. Codex can read and edit the files in it.
                    </EmptyState>
                </main>
            )}
        </div>
    )
}
