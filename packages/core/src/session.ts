import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { Readable, Writable } from 'node:stream'
import { client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError, type ActiveSession, type ClientConnection } from '@agentclientprotocol/sdk'
import { codexAcpEntry, findCodex } from './codex.ts'
import type { AgentEvent } from './event.ts'
import { toAgentEvent, toTurnEnd } from './translate.ts'

/** 接收会话事件的函数，由创建会话的一方传进来（playground 里是 console.log，App 里是主进程推给界面的函数） */
export type AgentEventListener = (event: AgentEvent) => void

/** codex-acp 的错误输出最多保留这么多字符，只用于出错时排查，不能无限增长 */
const STDERR_LIMIT = 8_000

/**
 * 和一个 agent 的一次会话，也就是左侧列表里的一个对话。
 * 每个会话各自启动一个 codex-acp 进程，会话关闭时进程一起结束。
 *
 * 用法：
 *   const session = await AgentSession.start(cwd, onEvent)
 *   await session.prompt('...')   // 这一轮的事件陆续交给 onEvent，最后一个一定是 turn_end
 *   session.close()
 *
 * 这个类只认 AgentEvent，不知道 Electron 和界面的存在；事件最后去哪，由 onEvent 决定。
 */
export class AgentSession {
    private readonly child: ChildProcessWithoutNullStreams
    private readonly connection: ClientConnection
    private readonly session: ActiveSession
    private readonly onEvent: AgentEventListener
    /** 是否有一轮对话正在进行；ACP 规定同一个会话一次只能进行一轮 */
    private running = false
    /** close() 之后为 true，用来区分"被关掉"和"出错" */
    private closed = false
    /** codex-acp 最近的错误输出，出错时打印出来 */
    private stderr = ''

    /**
     * 只存下 start() 准备好的东西。设成 private：外部必须通过 start() 创建，
     * 因为启动要 await 好几步，而 constructor 不能是 async 的。
     */
    private constructor(child: ChildProcessWithoutNullStreams, connection: ClientConnection, session: ActiveSession, onEvent: AgentEventListener) {
        this.child = child
        this.connection = connection
        this.session = session
        this.onEvent = onEvent
        child.stderr.on('data', (chunk: Buffer) => {
            this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_LIMIT)
        })
    }

    /**
     * 启动一个会话：找到 codex → 启动 codex-acp 进程 → 建立 ACP 连接 → 初始化 → 新建会话。
     * 任何一步失败都会关掉已经启动的进程，然后抛出错误，错误信息可以直接给用户看。
     *
     * @param cwd agent 的工作目录，agent 在这里读写文件
     * @param onEvent 之后每一轮对话的事件都交给它
     */
    static async start(cwd: string, onEvent: AgentEventListener): Promise<AgentSession> {
        // 先检查工作目录：目录不存在时 spawn 只会报出看不懂的 EPIPE，这里提前给出明确的提示
        const isDirectory = await stat(cwd).then(
            (info) => info.isDirectory(),
            () => false,
        )
        if (!isDirectory) {
            throw new Error(`工作目录不存在：${cwd}`)
        }

        const codexPath = await findCodex()
        if (!codexPath) {
            throw new Error('没有找到 Codex CLI。请先安装（例如 `brew install codex` 或 `npm install -g @openai/codex`）。')
        }

        // codex-acp 是个 Node 程序，用当前正在运行的程序（process.execPath）来启动它，用户不需要另装 Node。
        // 在 Electron 主进程里，process.execPath 是 Electron 本身，直接运行会再打开一个 App；
        // 加上 ELECTRON_RUN_AS_NODE=1，它才会像普通的 node 一样只运行脚本。在普通 Node 里这个变量没有作用。
        const child = spawn(process.execPath, [codexAcpEntry()], {
            cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...process.env, CODEX_PATH: codexPath, ELECTRON_RUN_AS_NODE: '1' },
        })
        // 进程启动失败时会触发 error 事件。没人监听的 error 事件会让整个主进程崩溃，
        // 所以这里一定要监听。具体的失败会表现为下面的连接请求出错，在 catch 里统一处理。
        child.on('error', () => {})

        // ACP 的消息格式是每行一个 JSON；toWeb 把 Node 的流转成 SDK 要求的 Web 标准流
        const stream = ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)

        const app = client({ name: 'agent-home' }).onRequest(methods.client.session.requestPermission, () => {
            // TODO 任务 3：把权限请求交给界面，等用户选择后再回答。现在一律回答"取消"。
            return { outcome: { outcome: 'cancelled' } }
        })

        // 用 connect 而不是 M0 的 connectWith：connectWith 的回调一结束连接就关了，
        // 而会话要一直开着，等用户发下一条消息。connect 返回的连接会保持到 close() 为止。
        const connection = app.connect(stream)
        try {
            await connection.agent.request(methods.agent.initialize, {
                protocolVersion: PROTOCOL_VERSION,
                clientCapabilities: {},
                clientInfo: { name: 'agent-home', version: '0.1.0' },
            })
            const session = await connection.agent.buildSession(cwd).start()
            return new AgentSession(child, connection, session, onEvent)
        } catch (error) {
            connection.close()
            child.kill()
            if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
                throw new Error('Codex 需要登录：请先在终端运行 `codex login`，再重试。')
            }
            throw error
        }
    }

    /** ACP 的会话 id，由 agent 生成 */
    get id(): string {
        return this.session.sessionId
    }

    /**
     * 发出一条消息，并把这一轮的事件陆续交给 onEvent，直到这一轮结束才返回。
     * 不管怎么结束（正常、取消、出错），最后都会发出一个 turn_end，界面靠它恢复输入框。
     * agent 出错不会抛异常，而是变成 reason 为 'error' 的 turn_end；
     * 只有上一轮还没结束就又调用时才会抛异常，这是调用方的错误。
     */
    async prompt(text: string): Promise<void> {
        if (this.running) {
            throw new Error('上一轮对话还没结束，不能发送新消息')
        }
        this.running = true
        try {
            // 不 await：prompt 要等整轮结束才兑现，而我们要边等边处理中途的消息。
            // 它的结果（或错误）SDK 会放进队列，从下面的 nextUpdate() 里取出来，所以这里可以放心丢掉。
            void this.session.prompt(text)
            for (;;) {
                const message = await this.session.nextUpdate()
                if (message.kind === 'stop') {
                    this.onEvent(toTurnEnd(message.stopReason))
                    return
                }
                const event = toAgentEvent(message.update)
                if (event) this.onEvent(event)
            }
        } catch (error) {
            // 走到这里有两种情况：close() 关掉了会话，或者 agent 出错（进程崩溃、请求失败等）
            if (this.closed) {
                this.onEvent({ type: 'turn_end', reason: 'cancelled' })
            } else {
                console.error('[agent-session] prompt failed:', error, this.stderr)
                this.onEvent({ type: 'turn_end', reason: 'error' })
            }
        } finally {
            this.running = false
        }
    }

    /**
     * 请 agent 停止当前这一轮。只是"请求"：agent 收尾后会以 reason 为 'cancelled' 的 turn_end 结束这一轮，
     * 那个事件仍然由 prompt() 发出。没有进行中的对话时什么也不做。
     */
    cancel(): void {
        if (!this.running) return
        void this.connection.agent.notify(methods.agent.session.cancel, { sessionId: this.session.sessionId })
    }

    /**
     * 关闭会话：不再接收消息，断开连接，结束 codex-acp 进程。之后这个对象不能再用。
     * 如果有一轮正在进行，它会以 reason 为 'cancelled' 的 turn_end 结束。
     */
    close(): void {
        if (this.closed) return
        this.closed = true
        this.session.dispose()
        this.connection.close()
        this.child.kill()
    }
}
