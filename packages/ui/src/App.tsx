import type { Project } from '@agent-home/core'
import { useEffect, useState } from 'react'
import { BOTS } from './bots'
import { folderName } from './bridge'
import { isDraft, isWaitingForUser } from './chat/chatState'
import { useSessions } from './chat/useSessions'
import { ChatView } from './components/ChatView'
import { Dialog, DialogButton } from './components/Dialog'
import { EmptyState } from './components/EmptyState'
import { ProjectDialog } from './components/ProjectDialog'
import { ProjectMenu } from './components/ProjectMenu'
import { Sidebar } from './components/Sidebar'

/**
 * 整个界面的根组件：管项目，以及当前显示哪个项目、哪个 bot、哪个会话。会话的数据和操作在 useSessions 里。
 * 子组件只负责显示，用户的操作通过 onXxx 回调传回这里。
 */
export function App() {
    /** null 表示还没有读完，这时什么都不显示，免得先闪一下"还没有项目" */
    const [projects, setProjects] = useState<Project[] | null>(null)
    const [projectId, setProjectId] = useState<string | null>(null)
    const [botId, setBotId] = useState(BOTS[0].id)
    /** 打开的会话（SessionView.id）；null 表示停在 bot 自己的页面，那里用的是草稿会话 */
    const [openSessionId, setOpenSessionId] = useState<string | null>(null)
    const [dialog, setDialog] = useState<'new' | 'settings' | 'delete' | null>(null)
    const chat = useSessions()

    const project = projects?.find((item) => item.id === projectId)
    const bot = BOTS.find((item) => item.id === botId) ?? BOTS[0]
    const ownSessions = chat.sessions.filter((session) => session.projectId === projectId)
    const session = ownSessions.find((item) => (openSessionId === null ? isDraft(item) && item.botId === botId : item.id === openSessionId))

    // 打开 App 时读一次项目，进入第一个。开发模式下 React 会故意执行两遍，ignore 让第一遍的结果作废，否则会启动两个 agent
    useEffect(() => {
        let ignore = false
        void (window.agentHome?.listProjects() ?? Promise.resolve([])).then((loaded) => {
            if (ignore) return
            setProjects(loaded)
            if (loaded[0]) showBot(loaded[0].id, BOTS[0].id)
        })
        return () => {
            ignore = true
        }
    }, [])

    /** 进入某个项目里某个 bot 的页面 */
    function showBot(nextProjectId: string, nextBotId: string) {
        // 别的项目的草稿不留着：每个草稿背后都是一个 agent 进程
        chat.remove((item) => isDraft(item) && item.projectId !== nextProjectId)
        setProjectId(nextProjectId)
        setBotId(nextBotId)
        setOpenSessionId(null)
        chat.openDraft(nextProjectId, nextBotId)
    }

    function handleSaved(saved: Project) {
        setDialog(null)
        const old = projects?.find((item) => item.id === saved.id)
        setProjects((prev) => (old ? (prev ?? []).map((item) => (item.id === saved.id ? saved : item)) : [...(prev ?? []), saved]))
        if (!old) {
            showBot(saved.id, BOTS[0].id)
        } else if (old.folders.join('\n') !== saved.folders.join('\n')) {
            // 草稿是用原来的文件夹启动的，换一个新的；已经聊过的会话不受影响
            chat.remove((item) => isDraft(item) && item.projectId === saved.id)
            chat.openDraft(saved.id, botId)
        }
    }

    async function handleDelete(deleted: Project) {
        setDialog(null)
        await window.agentHome?.deleteProject(deleted.id)
        chat.remove((item) => item.projectId === deleted.id)
        const rest = (projects ?? []).filter((item) => item.id !== deleted.id)
        setProjects(rest)
        if (rest[0]) showBot(rest[0].id, BOTS[0].id)
        else setProjectId(null)
    }

    return (
        <div className="flex h-full bg-page text-sm text-ink antialiased select-none">
            <Sidebar
                projectMenu={
                    projects &&
                    project && (
                        <ProjectMenu
                            projects={projects}
                            current={project}
                            waiting={new Set(chat.sessions.filter(isWaitingForUser).map((item) => item.projectId))}
                            onSelect={(id) => id !== projectId && showBot(id, BOTS[0].id)}
                            onSettings={() => setDialog('settings')}
                            onNew={() => setDialog('new')}
                        />
                    )
                }
                bots={BOTS}
                sessions={ownSessions}
                botId={botId}
                sessionId={openSessionId}
                onOpenBot={(id) => project && showBot(project.id, id)}
                onOpenSession={(item) => {
                    setBotId(item.botId)
                    setOpenSessionId(item.id)
                }}
            />

            {session && project ? (
                <ChatView
                    key={session.id}
                    session={session}
                    bot={bot}
                    folders={project.folders}
                    onSend={(text) => {
                        chat.send(session.id, text)
                        // 草稿发了第一条消息，就成了正式的会话，画面从 bot 的页面变成这个会话
                        setOpenSessionId(session.id)
                    }}
                    onStop={() => chat.stop(session)}
                    onRetry={() => chat.retry(session)}
                    onChoosePermission={(requestId, option) => chat.answerPermission(session, requestId, option)}
                    onChangePermissionMode={(mode) => void chat.switchPermissionMode(session, mode)}
                    onChangeModel={(modelId) => void chat.switchModel(session, (sessionId) => window.agentHome?.setModel(sessionId, modelId))}
                    onChangeEffort={(effortId) => void chat.switchModel(session, (sessionId) => window.agentHome?.setEffort(sessionId, effortId))}
                />
            ) : (
                <main className="flex min-w-0 flex-1 flex-col">
                    <div className="h-13 shrink-0 [-webkit-app-region:drag]" />
                    {projects?.length === 0 && (
                        <EmptyState title="Create your first project" action="New project" onAction={() => setDialog('new')}>
                            A project keeps its folders and chats in one place. It can hold more than one folder.
                        </EmptyState>
                    )}
                </main>
            )}

            {(dialog === 'new' || (dialog === 'settings' && project)) && (
                <ProjectDialog project={dialog === 'settings' ? project : undefined} onSaved={handleSaved} onDelete={() => setDialog('delete')} onClose={() => setDialog(null)} />
            )}
            {dialog === 'delete' && project && (
                <Dialog title={`Delete “${project.name}”?`} width="max-w-100" onClose={() => setDialog(null)}>
                    <p className="mt-1.5 text-ink-2">
                        This removes the project and its chats from Agent Home. It cannot be undone. {project.folders.length === 1 ? `The folder ${folderName(project.folders[0] ?? '')} is` : 'Your folders are'} not touched.
                    </p>
                    <div className="mt-5 flex justify-end gap-2">
                        <DialogButton onClick={() => setDialog(null)}>Cancel</DialogButton>
                        <DialogButton kind="danger" onClick={() => void handleDelete(project)}>
                            Delete project
                        </DialogButton>
                    </div>
                </Dialog>
            )}
        </div>
    )
}
