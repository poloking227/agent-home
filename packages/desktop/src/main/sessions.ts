import { randomUUID } from 'node:crypto'
import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { AgentEvent, Bot, CreateSessionResult, ModelSettings, SessionEvent } from '@agent-home/core'
import { AgentSession, isPermissionMode } from '@agent-home/core/node'
import { botStore } from './bots'
import { projectStore } from './projects'

/**
 * 主进程里的会话管理：把 core 的 AgentSession 接到 IPC 上。
 * 网页通过 window.agentHome 的会话方法（见 core 的 AgentHomeApi）调到这里，
 * 会话产生的事件用 webContents.send 推回发起它的那个窗口。
 */

/** 推送事件用的频道。preload 用 ipcRenderer.on 监听同一个名字，两边要一致 */
const SESSION_EVENT_CHANNEL = 'agent-home:session-event'

/** 一个开着的会话 */
type OpenSession = {
    session: AgentSession
    /** 发起这个会话的窗口（的网页内容）。事件只推给它，也只有它能操作这个会话 */
    owner: WebContents
    projectId: string
    botId: string
}

/** 所有开着的会话，键是主进程生成的 sessionId */
const sessions = new Map<string, OpenSession>()

/**
 * 正在启动、还没有放进 sessions 的会话，键用来中途放弃启动。
 * 启动要几秒，这期间窗口可能关闭或刷新、项目或 bot 可能被删除，要能找到它们并结束进程。
 */
const startingSessions = new Map<AbortController, Omit<OpenSession, 'session'>>()

/** 已经监听过的窗口，避免同一个窗口重复监听 */
const watchedOwners = new WeakSet<WebContents>()

/**
 * 登记会话相关的 IPC 频道，并在 App 退出时关闭所有会话。
 * 要在创建窗口之前调用（和 ping、pick-folder 一样），网页一加载就可能发请求。
 */
export function registerSessionHandlers(): void {
    ipcMain.handle('agent-home:create-session', async (event, projectId: unknown, botId: unknown): Promise<CreateSessionResult> => {
        if (typeof projectId !== 'string' || typeof botId !== 'string') {
            return { ok: false, error: 'Invalid project or bot' }
        }
        const owner = event.sender
        // 先生成 id：启动过程中还用不到，但回调里推事件要带上它
        const sessionId = randomUUID()
        const send = (agentEvent: AgentEvent): void => {
            // 窗口关掉后 webContents 就销毁了，再 send 会报错
            if (owner.isDestroyed()) return
            const message: SessionEvent = { sessionId, event: agentEvent }
            owner.send(SESSION_EVENT_CHANNEL, message)
        }

        // 这几行要在第一个 await 之前：之后的任何时候窗口关闭、刷新，项目或 bot 被删除，都能找到它并停下来
        closeSessionsWhenPageGone(owner)
        const starting = new AbortController()
        startingSessions.set(starting, { owner, projectId, botId })
        try {
            const project = await projectStore.get(projectId)
            if (!project) throw new Error('This project no longer exists.')
            const bot = await botStore.get(projectId, botId)
            if (!bot) throw new Error('This bot no longer exists.')
            // 保存之后文件夹可能被移走，或者符号链接指到了别处，启动前再检查一遍
            const problem = (await projectStore.checkFolders(project.folders)).find((item) => item !== null)
            if (problem) throw new Error(`${problem} You can change the folders in Project settings.`)
            starting.signal.throwIfAborted()
            const session = await AgentSession.start(
                { folders: project.folders, permissionMode: bot.permissionMode, instructions: toInstructions(bot), modelId: bot.modelId, effortId: bot.effortId },
                send,
                starting.signal,
            )
            sessions.set(sessionId, { session, owner, projectId, botId })
            return { ok: true, sessionId, permissionMode: bot.permissionMode, modelSettings: session.modelSettings, notice: session.notice }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        } finally {
            startingSessions.delete(starting)
        }
    })

    ipcMain.handle('agent-home:send-prompt', (event, sessionId: unknown, text: unknown) => {
        const session = requireSession(event, sessionId)
        if (typeof text !== 'string') {
            throw new Error('Invalid message text')
        }
        // 不等这一轮结束就返回，进展都通过事件推给网页。
        // prompt 只在"上一轮没结束又发消息"时才会失败，网页正常不会这样做，记一条日志即可。
        session.prompt(text).catch((error: unknown) => {
            console.error('[sessions] sendPrompt failed:', error)
        })
    })

    ipcMain.handle('agent-home:respond-permission', (event, sessionId: unknown, requestId: unknown, optionId: unknown) => {
        if (typeof requestId !== 'string' || typeof optionId !== 'string') return
        findSession(event, sessionId)?.respondPermission(requestId, optionId)
    })

    ipcMain.handle('agent-home:set-permission-mode', async (event, sessionId: unknown, mode: unknown) => {
        const session = requireSession(event, sessionId)
        if (!isPermissionMode(mode)) {
            throw new Error(`Invalid permission mode: ${String(mode)}`)
        }
        await session.setPermissionMode(mode)
    })

    // 只检查类型：有哪些模型只有 agent 知道，不认识的值它会拒绝
    ipcMain.handle('agent-home:set-model', async (event, sessionId: unknown, modelId: unknown): Promise<ModelSettings> => {
        const session = requireSession(event, sessionId)
        if (typeof modelId !== 'string') {
            throw new Error('Invalid model')
        }
        return session.setModel(modelId)
    })

    ipcMain.handle('agent-home:set-effort', async (event, sessionId: unknown, effortId: unknown): Promise<ModelSettings> => {
        const session = requireSession(event, sessionId)
        if (typeof effortId !== 'string') {
            throw new Error('Invalid reasoning effort')
        }
        return session.setEffort(effortId)
    })

    ipcMain.handle('agent-home:cancel-turn', (event, sessionId: unknown) => {
        findSession(event, sessionId)?.cancel()
    })

    ipcMain.handle('agent-home:close-session', (event, sessionId: unknown) => {
        if (findSession(event, sessionId)) {
            closeSession(sessionId as string)
        }
    })

    // 退出 App 时结束所有 agent 进程，不留在后台
    app.on('will-quit', () => {
        closeWhere(() => true, 'The app is quitting')
    })
}

/**
 * 按 sessionId 找到会话。找不到，或者会话不是这个窗口发起的，都返回 undefined：
 * 一个窗口只能操作自己的会话。sessionId 来自网页，类型也要检查。
 */
function findSession(event: IpcMainInvokeEvent, sessionId: unknown): AgentSession | undefined {
    if (typeof sessionId !== 'string') return undefined
    const open = sessions.get(sessionId)
    if (!open || open.owner !== event.sender) return undefined
    return open.session
}

/** 和 findSession 相同，但找不到时抛出错误。用于"没做成必须让网页知道"的操作 */
function requireSession(event: IpcMainInvokeEvent, sessionId: unknown): AgentSession {
    const session = findSession(event, sessionId)
    if (!session) throw new Error(`Session not found: ${String(sessionId)}`)
    return session
}

function closeSession(sessionId: string): void {
    sessions.get(sessionId)?.session.close()
    sessions.delete(sessionId)
}

/** 关闭符合条件的所有会话，包括正在启动的。reason 只用在正在启动的会话上，作为启动失败的原因 */
function closeWhere(matches: (item: Omit<OpenSession, 'session'>) => boolean, reason: string): void {
    for (const [starting, item] of startingSessions) {
        if (matches(item)) starting.abort(new Error(reason))
    }
    for (const [sessionId, item] of sessions) {
        if (matches(item)) closeSession(sessionId)
    }
}

/** 关闭一个项目的所有会话，删除项目时用 */
export function closeProjectSessions(projectId: string): void {
    closeWhere((item) => item.projectId === projectId, 'The project was deleted')
}

/** 关闭和一个 bot 的所有会话，删除 bot 时用。General 的 id 在每个项目里都一样，所以还要看项目 */
export function closeBotSessions(projectId: string, botId: string): void {
    closeWhere((item) => item.projectId === projectId && item.botId === botId, 'The bot was deleted')
}

/** 告诉 agent 它是谁、做什么。没写职责时不说，就是 agent 本来的样子 */
function toInstructions(bot: Bot): string | undefined {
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
