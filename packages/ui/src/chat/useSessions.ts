import type { AgentId, AgentModel, Bot, CreateSessionResult, MemorySavedEvent, ModelSettings, MoveMemoryResult, PermissionMode, PermissionOption, Project, PullRequestFix, SavedSession, UndoChangesResult, UndoMemoryResult } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import type { AgentModels } from '../agents'
import { createSession, listModels, moveMemory, readSession, resumeSession, undoChanges, undoMemory } from '../bridge'
import {
    addUserMessage,
    applyEvent,
    changeModelSettings,
    changePermissionMode,
    choosePermission,
    draftSession,
    dropUnsentMessage,
    endTurnLocally,
    failSwitch,
    finishMove,
    finishStarting,
    finishUndo,
    finishUndoChanges,
    markSent,
    restoreHistory,
    retryStarting,
    savedSessionView,
    setHistoryState,
    setStatus,
    unsentMessage,
    type SessionView,
} from './chatState'

/**
 * 所有会话的数据，以及对它们的操作。App 用它，自己只管项目和当前显示哪个画面。
 *
 * "草稿"是还没发过消息的会话：打开 bot 的页面时就在后台启动好，这样模型菜单有内容可选，
 * 发第一条消息也不用等。有的 agent 不能提前启动，见 AGENTS 的 startsEarly。
 * 草稿不出现在侧栏里，发了消息才算正式的会话。每个启动了的草稿背后都有一个占两三百 MB 内存的 agent，
 * 所以离开 bot 的页面就要关掉（App 负责），同时最多只有一个。
 *
 * 下面的参数 id 都是界面自己的 id（SessionView.id），不是主进程给的 sessionId。
 * send、stop、retry 只收 id，自己去 latest 里找最新的会话：画面上那份可能慢一步，
 * 比如刚启动完、消息已经发出去了，按钮拿到的还是"启动中"的旧数据，会以为不用通知 agent 停下。
 *
 * agent 只在需要时运行：正在看的会话，或者正在干活的会话。聊完离开后就关掉，再发消息时恢复，它还记得之前的内容。
 *
 * @param viewedId 正在看的会话，停在 bot 的页面时是 null
 */
export function useSessions(viewedId: string | null) {
    const [sessions, setSessions] = useState<SessionView[]>([])
    /** 每个 agent 最近一次给出的模型列表，编辑 bot 时用。单独记下来：会话关掉以后还能用，不用等新的启动好 */
    const [models, setModels] = useState<AgentModels>({})
    /** 正在问的，免得来回切换 agent 时重复问 */
    const askingModels = useRef(new Set<AgentId>())
    /**
     * 和 state 一样的内容，但随时能读到最新的。启动会话要等几秒，等完以后函数里的 sessions 还是几秒前的旧数据。
     * 所以改数据一律用 update，不要直接用 setSessions，两份才不会不一致。
     */
    const latest = useRef<SessionView[]>([])
    function update(change: (sessions: SessionView[]) => SessionView[]) {
        latest.current = change(latest.current)
        setSessions(latest.current)
    }

    // 订阅 agent 的事件，所有会话共用这一个订阅。
    // 最后的 [] 表示只在组件第一次显示时执行一次；return 的是取消订阅的函数，组件卸载时由 React 调用
    useEffect(() => {
        return window.agentHome?.onSessionEvent((event) => update((prev) => applyEvent(prev, event)))
    }, [])

    // 关掉聊完了又没在看的会话的 agent，每个要占两三百 MB 内存。换画面、一轮结束时都会走到这里
    useEffect(() => {
        for (const { id, sessionId, status, running, draft } of latest.current) {
            if (status !== 'ready' || running || draft || id === viewedId || !sessionId) continue
            void window.agentHome?.closeSession(sessionId)
            update((prev) => setStatus(prev, id, 'idle'))
        }
    }, [sessions, viewedId])

    /** 把项目里保存过的会话放进列表。已经在列表里的不动：它可能正在运行 */
    function addSaved(projectId: string, saved: SavedSession[]) {
        update((prev) => [...prev, ...saved.filter(({ id }) => !prev.some((session) => session.sessionId === id)).map((item) => savedSessionView(projectId, item))])
    }

    /** 打开保存过的会话时读出聊天记录，只读一次；上次没读出来的再试 */
    async function loadHistory(id: string) {
        const session = find(id)
        if (!session?.sessionId || (session.history !== 'unloaded' && session.history !== 'failed')) return
        update((prev) => setHistoryState(prev, id, 'loading'))
        try {
            const entries = await readSession(session.projectId, session.sessionId)
            update((prev) => restoreHistory(prev, id, entries))
        } catch (error) {
            console.error('[sessions] reading the chat failed:', error)
            update((prev) => setHistoryState(prev, id, 'failed'))
        }
    }

    function find(id: string): SessionView | undefined {
        return latest.current.find((session) => session.id === id)
    }

    /** 启动 agent，把结果记到会话上：发过消息的恢复，其他的新建。会话在等待期间可能已经被丢弃 */
    async function launch({ id, sessionId, sent, projectId, botId, permissionMode = 'ask', modelSettings }: SessionView) {
        const started = sent && sessionId
            ? resumeSession(projectId, sessionId, { permissionMode, modelId: modelSettings?.modelId, effortId: modelSettings?.effortId })
            : createSession(projectId, botId)
        // 正常的失败会返回 ok: false；catch 防的是调用本身出错，不处理的话会一直停在"启动中"
        const result = await started.catch((error: unknown): CreateSessionResult => {
            console.error('[sessions] starting failed:', error)
            return { ok: false, error: 'The chat could not be started.' }
        })
        if (result.ok && result.modelSettings) rememberModels(result.agentId, result.modelSettings.models)
        if (!find(id)) {
            // 没人要这个会话了，不关掉的话 agent 进程会一直留着
            if (result.ok) void window.agentHome?.closeSession(result.sessionId)
            return
        }
        update((prev) => finishStarting(prev, id, result))
        // 启动期间用户已经发了消息，现在补发。读最新的数据：用户可能又点了停止
        const session = find(id)
        if (result.ok && session?.running) deliver(result.sessionId, session)
    }

    function rememberModels(agentId: AgentId, list: AgentModel[]) {
        setModels((prev) => ({ ...prev, [agentId]: list }))
    }

    /** 编辑 bot 时选了这个 agent，还不知道它有哪些模型的话去问一次。问不到也没关系，还能用默认的 */
    async function askModels(agentId: AgentId) {
        if (models[agentId] || askingModels.current.has(agentId)) return
        askingModels.current.add(agentId)
        try {
            const list = await listModels(agentId)
            // 问的时候可能有会话启动好了，以会话给的为准
            if (list) setModels((prev) => ({ [agentId]: list, ...prev }))
        } catch (error) {
            console.warn('[agents] could not list the models:', error)
        } finally {
            askingModels.current.delete(agentId)
        }
    }

    /** 把会话里还没交出去的那条消息交给主进程 */
    function deliver(sessionId: string, session: SessionView) {
        const message = unsentMessage(session)
        if (!message) return
        update((prev) => markSent(prev, session.id))
        window.agentHome?.sendPrompt(sessionId, message.text, message.fix).catch((error: unknown) => {
            // 消息没发出去，主进程就不会发 turn_end，要自己补一个，否则界面会一直显示 is working
            console.error('[sessions] sendPrompt failed:', error)
            update((prev) => endTurnLocally(prev, session.id, 'error'))
        })
    }

    /** 保证这个 bot 有一个草稿，没有就新建，能提前启动的马上启动 */
    function openDraft(project: Project, bot: Bot) {
        if (latest.current.some((session) => session.draft && session.projectId === project.id && session.botId === bot.id)) return
        const session = draftSession(project, bot)
        update((prev) => [...prev, session])
        if (session.status === 'starting') void launch(session)
    }

    /** 从界面上去掉符合条件的会话，并结束它们的 agent */
    function remove(matches: (session: SessionView) => boolean) {
        for (const session of latest.current.filter(matches)) {
            // 还在启动的，由 launch 在启动完以后关掉
            if (session.sessionId && session.status === 'ready') void window.agentHome?.closeSession(session.sessionId)
        }
        update((prev) => prev.filter((session) => !matches(session)))
    }

    /** fix 是点了按钮让 bot 去修一个 PR */
    function send(id: string, text: string, fix?: PullRequestFix) {
        // 上一轮还没结束时不能发，agent 不会收；聊天记录还没读出来时也不能，否则顺序会乱
        const before = find(id)
        if (!before || before.running || before.history) return
        update((prev) => addUserMessage(prev, id, text, fix))
        const session = find(id)
        if (!session) return
        if (session.status === 'ready' && session.sessionId) deliver(session.sessionId, session)
        if (session.status === 'idle') {
            update((prev) => setStatus(prev, id, 'starting'))
            void launch(session)
        }
        // 正在启动时先不发，launch 等启动好以后会补发
    }

    function stop(id: string) {
        const session = find(id)
        // 还在启动，消息没有发出去，直接在界面上结束。其他时候不改界面：真正停下来以后，主进程会发来 turn_end
        if (session?.status === 'ready' && session.sessionId) void window.agentHome?.cancelTurn(session.sessionId)
        else update((prev) => endTurnLocally(prev, id, 'cancelled'))
    }

    /** @param project 现在的项目：启动失败可能就是文件夹的问题，用户改好以后要用新的。保存过的会话始终用它自己的文件夹 */
    function retry(id: string, project: Project) {
        // 连点两下只算一次，否则会启动两个 agent，其中一个没人管
        const session = find(id)
        if (session?.status !== 'failed') return
        update((prev) => retryStarting(prev, id, session.sent ? undefined : project.folders))
        void launch(session)
    }

    function answerPermission(session: SessionView, requestId: string, option: PermissionOption) {
        if (!session.sessionId) return
        update((prev) => choosePermission(prev, session.id, requestId, option.id))
        void window.agentHome?.respondPermission(session.sessionId, requestId, option.id)
    }

    /** bot 存的某一条，用来告诉主进程要撤销或者挪哪一条。从最新的里面找：刚挪过的话，画面上那份可能还是挪之前的 */
    function findSavedMemory(id: string, changeId: string): { projectId: string; sessionId: string; saved: MemorySavedEvent } | undefined {
        const session = find(id)
        const item = session?.items.find((item) => item.kind === 'saved-memory' && item.id === changeId)
        if (!session?.sessionId || item?.kind !== 'saved-memory') return undefined
        return { projectId: session.projectId, sessionId: session.sessionId, saved: { type: 'memory_saved', changeId, change: item.change, ...(item.sharing && { sharing: true }) } }
    }

    /** 撤销 bot 对记忆的一次修改。agent 没有启动也可以 */
    async function undo(id: string, changeId: string) {
        const found = findSavedMemory(id, changeId)
        if (!found) return
        const result = await undoMemory(found.projectId, found.sessionId, found.saved).catch((error: unknown): UndoMemoryResult => ({ ok: false, error: String(error) }))
        if (!result.ok) console.error('[sessions] undoing a memory change failed:', result.error)
        update((prev) => finishUndo(prev, id, changeId, result))
    }

    /** 把 bot 存的一条记忆挪到另一边。agent 没有启动也可以 */
    async function moveSaved(id: string, changeId: string) {
        const found = findSavedMemory(id, changeId)
        if (!found) return
        const result = await moveMemory(found.projectId, found.sessionId, found.saved).catch((error: unknown): MoveMemoryResult => ({ ok: false, error: String(error) }))
        if (!result.ok) console.error('[sessions] moving a memory failed:', result.error)
        update((prev) => finishMove(prev, id, changeId, result))
    }

    /** 撤销一轮里一个仓库的改动，redo 是再改回来。agent 没有启动也可以 */
    async function undoFiles(id: string, changeId: string, redo: boolean) {
        const session = find(id)
        if (!session?.sessionId) return
        const result = await undoChanges(session.projectId, session.sessionId, changeId, redo).catch((error: unknown): UndoChangesResult => {
            console.error('[sessions] undoing the changes failed:', error)
            return { ok: false, problem: 'failed' }
        })
        update((prev) => finishUndoChanges(prev, id, changeId, redo, result))
    }

    /** 接不上的会话里那条没发出去的消息，拿出来放到新会话里发 */
    function takeUnsent(id: string): string {
        const session = find(id)
        const message = session && unsentMessage(session)
        if (!message) return ''
        update((prev) => dropUnsentMessage(prev, id))
        return message.text
    }

    /**
     * 切换权限模式。等主进程确认切换成功才更新界面，失败时按钮仍显示原来的模式，并提示用户没有换成。
     * agent 没有启动（包括启动失败）时只记在界面上，恢复时会带过去。
     */
    async function changeMode({ id, sessionId, status }: SessionView, mode: PermissionMode) {
        if (status === 'idle' || status === 'failed') return update((prev) => changePermissionMode(prev, id, mode))
        try {
            // 正在启动时用的是切换之前的设定，这时换不了
            if (status !== 'ready' || !sessionId) throw new Error('The agent is not ready')
            await window.agentHome?.setPermissionMode(sessionId, mode)
            update((prev) => changePermissionMode(prev, id, mode))
        } catch (error) {
            console.error('[sessions] setPermissionMode failed:', error)
            update((prev) => failSwitch(prev, id, 'permissionMode'))
        }
    }

    /** 切换模型。规则和 changeMode 相同 */
    function changeModel(session: SessionView, modelId: string) {
        const { modelSettings } = session
        const efforts = modelSettings?.models.find((model) => model.id === modelId)?.efforts ?? []
        // 原来的强度新模型不支持时先空着，恢复后由 agent 决定
        const effortId = efforts.find((effort) => effort.id === modelSettings?.effortId)?.id
        return switchModel(session, modelSettings && { ...modelSettings, modelId, efforts, effortId }, (sessionId) => window.agentHome?.setModel(sessionId, modelId))
    }

    /** 切换推理强度。规则和 changeMode 相同 */
    function changeEffort(session: SessionView, effortId: string) {
        return switchModel(session, session.modelSettings && { ...session.modelSettings, effortId }, (sessionId) => window.agentHome?.setEffort(sessionId, effortId))
    }

    /** 模型和推理强度的切换共用。expected 是 agent 没有启动时，直接记在界面上的设置 */
    async function switchModel({ id, sessionId, agentId, status }: SessionView, expected: ModelSettings | undefined, change: (sessionId: string) => Promise<ModelSettings> | undefined) {
        if (status === 'idle' || status === 'failed') {
            if (expected) update((prev) => changeModelSettings(prev, id, expected))
            return
        }
        try {
            if (status !== 'ready' || !sessionId) throw new Error('The agent is not ready')
            const settings = await change(sessionId)
            if (!settings) return
            rememberModels(agentId, settings.models)
            update((prev) => changeModelSettings(prev, id, settings))
        } catch (error) {
            console.error('[sessions] switching model failed:', error)
            update((prev) => failSwitch(prev, id, 'model'))
        }
    }

    return { sessions, models, askModels, addSaved, loadHistory, openDraft, remove, send, stop, retry, takeUnsent, answerPermission, undo, moveSaved, undoFiles, changeMode, changeModel, changeEffort }
}
