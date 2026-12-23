import type { Bot, Project } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { listBots } from './bridge'
import { isDraft, isWaitingForUser } from './chat/chatState'
import { useSessions } from './chat/useSessions'
import { BotDialog } from './components/BotDialog'
import { ChatView } from './components/ChatView'
import { DeleteDialog } from './components/DeleteDialog'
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
    /** 没读出来的是什么，中间显示说明和重试按钮 */
    const [loadFailed, setLoadFailed] = useState<'projects' | 'bots' | null>(null)
    const [projectId, setProjectId] = useState<string | null>(null)
    /** 当前项目的 bot，自带的 General 在最前 */
    const [bots, setBots] = useState<Bot[]>([])
    const [botId, setBotId] = useState('')
    /** 最近一次要打开的项目。读 bot 要等一下，这期间用户可能又换了项目，靠它判断结果还要不要 */
    const openingRef = useRef<string | null>(null)
    /** 打开的会话（SessionView.id）；null 表示停在 bot 自己的页面，那里用的是草稿会话 */
    const [openSessionId, setOpenSessionId] = useState<string | null>(null)
    const [dialog, setDialog] = useState<'new' | 'settings' | 'delete' | 'new-bot' | 'edit-bot' | 'delete-bot' | null>(null)
    const chat = useSessions()

    const project = projects?.find((item) => item.id === projectId)
    const bot = bots.find((item) => item.id === botId)
    const ownSessions = chat.sessions.filter((session) => session.projectId === projectId)
    const session = ownSessions.find((item) => (openSessionId === null ? isDraft(item) && item.botId === botId : item.id === openSessionId))

    // 打开 App 时读一次项目。开发模式下 React 会故意执行两遍，isCurrent 让第一遍的结果作废，否则会启动两个 agent
    useEffect(() => {
        let ignore = false
        void loadProjects(() => !ignore)
        return () => {
            ignore = true
        }
    }, [])

    /** 读出所有项目，进入第一个。读取失败时不能当成"还没有项目"，用户会以为项目全没了 */
    async function loadProjects(isCurrent: () => boolean = () => true) {
        setLoadFailed(null)
        try {
            const loaded = (await window.agentHome?.listProjects()) ?? []
            if (!isCurrent()) return
            setProjects(loaded)
            if (loaded[0]) void openProject(loaded[0])
        } catch (error) {
            console.error('[projects] loading failed:', error)
            if (isCurrent()) setLoadFailed('projects')
        }
    }

    /** 进入某个项目：读出它的 bot，停在 General 的页面 */
    async function openProject(next: Project) {
        openingRef.current = next.id
        setLoadFailed(null)
        try {
            const loaded = await listBots(next.id)
            if (openingRef.current !== next.id) return
            setBots(loaded)
            if (loaded[0]) showBot(next, loaded[0].id)
        } catch (error) {
            console.error('[bots] loading failed:', error)
            if (openingRef.current !== next.id) return
            // 照样进入这个项目，这样还能打开它的设置，或者换到别的项目
            chat.remove(isDraft)
            setBots([])
            setProjectId(next.id)
            setLoadFailed('bots')
        }
    }

    /** 进入某个项目里某个 bot 的页面 */
    function showBot(next: Project, nextBotId: string) {
        // 别的项目的草稿不留着：每个草稿背后都是一个 agent 进程
        chat.remove((item) => isDraft(item) && item.projectId !== next.id)
        setProjectId(next.id)
        setBotId(nextBotId)
        setOpenSessionId(null)
        chat.openDraft(next, nextBotId)
    }

    function handleCreated(created: Project) {
        setDialog(null)
        setProjects((prev) => [...(prev ?? []), created])
        void openProject(created)
    }

    function handleChanged(changed: Project) {
        setDialog(null)
        setProjects((prev) => (prev ?? []).map((item) => (item.id === changed.id ? changed : item)))
        // 草稿是用原来的文件夹启动的，文件夹变了就换一个新的；已经聊过的会话不受影响
        chat.remove((item) => isDraft(item) && item.projectId === changed.id && !sameFolders(item.folders, changed.folders))
        if (bot) chat.openDraft(changed, bot.id)
    }

    function handleDeleted(deleted: Project) {
        setDialog(null)
        chat.remove((item) => item.projectId === deleted.id)
        const rest = (projects ?? []).filter((item) => item.id !== deleted.id)
        setProjects(rest)
        setProjectId(null)
        setLoadFailed(null)
        if (rest[0]) void openProject(rest[0])
    }

    function handleBotSaved(owner: Project, saved: Bot) {
        setDialog(null)
        setBots((prev) => (prev.some((item) => item.id === saved.id) ? prev.map((item) => (item.id === saved.id ? saved : item)) : [...prev, saved]))
        // 草稿是按原来的设定启动的，换一个新的；已经聊过的会话不受影响
        chat.remove((item) => isDraft(item) && item.projectId === owner.id && item.botId === saved.id)
        showBot(owner, saved.id)
    }

    function handleBotDeleted(owner: Project, deleted: Bot) {
        setDialog(null)
        chat.remove((item) => item.projectId === owner.id && item.botId === deleted.id)
        const rest = bots.filter((item) => item.id !== deleted.id)
        setBots(rest)
        if (rest[0]) showBot(owner, rest[0].id)
    }

    /** 删除 bot 时会一起删掉的会话，写在确认窗口里。草稿不算，用户没见过它 */
    const chatCount = ownSessions.filter((item) => item.botId === botId && !isDraft(item)).length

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
                            onSelect={(id) => {
                                const next = projects.find((item) => item.id === id)
                                if (next && id !== projectId) void openProject(next)
                            }}
                            onSettings={() => setDialog('settings')}
                            onNew={() => setDialog('new')}
                        />
                    )
                }
                bots={bots}
                sessions={ownSessions}
                botId={botId}
                sessionId={openSessionId}
                onNewBot={() => setDialog('new-bot')}
                onOpenBot={(id) => project && showBot(project, id)}
                onOpenSession={(item) => {
                    setBotId(item.botId)
                    setOpenSessionId(item.id)
                }}
            />

            {session && project && bot ? (
                <ChatView
                    key={session.id}
                    session={session}
                    bot={bot}
                    onEditBot={() => setDialog('edit-bot')}
                    onSend={(text) => {
                        chat.send(session.id, text)
                        // 草稿发了第一条消息，就成了正式的会话，画面从 bot 的页面变成这个会话
                        setOpenSessionId(session.id)
                    }}
                    onStop={() => chat.stop(session.id)}
                    onRetry={() => chat.retry(session.id, project)}
                    onChoosePermission={(requestId, option) => chat.answerPermission(session, requestId, option)}
                    onChangePermissionMode={(mode) => void chat.switchPermissionMode(session, mode)}
                    onChangeModel={(modelId) => void chat.switchModel(session, (sessionId) => window.agentHome?.setModel(sessionId, modelId))}
                    onChangeEffort={(effortId) => void chat.switchModel(session, (sessionId) => window.agentHome?.setEffort(sessionId, effortId))}
                />
            ) : (
                <main className="flex min-w-0 flex-1 flex-col">
                    <div className="h-13 shrink-0 [-webkit-app-region:drag]" />
                    {loadFailed === 'projects' && (
                        <EmptyState title="Your projects could not be loaded" action="Try again" onAction={() => void loadProjects()}>
                            They are still on this computer. Check that you can open the .agent-home folder in your home folder.
                        </EmptyState>
                    )}
                    {loadFailed === 'bots' && project && (
                        <EmptyState title="The bots in this project could not be loaded" action="Try again" onAction={() => void openProject(project)}>
                            They are still on this computer. Check that you can open the .agent-home folder in your home folder.
                        </EmptyState>
                    )}
                    {projects?.length === 0 && (
                        <EmptyState title="Create your first project" action="New project" onAction={() => setDialog('new')}>
                            A project keeps its folders and chats in one place. It can hold more than one folder.
                        </EmptyState>
                    )}
                </main>
            )}

            {dialog === 'new' && <ProjectDialog onSaved={handleCreated} onClose={() => setDialog(null)} />}
            {dialog === 'settings' && project && <ProjectDialog project={project} onSaved={handleChanged} onDelete={() => setDialog('delete')} onClose={() => setDialog(null)} />}
            {dialog === 'delete' && project && (
                <DeleteDialog kind="project" name={project.name} onDelete={() => window.agentHome?.deleteProject(project.id)} onDeleted={() => handleDeleted(project)} onClose={() => setDialog(null)}>
                    This removes the project with its bots and chats from Agent Home. It cannot be undone. Your folders are not touched.
                </DeleteDialog>
            )}
            {(dialog === 'new-bot' || (dialog === 'edit-bot' && bot)) && project && (
                <BotDialog
                    projectId={project.id}
                    bot={dialog === 'edit-bot' ? bot : undefined}
                    // 每个会话拿到的模型列表都一样，用最近启动的那个
                    models={[...chat.sessions].reverse().find((item) => item.modelSettings)?.modelSettings?.models}
                    onSaved={(saved) => handleBotSaved(project, saved)}
                    onDelete={dialog === 'edit-bot' ? () => setDialog('delete-bot') : undefined}
                    onClose={() => setDialog(null)}
                />
            )}
            {dialog === 'delete-bot' && project && bot && (
                <DeleteDialog kind="bot" name={bot.name} onDelete={() => window.agentHome?.deleteBot(project.id, bot.id)} onDeleted={() => handleBotDeleted(project, bot)} onClose={() => setDialog(null)}>
                    This removes the bot{chatCount > 0 && ` and its ${chatCount === 1 ? 'chat' : `${chatCount} chats`}`} from Agent Home. It cannot be undone. Your folders are not touched.
                </DeleteDialog>
            )}
        </div>
    )
}

/** 逐个比较，顺序不同也算不同：第一个是主文件夹 */
function sameFolders(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((folder, index) => folder === b[index])
}
