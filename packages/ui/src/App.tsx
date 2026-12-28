import type { Bot, FoundDoc, Project, PullRequestFix, PullRequestInfo } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { AGENTS } from './agents'
import { diffChange, findDoc, folderName, listBots, listDeletedDocs, listProjects, listSessions } from './bridge'
import { isWaitingForUser, type SessionView } from './chat/chatState'
import { useSessions } from './chat/useSessions'
import { BotDialog } from './components/BotDialog'
import { ChatView, type SavedDoc } from './components/ChatView'
import { DeleteDialog } from './components/DeleteDialog'
import { DocsPage, type DocsStart } from './components/DocsPage'
import { EmptyState } from './components/EmptyState'
import { MemoryPage } from './components/MemoryPage'
import { ProjectDialog } from './components/ProjectDialog'
import { ProjectMenu } from './components/ProjectMenu'
import type { Merging, PaneItem, PullChat } from './components/PullRequestPane'
import { PullRequestsPage } from './components/PullRequestsPage'
import { Sidebar, type Asset } from './components/Sidebar'
import { SkillsPage } from './components/SkillsPage'
import { DocDrafts } from './docs/docDraft'
import { refOf } from './docs/docRef'
import { readLastPlace, saveLastPlace } from './lastPlace'
import type { MemoryEdit } from './memory/memoryEdit'
import { describePlace, mustWait, NARROW_WIDTH, overlaps } from './pulls/pullRequestPlace'
import { countToFix, fixMessage } from './pulls/pullRequestView'
import { usePullRequests } from './pulls/usePullRequests'

/** 聊天里点了团队的一篇文档，历史还留着，但是现在打不开的原因 */
const HIDDEN_DOC: Record<NonNullable<FoundDoc['hidden']>, string> = {
    'not-sharing': 'This project no longer shares docs, so this one cannot be opened.',
    'other-folder': 'This doc is shared in another folder than the main folder of this project now, so it cannot be opened.',
}

/**
 * 整个界面的根组件：管项目，以及当前显示哪个项目、哪个 bot、哪个会话，还是项目的 Pull requests、Docs、Memory 或 Skills 页面。会话的数据和操作在 useSessions 里。
 * 子组件只负责显示，用户的操作通过 onXxx 回调传回这里。
 */
export function App() {
    /** null 表示还没有读完，这时什么都不显示，免得先闪一下"还没有项目" */
    const [projects, setProjects] = useState<Project[] | null>(null)
    /** 没读出来的是什么，中间显示说明和重试按钮。botId 是原本要去的 bot，重试成功后还去那里 */
    const [loadFailed, setLoadFailed] = useState<{ kind: 'projects' } | { kind: 'project'; botId?: string } | null>(null)
    const [projectId, setProjectId] = useState<string | null>(null)
    /** 当前项目的 bot，自带的 General 在最前 */
    const [bots, setBots] = useState<Bot[]>([])
    const [botId, setBotId] = useState('')
    /** 第几次打开项目。读 bot 要等一下，结果回来时号码变了，就说明不要了。不能只记项目的 id：来回点时同一个项目会读好几次 */
    const openingRef = useRef(0)
    /** 每个 bot 的页面和每个会话里没发出去的文字，键见 textKey。只在切换画面时读，不影响显示，所以不用 state。关掉 App 就没了 */
    const unsentRef = useRef(new Map<string, string>())
    /** 打开的会话（SessionView.id）；null 表示停在 bot 自己的页面，那里用的是草稿会话 */
    const [openSessionId, setOpenSessionId] = useState<string | null>(null)
    /** 正在看项目的 Pull requests、Docs、Memory 或 Skills 页面；null 表示都不是，在看 bot 或会话 */
    const [asset, setAsset] = useState<Asset | null>(null)
    /** 在 Pull requests 页面上点开的是哪一个，PullRequestInfo.key */
    const [openPull, setOpenPull] = useState<string | null>(null)
    /** 哪个会话（SessionView.id）的右边打开着它的 PR，expand 是先展开哪一个 */
    const [chatPulls, setChatPulls] = useState<{ id: string; expand?: string } | null>(null)
    /** 第几次点侧栏的 Docs（或者聊天里的文档），用作页面的 key：每点一次都重新开始，就算正在看某一篇。start 是从哪一页开始，没有就是列表 */
    const [docsVisit, setDocsVisit] = useState<{ count: number; start?: DocsStart }>({ count: 0 })
    /** 每个项目没保存的文档，键是项目的 id。和 unsentRef 一样，关掉 App 就没了 */
    const docDraftsRef = useRef(new Map<string, DocDrafts>())
    /** 每个项目在 Memory 页面上没保存的那条，键是项目的 id。和 unsentRef 一样，关掉 App 就没了 */
    const memoryEditRef = useRef(new Map<string, MemoryEdit>())
    /** 打开或者关掉过几次共享。不看 project.shared 变没变：队友共享的内容拉下来就自动用上了，那里可能还是旧的 */
    const [sharingChanges, setSharingChanges] = useState(0)
    const [dialog, setDialog] = useState<'new' | 'settings' | 'delete' | 'new-bot' | 'edit-bot' | 'delete-bot' | 'delete-chat' | null>(null)
    /** 正要删除的会话（SessionView.id），配合 dialog 为 delete-chat 使用。它不一定是正打开着的那个 */
    const [deletingId, setDeletingId] = useState<string | null>(null)
    const chat = useSessions(openSessionId)

    const project = projects?.find((item) => item.id === projectId)
    const bot = bots.find((item) => item.id === botId)
    const ownSessions = chat.sessions.filter((session) => session.projectId === projectId)
    const session = ownSessions.find((item) => (openSessionId === null ? item.draft && item.botId === botId : item.id === openSessionId))

    const isChatShown = asset === null && session !== undefined && !session.draft
    const pulls = usePullRequests(project, {
        chat: isChatShown ? session.sessionId : undefined,
        running: isChatShown && session.running,
        chatOpen: isChatShown && chatPulls?.id === session.id,
        page: asset === 'pulls',
        opened: asset === 'pulls' ? (openPull ?? undefined) : undefined,
    })

    const merging: Merging = {
        projectId: project?.id ?? '',
        progressOf: pulls.progressOf,
        onMerge: pulls.merge,
        onForget: pulls.forgetFailure,
    }

    // 打开 App 时读一次项目。开发模式下 React 会故意执行两遍，isCurrent 让第一遍的结果作废，否则会启动两个 agent
    useEffect(() => {
        let ignore = false
        void loadProjects(() => !ignore)
        return () => {
            ignore = true
        }
    }, [])

    /** 读出所有项目，回到上次停的地方，没有就进入第一个。读取失败时不能当成"还没有项目"，用户会以为项目全没了 */
    async function loadProjects(isCurrent: () => boolean = () => true) {
        setLoadFailed(null)
        try {
            const loaded = await listProjects()
            if (!isCurrent()) return
            setProjects(loaded)
            const last = readLastPlace()
            const next = loaded.find((item) => item.id === last?.projectId) ?? loaded[0]
            if (next) void openProject(next, last?.botId)
        } catch (error) {
            console.error('[projects] loading failed:', error)
            if (isCurrent()) setLoadFailed({ kind: 'projects' })
        }
    }

    /** 放弃正在打开的项目，留在现在这个 */
    function cancelOpening() {
        openingRef.current += 1
    }

    /** 打开窗口。窗口操作的是现在这个项目和 bot，所以先放弃正在打开的，否则窗口开着时目标会变，可能删错 */
    function openDialog(next: typeof dialog) {
        cancelOpening()
        setDialog(next)
    }

    /** 进入某个项目：读出它的 bot 和会话，停在指定的 bot 的页面，没有指定或者已经删掉了就是 General */
    async function openProject(next: Project, nextBotId?: string) {
        cancelOpening()
        const opening = openingRef.current
        setLoadFailed(null)
        try {
            const [loaded, saved] = await Promise.all([listBots(next.id), listSessions(next.id)])
            if (openingRef.current !== opening) return
            chat.addSaved(next.id, saved)
            setBots(loaded)
            const nextBot = loaded.find((item) => item.id === nextBotId) ?? loaded[0]
            if (nextBot) showBot(next, nextBot)
        } catch (error) {
            console.error('[projects] opening failed:', error)
            if (openingRef.current !== opening) return
            // 照样进入这个项目，这样还能打开它的设置，或者换到别的项目
            chat.remove((item) => item.draft)
            setBots([])
            setProjectId(next.id)
            // 不再看着上一个项目的会话，它的 agent 才能关掉
            setOpenSessionId(null)
            setAsset(null)
            setLoadFailed({ kind: 'project', botId: nextBotId })
        }
    }

    /** 进入某个项目里某个 bot 的页面 */
    function showBot(next: Project, nextBot: Bot) {
        // 别的 bot 的草稿不留着：每个草稿背后都是一个 agent 进程
        chat.remove((item) => item.draft && !(item.projectId === next.id && item.botId === nextBot.id))
        setProjectId(next.id)
        setBotId(nextBot.id)
        setOpenSessionId(null)
        setAsset(null)
        saveLastPlace({ projectId: next.id, botId: nextBot.id })
        chat.openDraft(next, nextBot)
    }

    /** 打开项目的 Pull requests、Docs、Memory 或 Skills 页面。草稿不留着：回到 bot 的页面时会重新启动，那时带上的就是新的记忆、文档和 skill */
    function openAsset(next: Asset, start?: DocsStart) {
        cancelOpening()
        chat.remove((item) => item.draft)
        setOpenSessionId(null)
        setAsset(next)
        setOpenPull(null)
        if (next === 'docs') setDocsVisit(({ count }) => ({ count: count + 1, start }))
    }

    /** 打开一个会话，返回它的聊天记录什么时候读完 */
    function openSession(item: SessionView): Promise<void> {
        cancelOpening()
        chat.remove((item) => item.draft)
        setBotId(item.botId)
        setOpenSessionId(item.id)
        setAsset(null)
        saveLastPlace({ projectId: item.projectId, botId: item.botId })
        return chat.loadHistory(item.id)
    }

    /** 做过一个 PR 的会话，最近聊过的在前 */
    function sessionsOfPull(key: string): SessionView[] {
        const ids = pulls.data?.chats.filter((item) => item.key === key).map(({ sessionId }) => sessionId) ?? []
        return ownSessions.filter(({ sessionId }) => sessionId !== undefined && ids.includes(sessionId)).sort((a, b) => b.updatedAt - a.updatedAt)
    }

    function toPullChats(sessions: SessionView[]): PullChat[] {
        return sessions.flatMap((item) => {
            const owner = bots.find(({ id }) => id === item.botId)
            return owner ? [{ id: item.id, title: item.title, bot: owner, onOpen: () => void openSession(item) }] : []
        })
    }

    /** 除了这个会话，还有别的会话正在这个文件夹里干活。别的项目也可能用着同一个文件夹 */
    function isTaken(folder: string, sessionId: string | undefined): boolean {
        return chat.sessions.some((item) => item.running && item.sessionId !== sessionId && item.folders.some((own) => overlaps(own, folder)))
    }

    /** 在项目的列表里点了让 bot 去修：先到那个会话，再发出去 */
    async function askFixIn(item: SessionView, pr: PullRequestInfo, what: PullRequestFix['what']) {
        // 窗口窄时右边那一栏会盖住聊天，看不到 bot 在做什么
        setChatPulls(window.innerWidth < NARROW_WIDTH ? null : { id: item.id, expand: pr.key })
        await openSession(item)
        chat.send(item.id, fixMessage(pr, what), { key: pr.key, what })
    }

    /** 项目的列表里点开的一个。交给最近聊过的那个会话去修 */
    function pullItemOf(pr: PullRequestInfo): PaneItem {
        const sessions = sessionsOfPull(pr.key)
        const [latest] = sessions
        const owner = bots.find(({ id }) => id === latest?.botId)
        const place = pulls.data?.chats.find((item) => item.key === pr.key && item.sessionId === latest?.sessionId)
        const where = { branch: place?.branch, taken: place !== undefined && isTaken(place.folder, latest?.sessionId) }
        return {
            pr,
            fixer: pr.by === undefined && latest && owner && latest.status !== 'failed' ? { name: owner.name, busy: latest.running, wait: mustWait(pr, where), onFix: (what) => void askFixIn(latest, pr, what) } : undefined,
            notes: place && !latest?.running ? describePlace(pr, { folder: folderName(place.folder), ...where, bot: owner?.name, uncommitted: 0, ahead: 0 }) : [],
            worker: latest?.running ? owner?.name : where.taken ? 'Another chat' : undefined,
            chats: toPullChats(sessions),
        }
    }

    /**
     * 去看 bot 改过的一篇文档：改过的去历史里，展开那一版；新建的打开来看。它后来可能改了名、挪到了另一边，或者删掉了，所以要先找到。
     * 打不开时留在聊天里，返回原因
     */
    async function openSavedDoc(owner: Project, { title, shared, created, historyId, version }: SavedDoc): Promise<string | undefined> {
        cancelOpening()
        const opening = openingRef.current
        try {
            // 没记进历史的，只能按标题打开
            const found: FoundDoc | null = historyId === undefined ? { title, shared, deleted: false } : await findDoc(owner.id, historyId)
            if (found?.hidden) return HIDDEN_DOC[found.hidden]
            const docs = found?.deleted ? await listDeletedDocs(owner.id) : []
            // 等的时候去了别的地方
            if (openingRef.current !== opening) return undefined
            const deleted = docs.find((doc) => doc.id === historyId)
            const openVersion = created ? undefined : version
            if (deleted) openAsset('docs', { deleted, docs, version: openVersion })
            else if (found && !found.deleted) openAsset('docs', { doc: refOf(found), version: openVersion })
            // 团队的那份读不出来时，删掉的里面也没有它，不能说成是彻底删除了
            else return found ? 'This doc could not be opened. Try again.' : 'This doc has been deleted forever.'
        } catch (error) {
            console.error('[docs] finding a doc failed:', error)
            return 'This doc could not be opened. Try again.'
        }
        return undefined
    }

    /** 某个项目没保存的文档。页面直接改它，不用再交回来 */
    function docDraftsOf(id: string): DocDrafts {
        const drafts = docDraftsRef.current.get(id) ?? new DocDrafts()
        docDraftsRef.current.set(id, drafts)
        return drafts
    }

    function handleCreated(created: Project) {
        setDialog(null)
        setProjects((prev) => [...(prev ?? []), created])
        void openProject(created)
    }

    function handleChanged(changed: Project, sharingChanged: boolean) {
        setDialog(null)
        setProjects((prev) => (prev ?? []).map((item) => (item.id === changed.id ? changed : item)))
        // 草稿是用原来的文件夹、按原来有没有共享启动的，变了就换一个新的；已经聊过的会话不受影响
        if (sharingChanged) setSharingChanges((count) => count + 1)
        setOpenPull(null)
        // Docs 页面要是跟着重新开始，从列表开始：原来从聊天里点过来的那一篇，这时可能打不开了
        setDocsVisit(({ count }) => ({ count }))
        chat.remove((item) => item.draft && item.projectId === changed.id && (sharingChanged || !sameFolders(item.folders, changed.folders)))
        if (bot && openSessionId === null && asset === null) chat.openDraft(changed, bot)
    }

    function handleDeleted(deleted: Project) {
        setDialog(null)
        chat.remove((item) => item.projectId === deleted.id)
        const rest = (projects ?? []).filter((item) => item.id !== deleted.id)
        setProjects(rest)
        setProjectId(null)
        setAsset(null)
        setLoadFailed(null)
        if (rest[0]) void openProject(rest[0])
    }

    function handleBotSaved(owner: Project, saved: Bot) {
        setDialog(null)
        setBots((prev) => (prev.some((item) => item.id === saved.id) ? prev.map((item) => (item.id === saved.id ? saved : item)) : [...prev, saved]))
        // 草稿是按原来的设定启动的，换一个新的；已经聊过的会话不受影响
        chat.remove((item) => item.draft && item.projectId === owner.id && item.botId === saved.id)
        showBot(owner, saved)
    }

    function handleBotDeleted(owner: Project, deleted: Bot) {
        setDialog(null)
        chat.remove((item) => item.projectId === owner.id && item.botId === deleted.id)
        const rest = bots.filter((item) => item.id !== deleted.id)
        setBots(rest)
        if (rest[0]) showBot(owner, rest[0])
    }

    function handleChatDeleted(owner: Project, deleted: SessionView) {
        setDialog(null)
        chat.remove((item) => item.id === deleted.id)
        const owned = bots.find((item) => item.id === deleted.botId)
        if (deleted.id === openSessionId && owned) showBot(owner, owned)
    }

    /** 会话接不上了，换一个新的：回到 bot 的页面，没发出去的话放进输入框，包括发出后又接着写的 */
    function startOver(owner: Project, from: SessionView) {
        const key = `bot:${from.projectId}:${from.botId}`
        const texts = [unsentRef.current.get(key), chat.takeUnsent(from.id), unsentRef.current.get(textKey(from))]
        unsentRef.current.delete(textKey(from))
        unsentRef.current.set(key, texts.filter(Boolean).join('\n'))
        const next = bots.find((item) => item.id === from.botId)
        if (next) showBot(owner, next)
    }

    /** 用在 Docs 和 Memory 页面的 key 里：在那里打开或者关掉了共享，或者换了主文件夹，团队的也跟着变，要重新读。没共享的不用 */
    const teamKey = `${sharingChanges}:${project?.shared ? project.folders[0] : ''}`
    const deleting = ownSessions.find((item) => item.id === deletingId)
    /** 删除 bot 时会一起删掉的会话，写在确认窗口里。草稿不算，用户没见过它 */
    const chatCount = ownSessions.filter((item) => item.botId === botId && !item.draft).length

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
                                if (id === projectId) cancelOpening()
                                else if (next) void openProject(next)
                            }}
                            onSettings={() => openDialog('settings')}
                            onNew={() => openDialog('new')}
                        />
                    )
                }
                bots={bots}
                sessions={ownSessions}
                botId={botId}
                sessionId={openSessionId}
                asset={asset}
                pullsToFix={pulls.data ? countToFix(pulls.data) : 0}
                onNewBot={() => openDialog('new-bot')}
                onOpenBot={(id) => {
                    cancelOpening()
                    const next = bots.find((item) => item.id === id)
                    if (project && next) showBot(project, next)
                }}
                onOpenSession={(item) => void openSession(item)}
                onDeleteSession={(item) => {
                    setDeletingId(item.id)
                    openDialog('delete-chat')
                }}
                onOpenAsset={openAsset}
            />

            {asset === 'pulls' && project ? (
                <PullRequestsPage
                    key={project.id}
                    projectName={project.name}
                    data={pulls.data}
                    busy={pulls.busy}
                    onRefresh={() => void pulls.refresh({ list: true, ...(openPull !== null && { keys: [openPull] }) }, true)}
                    opened={openPull}
                    onOpen={setOpenPull}
                    itemOf={pullItemOf}
                    merging={merging}
                />
            ) : asset === 'docs' && project ? (
                <DocsPage
                    key={`${project.id}:${teamKey}:${docsVisit.count}`}
                    projectId={project.id}
                    projectName={project.name}
                    mainFolder={project.folders[0] ?? ''}
                    drafts={docDraftsOf(project.id)}
                    start={docsVisit.start}
                />
            ) : asset === 'memory' && project ? (
                <MemoryPage
                    key={`${project.id}:${teamKey}`}
                    projectId={project.id}
                    projectName={project.name}
                    mainFolder={project.folders[0] ?? ''}
                    initialEdit={memoryEditRef.current.get(project.id)}
                    onEditChange={(edit) => {
                        if (edit) memoryEditRef.current.set(project.id, edit)
                        else memoryEditRef.current.delete(project.id)
                    }}
                />
            ) : asset === 'skills' && project ? (
                // 文件夹也算进 key：在这个页面上改了项目的文件夹，自带的 skill 也跟着变，要重新找
                <SkillsPage key={[project.id, ...project.folders].join('\n')} projectId={project.id} projectName={project.name} />
            ) : session && project && bot ? (
                <ChatView
                    key={session.id}
                    session={session}
                    bot={bot}
                    onEditBot={() => openDialog('edit-bot')}
                    initialText={unsentRef.current.get(textKey(session)) ?? ''}
                    onTextChange={(text) => unsentRef.current.set(textKey(session), text)}
                    onSend={(text, fix) => {
                        chat.send(session.id, text, fix)
                        // 草稿发了第一条消息，就成了正式的会话，画面从 bot 的页面变成这个会话
                        setOpenSessionId(session.id)
                    }}
                    onStop={() => chat.stop(session.id)}
                    onRetry={() => chat.retry(session.id, project)}
                    onStartOver={() => startOver(project, session)}
                    onReload={() => void chat.loadHistory(session.id)}
                    onChoosePermission={(requestId, option) => chat.answerPermission(session, requestId, option)}
                    onUndoMemory={(changeId) => chat.undo(session.id, changeId)}
                    onMoveMemory={(changeId) => chat.moveSaved(session.id, changeId)}
                    onOpenDoc={(doc) => openSavedDoc(project, doc)}
                    onLoadChange={(changeId, file) => diffChange(session.projectId, session.sessionId ?? '', changeId, file)}
                    onUndoChanges={(changeId, redo) => chat.undoFiles(session.id, changeId, redo)}
                    onChangePermissionMode={(mode) => void chat.changeMode(session, mode)}
                    onChangeModel={(modelId) => void chat.changeModel(session, modelId)}
                    onChangeEffort={(effortId) => void chat.changeEffort(session, effortId)}
                    pulls={{
                        data: pulls.data,
                        busy: pulls.busy,
                        open: chatPulls?.id === session.id ? chatPulls : null,
                        onToggle: (open) => setChatPulls(open ? { id: session.id } : null),
                        onRefresh: () => session.sessionId !== undefined && void pulls.refresh({ chat: session.sessionId }, true),
                        onPushed: () => session.sessionId !== undefined && pulls.refreshAfterPush(session.sessionId),
                        isTaken: (folder) => isTaken(folder, session.sessionId),
                        merging,
                        otherChats: (key) => toPullChats(sessionsOfPull(key).filter(({ id }) => id !== session.id)),
                    }}
                />
            ) : (
                <main className="flex min-w-0 flex-1 flex-col">
                    <div className="h-13 shrink-0 [-webkit-app-region:drag]" />
                    {loadFailed?.kind === 'projects' && (
                        <EmptyState title="Your projects could not be loaded" action="Try again" onAction={() => void loadProjects()}>
                            They are still on this computer. Check that you can open the .agent-home folder in your home folder.
                        </EmptyState>
                    )}
                    {loadFailed?.kind === 'project' && project && (
                        <EmptyState title="This project could not be loaded" action="Try again" onAction={() => void openProject(project, loadFailed.botId)}>
                            It is still on this computer. Check that you can open the .agent-home folder in your home folder.
                        </EmptyState>
                    )}
                    {projects?.length === 0 && (
                        <EmptyState title="Create your first project" action="New project" onAction={() => openDialog('new')}>
                            A project keeps its folders and chats in one place. It can hold more than one folder.
                        </EmptyState>
                    )}
                </main>
            )}

            {dialog === 'new' && <ProjectDialog onSaved={handleCreated} onClose={() => setDialog(null)} />}
            {dialog === 'settings' && project && <ProjectDialog project={project} onSaved={handleChanged} onDelete={() => setDialog('delete')} onClose={() => setDialog(null)} />}
            {dialog === 'delete' && project && (
                <DeleteDialog kind="project" title={`Delete “${project.name}”?`} onDelete={() => window.agentHome?.deleteProject(project.id)} onDeleted={() => handleDeleted(project)} onClose={() => setDialog(null)}>
                    This removes the project with its bots, chats, memory, docs and list of skills from Agent Home. It cannot be undone. Your folders are not touched.
                </DeleteDialog>
            )}
            {(dialog === 'new-bot' || (dialog === 'edit-bot' && bot)) && project && (
                <BotDialog
                    projectId={project.id}
                    bot={dialog === 'edit-bot' ? bot : undefined}
                    bots={bots}
                    models={chat.models}
                    onAskModels={(agentId) => void chat.askModels(agentId)}
                    onSaved={(saved) => handleBotSaved(project, saved)}
                    onDelete={dialog === 'edit-bot' ? () => setDialog('delete-bot') : undefined}
                    onClose={() => setDialog(null)}
                />
            )}
            {dialog === 'delete-chat' && project && deleting && (
                <DeleteDialog
                    kind="chat"
                    title="Delete this chat?"
                    // 只存在于界面上的（从来没启动成功过）不用告诉主进程
                    onDelete={() => (deleting.sessionId ? window.agentHome?.deleteSession(project.id, deleting.sessionId) : undefined)}
                    onDeleted={() => handleChatDeleted(project, deleting)}
                    onClose={() => setDialog(null)}
                    note={`Files it changed stay as they are. ${AGENTS[deleting.agentId].name} keeps its own copy of the chat.`}
                >
                    “{deleting.title}” will be removed from Agent Home.{deleting.running && ' It is still running and will be stopped.'} This cannot be undone.
                </DeleteDialog>
            )}
            {dialog === 'delete-bot' && project && bot && (
                <DeleteDialog kind="bot" title={`Delete “${bot.name}”?`} onDelete={() => window.agentHome?.deleteBot(project.id, bot.id)} onDeleted={() => handleBotDeleted(project, bot)} onClose={() => setDialog(null)}>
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

/** 没发出去的文字按什么来记。草稿会换（改了 bot、离开又回来），所以 bot 的页面按 bot 记，不按会话记 */
function textKey(session: SessionView): string {
    return session.draft ? `bot:${session.projectId}:${session.botId}` : `session:${session.id}`
}
