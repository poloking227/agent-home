import { randomUUID } from 'node:crypto'
import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { AgentId, Bot, CreateSessionResult, DiffLine, GitDoneEvent, HistoryEntry, ModelSettings, MoveMemoryResult, PermissionMode, PullRequestFix, SavedSession, SessionChoice, SessionEvent, UndoChangesResult, UndoMemoryResult } from '@agent-home/core'
import {
    addReverted,
    AgentSession,
    Briefing,
    chatInstructions,
    describeMissing,
    findGitDone,
    findReverted,
    gitDoneNote,
    isMemoryChange,
    isPermissionMode,
    opensPullRequest,
    ProjectTools,
    removeOldSnapshots,
    revertedNote,
    SessionGoneError,
    TurnChanges,
    type KnownNotes,
    type NamedFolder,
    type ProjectNotes,
    type Reverted,
    type RunningTurn,
    type SessionOptions,
    type SessionRecorder,
    type StoredSession,
    type Writer,
} from '@agent-home/core/node'
import { botStore } from './bots'
import { docsForAgent, docStore } from './docs'
import { memoryForAgent, memoryStore } from './memory'
import { projectStore } from './projects'
import { readFix } from './pullRequests'
import { sessionStore } from './sessionStore'
import { skillsForAgent } from './skills'

/**
 * 主进程里的会话管理：把 core 的 AgentSession 接到 IPC 上。
 * 网页通过 window.agentHome 的会话方法（见 core 的 AgentHomeApi）调到这里，
 * 会话产生的事件用 webContents.send 推回发起它的那个窗口。
 */

/** 推送事件用的频道。preload 用 ipcRenderer.on 监听同一个名字，两边要一致 */
const SESSION_EVENT_CHANNEL = 'agent-home:session-event'

/** 会话属于谁，正在启动的和已经开着的都有 */
type SessionInfo = {
    /** 主进程生成的 sessionId，也是保存时的文件夹名 */
    id: string
    /** 发起这个会话的窗口（的网页内容）。事件只推给它，也只有它能操作这个会话 */
    owner: WebContents
    projectId: string
    botId: string
    /** 用户撤销了、还没告诉 agent 的改动，键是改动的 id。正在启动的也要有：那时也能撤销 */
    reverted: Map<string, Reverted>
    /** 用户在 App 里提交、推送、开了 PR，还没告诉 agent 的，先发生的在前 */
    gitDone: GitDoneEvent[]
}

/** 一个开着的会话 */
type OpenSession = SessionInfo & {
    session: AgentSession
    agentId: AgentId
    /** bot 的职责，第一次保存时要写下来。没写职责的没有 */
    role?: string
    /** agent 改记忆和文档用的工具，每一轮开始时要告诉它 */
    tools: ProjectTools
    /** agent 知道的是哪一份记忆、文档列表和 skill 列表 */
    briefing: Briefing
    permissionMode: PermissionMode
    /** 把事件记下来并推给网页 */
    send: (event: SessionEvent['event']) => void
    /** 写聊天记录用。还没发过消息的会话不保存，这时没有 */
    recorder?: SessionRecorder
    /** 正在为发消息做准备（保存会话），消息还没交给 agent。这期间用户点了停止就变成 stopped */
    preparing?: 'waiting' | 'stopped'
    /** 准备的时候用户点了停止，不用再等网上的东西 */
    stopPreparing?: () => void
    /** 正在进行的这一轮，结束时用它比较出改了哪些文件 */
    turn?: RunningTurn
    /** 这一轮里 bot 用来开 PR 的命令，键是 toolCallId。失败了的 done 是 false */
    openCommands?: Map<string, { command: string; done: boolean }>
    /** 跟着这一轮的消息告诉 agent 的撤销和提交。这一轮正常结束，才算它知道了 */
    telling?: { reverted: [string, Reverted][]; gitDone: GitDoneEvent[] }
    /** agent 说这一轮结束了，但是还在比较改了哪些文件，等比较完再告诉网页 */
    ending?: Extract<SessionEvent['event'], { type: 'turn_end' }>
    /** 会话、bot 或项目被删掉了，不只是关闭 */
    deleted?: boolean
}

/** 启动一个会话要用的设定 */
type SessionPlan = {
    /** 给 agent 的说明和工具由 startSession 加上 */
    options: Omit<SessionOptions, 'instructions' | 'tools' | 'namedFolders'>
    /** bot 的职责 */
    role?: string
    /** 恢复会话时，agent 上次知道的记忆、文档列表和 skill 列表，null 是说不准。新会话没有 */
    known?: KnownNotes
}

/** 比较每一轮改了哪些文件，撤销也在这里。所有会话共用一个，才知道有没有别的会话在同一个仓库里干活 */
export const turnChanges = new TurnChanges()

/** 所有开着的会话，键是 sessionId */
const sessions = new Map<string, OpenSession>()

/**
 * 正在启动、还没有放进 sessions 的会话，键用来中途放弃启动。
 * 启动要几秒，这期间窗口可能关闭或刷新、项目或 bot 可能被删除，要能找到它们并结束进程。
 */
const startingSessions = new Map<AbortController, SessionInfo>()

/**
 * 发过消息、但没能保存的会话（比如磁盘满了），键是 sessionId。
 * 聊完离开后 agent 会关掉，恢复时要用这些信息。只在 App 开着时有用。
 */
const unsaved = new Map<string, StoredSession>()

/** 还没写完的保存操作，退出 App 前要等它们 */
const pendingWrites = new Set<Promise<void>>()

/** 已经监听过的窗口，避免同一个窗口重复监听 */
const watchedOwners = new WeakSet<WebContents>()

/**
 * 登记会话相关的 IPC 频道，并在 App 退出时关闭所有会话。
 * 要在创建窗口之前调用（和 ping、pick-folder 一样），网页一加载就可能发请求。
 */
export function registerSessionHandlers(): void {
    void removeOldSnapshots()

    ipcMain.handle('agent-home:create-session', async (event, projectId: unknown, botId: unknown): Promise<CreateSessionResult> => {
        if (typeof projectId !== 'string' || typeof botId !== 'string') {
            return { ok: false, error: 'Invalid project or bot' }
        }
        return startSession({ id: randomUUID(), owner: event.sender, projectId, botId, reverted: new Map(), gitDone: [] }, async () => {
            const project = await projectStore.get(projectId)
            if (!project) throw new Error('This project no longer exists.')
            const bot = await botStore.get(projectId, botId)
            if (!bot) throw new Error('This bot no longer exists.')
            // 保存之后文件夹可能被移走，或者符号链接指到了别处，启动前再检查一遍
            const problem = await findFolderProblem(project.folders)
            if (problem) throw new Error(`${problem} You can change the folders in Project settings.`)
            return { options: { agentId: bot.agentId, folders: project.folders, permissionMode: bot.permissionMode, modelId: bot.modelId, effortId: bot.effortId }, role: toInstructions(bot) }
        })
    })

    ipcMain.handle('agent-home:resume-session', async (event, projectId: unknown, sessionId: unknown, choice: unknown): Promise<CreateSessionResult> => {
        if (typeof projectId !== 'string' || typeof sessionId !== 'string' || !isSessionChoice(choice)) {
            return { ok: false, error: 'Invalid chat' }
        }
        // 同一个会话同时只能有一个 agent，否则两边会各聊各的，记录也会混在一起
        if (sessions.has(sessionId) || [...startingSessions.values()].some((item) => item.id === sessionId)) {
            return { ok: false, error: 'This chat is already open.' }
        }
        // 是哪个 bot 要读了文件才知道。但登记不能等：读的时候窗口也可能刷新，那样就找不到它了
        const info: SessionInfo = { id: sessionId, owner: event.sender, projectId, botId: '', reverted: new Map(), gitDone: [] }
        return startSession(info, async () => {
            const saved = (await sessionStore.get(projectId, sessionId)) ?? unsaved.get(sessionId)
            if (!saved) throw new Error('This chat no longer exists.')
            info.botId = saved.botId
            const problem = await findFolderProblem(saved.folders)
            if (problem) throw new Error(`${problem} Put it back, then try again.`)
            const options = { ...choice, agentId: saved.agentId, folders: saved.folders, resumeId: saved.agentSessionId }
            // 没有这一项的是加这个功能之前保存的，就是什么都没告诉过它。null 是说不准，要原样留着
            const { memory = '', docs = '', skills = '', saving = '', docsFolder } = saved
            // 没有启动期间，用户可能撤销过改动，或者提交过。读不出来就不说，不能因为这个就接不上
            const history = await sessionStore.readHistory(projectId, sessionId).catch(() => [])
            // 读的时候又撤销了的，以那次为准
            for (const [changeId, item] of findReverted(history)) if (!info.reverted.has(changeId)) info.reverted.set(changeId, item)
            // 读的时候又提交了的，可能两边都有
            info.gitDone = [...findGitDone(history).filter(({ id }) => !info.gitDone.some((item) => item.id === id)), ...info.gitDone]
            return { options, role: saved.instructions, known: { memory, docs, skills, saving, docsFolder } }
        })
    })

    ipcMain.handle('agent-home:list-sessions', async (_event, projectId: unknown): Promise<SavedSession[]> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return sessionStore.list(projectId)
    })

    ipcMain.handle('agent-home:read-session', async (_event, projectId: unknown, sessionId: unknown): Promise<HistoryEntry[]> => {
        if (typeof projectId !== 'string' || typeof sessionId !== 'string') throw new Error('Invalid session')
        return sessionStore.readHistory(projectId, sessionId)
    })

    ipcMain.handle('agent-home:delete-session', async (_event, projectId: unknown, sessionId: unknown): Promise<void> => {
        if (typeof projectId !== 'string' || typeof sessionId !== 'string') return
        // 先删再关，原因和删除项目时一样
        await sessionStore.delete(projectId, sessionId)
        unsaved.delete(sessionId)
        closeWhere((item) => item.id === sessionId && item.projectId === projectId, 'The chat was deleted', true)
    })

    ipcMain.handle('agent-home:send-prompt', async (event, sessionId: unknown, text: unknown, fix: unknown) => {
        const open = requireSession(event, sessionId)
        if (typeof text !== 'string' || (fix !== undefined && !isPullRequestFix(fix))) {
            throw new Error('Invalid message text')
        }
        if (open.preparing || open.turn || open.session.busy) throw new Error('The previous turn is still running')
        open.preparing = 'waiting'
        const stop = new Promise<undefined>((resolve) => (open.stopPreparing = () => resolve(undefined)))
        const [turn, memory, docs, skills, docsFolder, isCommand, fixNote] = await Promise.all([
            turnChanges.begin(open.session.folders),
            memoryForAgent(open.projectId),
            docsForAgent(open.projectId),
            skillsForAgent(open.projectId, open.session.folders),
            docStore.folderForAgent(open.projectId),
            open.session.isCommand(text),
            fix && Promise.race([readFix(open.projectId, open.id, fix), stop]),
            saveMessage(open, text),
        ])
        // 重新读一遍再清掉：等待期间用户可能点了停止
        const stopped = isStopped(open)
        open.preparing = undefined
        if (stopped || sessions.get(open.id) !== open) await turnChanges.cancel(turn)
        if (sessions.get(open.id) !== open) {
            // 保存期间会话被删掉了，刚存的也要删。只是窗口关了的话留着，下次打开会写明没跑完
            if (open.deleted) await sessionStore.delete(open.projectId, open.id)
            throw new Error('The session was closed')
        }
        if (stopped) {
            open.send({ type: 'turn_end', reason: 'cancelled' })
            return
        }
        // 命令不能带，留到下一条消息。读不出来时照常发，agent 仍然用它知道的那份
        // 只有团队的那份读不出来也算：只发自己的话，agent 会以为团队的都没有了
        const latest = { memory: memory.sharedFailed ? undefined : memory.text, docs: docs.sharedFailed ? undefined : docs.text, skills: skills?.list }
        const update = isCommand ? undefined : changeBriefing(open, () => open.briefing.update(latest))
        for (const event of update?.events ?? []) open.send(event)
        if (fix && fixNote && fix.what !== 'conflicts') open.send({ type: 'fix_sent', what: fix.what, count: fixNote.count })
        if (skills) open.session.namedFolders = namedFoldersOf([docsFolder, docs.teamFolder], skills.folders)
        // 命令同样不能带，留到下一条
        const telling = isCommand ? { reverted: [], gitDone: [] } : { reverted: [...open.reverted], gitDone: open.gitDone }
        const note = [update?.note, revertedNote(telling.reverted.map(([, item]) => item)), gitDoneNote(telling.gitDone), fixNote?.note].filter((part) => part !== undefined).join('\n\n') || undefined
        open.tools.startTurn()
        open.turn = turn
        open.openCommands = new Map()
        open.telling = telling
        // 不等这一轮结束就返回，进展都通过事件推给网页。
        // prompt 只在"上一轮没结束又发消息"时才会失败，网页正常不会这样做，记一条日志即可。
        open.session.prompt(text, note).catch((error: unknown) => {
            console.error('[sessions] sendPrompt failed:', error)
        })
    })

    ipcMain.handle('agent-home:undo-memory', async (_event, projectId: unknown, sessionId: unknown, saved: unknown): Promise<UndoMemoryResult> => {
        const { changeId, change } = (saved ?? {}) as Record<string, unknown>
        if (typeof projectId !== 'string' || typeof sessionId !== 'string' || typeof changeId !== 'string' || !isMemoryChange(change)) return { ok: false, error: 'Invalid memory change' }
        try {
            // 会话没有开着也要记下来，下次打开才知道已经撤销了。没保存过的会话没有聊天记录，写不进去，忽略就好
            const recorder = sessions.get(sessionId)?.recorder ?? sessionStore.recorder(projectId, sessionId)
            const result = await memoryStore.undo(projectId, change)
            if (result.ok) recorder.add({ type: 'memory_undone', changeId })
            return result
        } catch (error) {
            console.error('[sessions] undoing a memory change failed:', error)
            return { ok: false, error: 'The memory could not be changed.' }
        }
    })

    ipcMain.handle('agent-home:move-memory', async (_event, projectId: unknown, sessionId: unknown, saved: unknown): Promise<MoveMemoryResult> => {
        const { changeId, change } = (saved ?? {}) as Record<string, unknown>
        if (typeof projectId !== 'string' || typeof sessionId !== 'string' || typeof changeId !== 'string' || !isMemoryChange(change)) return { ok: false, error: 'Invalid memory change' }
        try {
            // 会话没有开着也要记下来，和撤销时一样
            const recorder = sessions.get(sessionId)?.recorder ?? sessionStore.recorder(projectId, sessionId)
            const result = await memoryStore.move(projectId, change)
            if (result.ok) recorder.add({ type: 'memory_moved', changeId, change: result.change })
            return result
        } catch (error) {
            console.error('[sessions] moving a memory failed:', error)
            return { ok: false, error: 'The memory could not be moved.' }
        }
    })

    ipcMain.handle('agent-home:diff-change', async (_event, projectId: unknown, sessionId: unknown, changeId: unknown, file: unknown): Promise<DiffLine[]> => {
        const folder = changesFolderOf(projectId, sessionId)
        if (folder === undefined || typeof changeId !== 'string' || typeof file !== 'number') throw new Error('Invalid changes')
        return turnChanges.diff(folder, changeId, file)
    })

    ipcMain.handle('agent-home:undo-changes', async (_event, projectId: unknown, sessionId: unknown, changeId: unknown, redo: unknown): Promise<UndoChangesResult> => {
        const folder = changesFolderOf(projectId, sessionId)
        if (folder === undefined || typeof projectId !== 'string' || typeof sessionId !== 'string' || typeof changeId !== 'string' || typeof redo !== 'boolean') return { ok: false, problem: 'failed' }
        const { result, files } = await turnChanges.apply(folder, changeId, redo)
        if (!result.ok) return result
        // 会话没有开着也要记下来，和撤销记忆时一样。开着的还要告诉 agent，没开着的恢复时会从聊天记录里找出来
        const open = sessions.get(sessionId)
        const recorder = open?.recorder ?? sessionStore.recorder(projectId, sessionId)
        recorder.add({ type: redo ? 'changes_redone' : 'changes_undone', changeId })
        const info = open ?? [...startingSessions.values()].find((item) => item.id === sessionId)
        if (info) addReverted(info.reverted, changeId, { files, undone: !redo })
        return result
    })

    ipcMain.handle('agent-home:respond-permission', (event, sessionId: unknown, requestId: unknown, optionId: unknown) => {
        if (typeof requestId !== 'string' || typeof optionId !== 'string') return
        const open = findSession(event, sessionId)
        if (open?.session.respondPermission(requestId, optionId)) open.recorder?.add({ type: 'permission_answer', requestId, optionId })
    })

    ipcMain.handle('agent-home:set-permission-mode', async (event, sessionId: unknown, mode: unknown) => {
        const open = requireSession(event, sessionId)
        if (!isPermissionMode(mode)) {
            throw new Error(`Invalid permission mode: ${String(mode)}`)
        }
        await open.session.setPermissionMode(mode)
        open.permissionMode = mode
        saveSettings(open)
    })

    // 只检查类型：有哪些模型只有 agent 知道，不认识的值它会拒绝
    ipcMain.handle('agent-home:set-model', async (event, sessionId: unknown, modelId: unknown): Promise<ModelSettings> => {
        const open = requireSession(event, sessionId)
        if (typeof modelId !== 'string') {
            throw new Error('Invalid model')
        }
        const settings = await open.session.setModel(modelId)
        saveSettings(open)
        return settings
    })

    ipcMain.handle('agent-home:set-effort', async (event, sessionId: unknown, effortId: unknown): Promise<ModelSettings> => {
        const open = requireSession(event, sessionId)
        if (typeof effortId !== 'string') {
            throw new Error('Invalid reasoning effort')
        }
        const settings = await open.session.setEffort(effortId)
        saveSettings(open)
        return settings
    })

    ipcMain.handle('agent-home:cancel-turn', (event, sessionId: unknown) => {
        const open = findSession(event, sessionId)
        if (open?.preparing) {
            open.preparing = 'stopped'
            open.stopPreparing?.()
        } else open?.session.cancel()
    })

    ipcMain.handle('agent-home:close-session', (event, sessionId: unknown) => {
        if (findSession(event, sessionId)) {
            closeSession(sessionId as string)
        }
    })

    // 退出 App 时结束所有 agent 进程，不留在后台
    app.on('will-quit', (event) => {
        closeWhere(() => true, 'The app is quitting')
        if (pendingWrites.size === 0) return
        // 刚换的模型、权限可能还在写，写完再退出。最多等 2 秒，不能因为磁盘卡住就退不掉
        event.preventDefault()
        void Promise.race([Promise.allSettled(pendingWrites), new Promise((resolve) => setTimeout(resolve, 2_000))]).then(() => {
            pendingWrites.clear()
            app.quit()
        })
    })
}

/**
 * 启动 agent 并登记会话，新建和恢复共用。失败时返回说明，不抛异常。
 * @param prepare 读出启动要用的设定，读不出来时抛出错误，说明会直接给用户看
 */
async function startSession(info: SessionInfo, prepare: () => Promise<SessionPlan>): Promise<CreateSessionResult> {
    const { id, owner } = info
    const send: OpenSession['send'] = (agentEvent) => {
        // 关闭以后就不再记录了：App 退出时中断的那一轮，不能记成用户自己点了停止
        const open = sessions.get(id)
        // 先比较出改了哪些文件，再告诉网页这一轮结束了：晚了的话，用户可能已经发了下一条，这些改动就不知道算哪一轮的
        if (open?.turn && !open.ending && agentEvent.type === 'turn_end') return void track(endTurn(open, open.turn, agentEvent))
        open?.recorder?.add(agentEvent)
        if (open) noteOpenCommand(open, agentEvent)
        if (open && agentEvent.type === 'turn_end') changeBriefing(open, () => open.briefing.turnEnded(agentEvent.reason))
        // 窗口关掉后 webContents 就销毁了，再 send 会报错
        if (owner.isDestroyed()) return
        const message: SessionEvent = { sessionId: id, event: agentEvent }
        owner.send(SESSION_EVENT_CHANNEL, message)
    }

    // 这几行要在第一个 await 之前：之后的任何时候窗口关闭、刷新，项目或 bot 被删除，都能找到它并停下来
    closeSessionsWhenPageGone(owner)
    const starting = new AbortController()
    startingSessions.set(starting, info)
    try {
        const { options, role, known } = await prepare()
        const [memory, docs, skills, docsFolder] = await Promise.all([
            memoryForAgent(info.projectId),
            docsForAgent(info.projectId),
            skillsForAgent(info.projectId, options.folders),
            docStore.folderForAgent(info.projectId),
        ])
        starting.signal.throwIfAborted()
        // 恢复的会话也用现在的：agent 暂时还是照以前的做，但压缩聊天内容以后，会用这里的重新开头
        // 团队的那份读不出来时，新会话只带自己的；恢复的还是用它知道的那份，说不准它知道哪份时才只带自己的
        const memoryAtStart = (known && memory.sharedFailed ? known.memory : undefined) ?? memory.text ?? known?.memory ?? ''
        const docsAtStart = (known && docs.sharedFailed ? known.docs : undefined) ?? docs.text ?? known?.docs ?? ''
        const atStart: ProjectNotes = { memory: memoryAtStart, docs: docsAtStart, skills: skills?.list ?? known?.skills ?? '' }
        const tools = new ProjectTools({
            projectId: info.projectId,
            memory: memoryStore,
            docs: docStore,
            sharing: memory.sharing,
            mainFolder: options.folders[0] ?? '',
            botName: async () => (await botStore.get(info.projectId, info.botId))?.name ?? '',
            onSaved: (event, written) => {
                const open = sessions.get(id)
                if (open && written) changeBriefing(open, () => open.briefing.wrote(written))
                send(event)
            },
        })
        const instructions = (hasTools: boolean): string | undefined => chatInstructions(role, atStart, docsFolder, hasTools, memory.sharing)
        const session = await AgentSession.start({ ...options, instructions, tools: tools.tools, namedFolders: namedFoldersOf([docsFolder, docs.teamFolder], skills?.folders) }, send, starting.signal)
        const { permissionMode } = options
        // 上次没存上的，等下次发消息时再试着保存
        const saved = options.resumeId !== undefined && !unsaved.has(id)
        const recorder = saved ? sessionStore.recorder(info.projectId, id) : undefined
        const open: OpenSession = { ...info, session, agentId: options.agentId, role, tools, briefing: new Briefing(docsFolder, atStart, session.hasTools, known, memory.sharing), permissionMode, send, recorder }
        session.onCompacted = () => changeBriefing(open, () => open.briefing.compacted())
        sessions.set(id, open)
        // 恢复的会话还记得上次那份，不算没带上
        const missing = known ? undefined : describeMissing({ memory: memory.text, 'shared memory': !memory.sharedFailed, docs: docs.text, 'shared docs': !docs.sharedFailed, skills })
        const notice = [missing, session.notice].filter(Boolean).join(' ') || undefined
        return { ok: true, sessionId: id, agentId: options.agentId, permissionMode, modelSettings: session.modelSettings, notice }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return error instanceof SessionGoneError ? { ok: false, error: message, gone: true } : { ok: false, error: message }
    } finally {
        startingSessions.delete(starting)
    }
}

/** bot 运行了开 PR 的命令，运行成功的才算。标题可能后来才补全 */
function noteOpenCommand({ openCommands }: OpenSession, event: SessionEvent['event']): void {
    if (!openCommands || (event.type !== 'tool_call' && event.type !== 'tool_call_update')) return
    const known = openCommands.get(event.toolCallId)
    const isRun = event.kind === 'run' && event.title !== undefined && opensPullRequest(event.title)
    if (known || isRun) openCommands.set(event.toolCallId, { command: isRun ? (event.title ?? '') : (known?.command ?? ''), done: event.status === undefined ? (known?.done ?? false) : event.status === 'completed' })
}

/** 一轮结束了：告诉网页改了哪些文件，再告诉它这一轮结束 */
async function endTurn(open: OpenSession, turn: RunningTurn, end: NonNullable<OpenSession['ending']>): Promise<void> {
    open.ending = end
    // 要在比较改动之前：比较完就能再撤销了，那次还没告诉 agent
    markTold(open, end.reason)
    const [events, work] = await Promise.all([turnChanges.finish(turn, open.recorder && sessionStore.changesFolder(open.projectId, open.id)), turnChanges.findWork(turn, [...(open.openCommands?.values() ?? [])].filter(({ done }) => done).map(({ command }) => command))])
    // 等的时候关掉了：closeSession 已经记下来了，网页也不在等。再发的话，可能会打断刚接上的下一轮
    if (sessions.get(open.id) !== open) return
    for (const event of work) open.recorder?.add(event)
    for (const event of events) open.send(event)
    open.send(end)
    open.turn = undefined
    open.ending = undefined
}

/** 跟着这一轮的消息发出去的撤销和提交，agent 都知道了。出错和停止时说不准它收到没有，下一条消息再说一次，和记忆一样 */
function markTold(open: OpenSession, reason: NonNullable<OpenSession['ending']>['reason']): void {
    const { reverted: sent, gitDone } = (reason !== 'error' && reason !== 'cancelled' && open.telling) || { reverted: [], gitDone: [] }
    open.telling = undefined
    if (gitDone.length > 0) {
        // 这一轮进行的时候也能推送，那些还没有说过
        open.gitDone = open.gitDone.filter((item) => !gitDone.includes(item))
        open.recorder?.add({ type: 'git_told', ids: gitDone.map(({ id }) => id) })
    }
    // 这期间又改回来的，还没有说过
    const told = sent.filter(([changeId, item]) => open.reverted.get(changeId) === item).map(([changeId]) => changeId)
    if (told.length === 0) return
    for (const changeId of told) open.reverted.delete(changeId)
    open.recorder?.add({ type: 'undo_told', changeIds: told })
}

/** 会话能用的文件夹，以及写提交信息用哪个 agent 和模型。没有这个会话时是 undefined */
export async function findSessionSetup(projectId: string, sessionId: string): Promise<(Writer & { folders: string[] }) | undefined> {
    const open = sessions.get(sessionId)
    if (open?.projectId === projectId) return { folders: open.session.folders, agentId: open.agentId, modelSettings: open.session.modelSettings }
    const saved = (await sessionStore.get(projectId, sessionId)) ?? unsaved.get(sessionId)
    return saved && { folders: saved.folders, agentId: saved.agentId, modelSettings: saved.modelSettings }
}

/** Omit 会把几种合成一种，要分开算 */
type Unnamed<T> = T extends unknown ? Omit<T, 'type' | 'id' | 'at'> : never

/** 记下用户在 App 里提交、推送、开 PR 或者合并了，下一条消息告诉 agent。会话不用开着，和撤销改动时一样。记不下来也不影响：已经做完了，只是 agent 不知道 */
export function recordGitDone(projectId: string, sessionId: string, done: Unnamed<GitDoneEvent>): void {
    try {
        const event: GitDoneEvent = { type: 'git_done', id: randomUUID(), at: Date.now(), ...done }
        const open = sessions.get(sessionId)
        const recorder = open?.recorder ?? sessionStore.recorder(projectId, sessionId)
        recorder.add(event)
        const info = open ?? [...startingSessions.values()].find((item) => item.id === sessionId)
        if (info) info.gitDone = [...info.gitDone, event]
    } catch (error) {
        console.error('[sessions] could not record what was done with Git:', error)
    }
}

/** 会话放改动的文件夹。参数来自网页，格式不对时是 undefined */
function changesFolderOf(projectId: unknown, sessionId: unknown): string | undefined {
    return typeof projectId === 'string' && typeof sessionId === 'string' ? sessionStore.changesFolder(projectId, sessionId) : undefined
}

/** 步骤里要换成名字的文件夹：项目的文档，自己的和团队的写法一样，和选用的 skill */
function namedFoldersOf(docsFolders: (string | undefined)[], skillFolders: NamedFolder[] = []): NamedFolder[] {
    // 用户代码里也可能有 docs 文件夹，只写 docs 的话分不清
    return [...docsFolders.flatMap((folder) => (folder === undefined ? [] : [{ folder, name: 'Project docs' }])), ...skillFolders]
}

/** 用函数来读：直接比较的话，TypeScript 会认为 await 前后的值没有变 */
function isStopped(open: OpenSession): boolean {
    return open.preparing === 'stopped'
}

/** 发消息之前先存下它：第一次发消息时新建会话，之后接着写，并更新时间和设定。存不了也不影响聊天，只是关掉 App 后就没有了 */
async function saveMessage(open: OpenSession, text: string): Promise<void> {
    if (open.recorder) {
        open.recorder.add({ type: 'user', text })
        saveSettings(open, Date.now())
        return
    }
    const { id, projectId, botId, session, agentId, role, permissionMode } = open
    const stored: StoredSession = {
        id,
        botId,
        agentId,
        title: text.trim().split('\n')[0] ?? '',
        folders: session.folders,
        permissionMode,
        modelSettings: session.modelSettings,
        updatedAt: Date.now(),
        agentSessionId: session.id,
        instructions: role,
        ...open.briefing.current,
    }
    try {
        await track(sessionStore.create(projectId, stored, { type: 'user', text }))
        open.recorder = sessionStore.recorder(projectId, id)
        unsaved.delete(id)
        // 保存期间可能刚好换了模型或权限
        saveSettings(open)
    } catch (error) {
        console.error('[sessions] could not save the chat:', error)
        unsaved.set(id, stored)
    }
}

/** agent 知道的记忆、文档列表和 skill 列表可能变了，变了就存下来，下次恢复时才知道要不要再告诉它。返回 change 的结果 */
function changeBriefing<T>(open: OpenSession, change: () => T): T {
    const before = open.briefing.current
    const result = change()
    // current 每次都是新的对象，要比较里面的值
    const now = open.briefing.current
    if (now.memory !== before.memory || now.docs !== before.docs || now.skills !== before.skills || now.saving !== before.saving) {
        saveSettings(open)
        const stored = unsaved.get(open.id)
        if (stored) unsaved.set(open.id, { ...stored, ...now })
    }
    return result
}

/** 记下会话现在用的权限、模型，以及 agent 知道的记忆、文档列表和 skill 列表。还没保存过的不用记，第一次保存时会一起写 */
function saveSettings({ recorder, projectId, id, permissionMode, session, briefing }: OpenSession, updatedAt?: number): void {
    if (!recorder) return
    const change = { permissionMode, modelSettings: session.modelSettings, ...briefing.current, ...(updatedAt === undefined ? {} : { updatedAt }) }
    track(sessionStore.update(projectId, id, change)).catch((error: unknown) => console.error('[sessions] could not save the settings:', error))
}

/** 登记一个保存操作，退出 App 前会等它写完 */
function track(write: Promise<void>): Promise<void> {
    pendingWrites.add(write)
    const done = (): void => void pendingWrites.delete(write)
    write.then(done, done)
    return write
}

/** 几个文件夹里第一个有问题的，返回可以直接显示的说明 */
async function findFolderProblem(folders: string[]): Promise<string | undefined> {
    return (await projectStore.checkFolders(folders)).find((item) => item !== null) ?? undefined
}

function isPullRequestFix(value: unknown): value is PullRequestFix {
    const { key, what } = (value ?? {}) as Record<string, unknown>
    return typeof key === 'string' && (what === 'checks' || what === 'comments' || what === 'conflicts')
}

/** 参数来自网页，类型不可信，要检查 */
function isSessionChoice(value: unknown): value is SessionChoice {
    if (typeof value !== 'object' || value === null) return false
    const { permissionMode, modelId, effortId } = value as Record<string, unknown>
    return isPermissionMode(permissionMode) && [modelId, effortId].every((item) => item === undefined || typeof item === 'string')
}

/**
 * 按 sessionId 找到会话。找不到，或者会话不是这个窗口发起的，都返回 undefined：
 * 一个窗口只能操作自己的会话。sessionId 来自网页，类型也要检查。
 */
function findSession(event: IpcMainInvokeEvent, sessionId: unknown): OpenSession | undefined {
    if (typeof sessionId !== 'string') return undefined
    const open = sessions.get(sessionId)
    if (!open || open.owner !== event.sender) return undefined
    return open
}

/** 和 findSession 相同，但找不到时抛出错误。用于"没做成必须让网页知道"的操作 */
function requireSession(event: IpcMainInvokeEvent, sessionId: unknown): OpenSession {
    const session = findSession(event, sessionId)
    if (!session) throw new Error(`Session not found: ${String(sessionId)}`)
    return session
}

function closeSession(sessionId: string): void {
    const open = sessions.get(sessionId)
    if (!open) return
    if (open.ending) {
        // 这一轮已经做完了，只是还没比较完改了哪些文件。不记的话，下次打开会以为没有做完
        if (open.turn?.snapshots.size) open.recorder?.add({ type: 'changes_not_recorded' })
        open.recorder?.add(open.ending)
    } else if (open.turn) void track(turnChanges.cancel(open.turn))
    open.recorder?.flush()
    // 先去掉再关闭：关闭时还会发出一个 turn_end，那时已经找不到会话，就不会记下来
    sessions.delete(sessionId)
    open.session.close()
}

/** 关闭符合条件的所有会话，包括正在启动的。reason 只用在正在启动的会话上，作为启动失败的原因；deleted 表示它们的记录也已经删掉 */
function closeWhere(matches: (item: SessionInfo) => boolean, reason: string, deleted = false): void {
    for (const [starting, item] of startingSessions) {
        if (matches(item)) starting.abort(new Error(reason))
    }
    for (const [sessionId, item] of sessions) {
        if (!matches(item)) continue
        item.deleted = deleted
        closeSession(sessionId)
    }
}

/** 关闭一个项目的所有会话，删除项目时用 */
export function closeProjectSessions(projectId: string): void {
    closeWhere((item) => item.projectId === projectId, 'The project was deleted', true)
}

/** 关闭和一个 bot 的所有会话，删除 bot 时用。General 的 id 在每个项目里都一样，所以还要看项目 */
export function closeBotSessions(projectId: string, botId: string): void {
    closeWhere((item) => item.projectId === projectId && item.botId === botId, 'The bot was deleted', true)
}

/** 告诉 agent 它是谁、做什么。没写职责时不说，就是 agent 本来的样子 */
function toInstructions(bot: Pick<Bot, 'name' | 'instructions'>): string | undefined {
    if (!bot.instructions) return undefined
    return `The user set you up as a bot named "${bot.name}" with this role:\n\n${bot.instructions}`
}

/**
 * 发起会话的页面不在了，就关掉它的所有会话，包括正在启动的。有三种情况：
 * - destroyed：窗口关闭。macOS 上关掉窗口 App 不会退出，不处理的话 agent 进程会一直留在后台
 * - did-navigate：页面刷新。窗口还在，但新页面不知道旧的 sessionId，没法再操作这些会话。
 *   不要换成 did-start-navigation：跳转被 will-navigate 拦下时它也会触发，会误关正在用的会话
 * - render-process-gone：网页进程崩溃
 */
function closeSessionsWhenPageGone(owner: WebContents): void {
    if (watchedOwners.has(owner)) return
    watchedOwners.add(owner)
    const closeAll = (): void => closeWhere((item) => item.owner === owner, 'The page was closed')
    owner.on('destroyed', closeAll)
    owner.on('did-navigate', closeAll)
    owner.on('render-process-gone', closeAll)
}
