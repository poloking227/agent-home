import { randomUUID } from 'node:crypto'
import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { AgentEvent, CreateSessionResult, SessionEvent } from '@agent-home/core'
import { AgentSession, DEFAULT_PERMISSION_MODE, isPermissionMode } from '@agent-home/core/node'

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
}

/** 所有开着的会话，键是主进程生成的 sessionId */
const sessions = new Map<string, OpenSession>()

/** 已经监听过关闭事件的窗口，避免同一个窗口重复监听 */
const watchedOwners = new WeakSet<WebContents>()

/**
 * 登记会话相关的 IPC 频道，并在 App 退出时关闭所有会话。
 * 要在创建窗口之前调用（和 ping、pick-folder 一样），网页一加载就可能发请求。
 */
export function registerSessionHandlers(): void {
    ipcMain.handle('agent-home:create-session', async (event, cwd: unknown): Promise<CreateSessionResult> => {
        if (typeof cwd !== 'string') {
            return { ok: false, error: 'Invalid folder' }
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

        let session: AgentSession
        try {
            session = await AgentSession.start(cwd, send)
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        // 启动要几秒，这期间窗口可能已经关了：没人要这个会话了，直接关掉
        if (owner.isDestroyed()) {
            session.close()
            return { ok: false, error: 'The window was closed' }
        }
        sessions.set(sessionId, { session, owner })
        closeSessionsWhenDestroyed(owner)
        return { ok: true, sessionId, permissionMode: DEFAULT_PERMISSION_MODE }
    })

    ipcMain.handle('agent-home:send-prompt', (event, sessionId: unknown, text: unknown) => {
        const session = findSession(event, sessionId)
        if (!session) {
            throw new Error(`Session not found: ${String(sessionId)}`)
        }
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
        const session = findSession(event, sessionId)
        if (!session) {
            throw new Error(`Session not found: ${String(sessionId)}`)
        }
        if (!isPermissionMode(mode)) {
            throw new Error(`Invalid permission mode: ${String(mode)}`)
        }
        await session.setPermissionMode(mode)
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
        for (const sessionId of [...sessions.keys()]) {
            closeSession(sessionId)
        }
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

function closeSession(sessionId: string): void {
    sessions.get(sessionId)?.session.close()
    sessions.delete(sessionId)
}

/**
 * 窗口关闭时，关掉它发起的所有会话。
 * macOS 上关掉窗口 App 不会退出，不这样做的话，agent 进程会一直留在后台。
 */
function closeSessionsWhenDestroyed(owner: WebContents): void {
    if (watchedOwners.has(owner)) return
    watchedOwners.add(owner)
    owner.once('destroyed', () => {
        for (const [sessionId, open] of sessions) {
            if (open.owner === owner) closeSession(sessionId)
        }
    })
}
