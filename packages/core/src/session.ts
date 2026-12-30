import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { Readable, Writable } from 'node:stream'
import {
    client,
    McpOverAcpProvider,
    methods,
    ndJsonStream,
    PROTOCOL_VERSION,
    RequestError,
    type ClientConnection,
    type ContentBlock,
    type NewSessionRequest,
    type RequestPermissionRequest,
    type RequestPermissionResponse,
    type SessionConfigOption,
    type SessionUpdate,
} from '@agentclientprotocol/sdk/unstable'
import type { AgentId } from './agent.ts'
import type { AgentDriver } from './agentDriver.ts'
import { findProgram } from './agentProgram.ts'
import { AGENTS } from './agents.ts'
import { readArguments, serveTools, TOOL_SERVER_NAME, type AgentTool } from './agentTools.ts'
import { matchesCommand } from './commands.ts'
import type { AgentEvent, PermissionOption } from './event.ts'
import type { ModelChoice, ModelSettings } from './model.ts'
import type { PermissionMode } from './permission.ts'
import { openToolServer, type ToolServer } from './toolServer.ts'
import { toAgentEvent, toModelSettings, toPermissionTitle, toTurnEnd, type NamedFolder } from './translate.ts'

/** 接收会话事件的函数，由创建会话的一方传进来（playground 里是 console.log，App 里是主进程推给界面的函数） */
export type AgentEventListener = (event: AgentEvent) => void

/** 启动会话时的设定，来自项目和 bot */
export type SessionOptions = {
    /** 用哪个 agent */
    agentId: AgentId
    /** agent 能读写的文件夹，至少一个，完整路径。第一个是主文件夹，命令默认在这里运行 */
    folders: string[]
    permissionMode: PermissionMode
    /** 追加给 agent 的说明，比如 bot 的职责。它原有的说明仍然有效。hasTools 是它能不能用 tools 里的工具，启动到一半才知道 */
    instructions?: (hasTools: boolean) => string | undefined
    /** App 给 agent 的工具。agent 不支持的话照样启动，只是没有这些工具，见 AgentSession.hasTools */
    tools?: AgentTool[]
    /** 项目的文档、选用的 skill 所在的文件夹。只用来缩短步骤里的路径，agent 要靠 instructions 才知道有哪些 */
    namedFolders?: NamedFolder[]
    /** 没有就用 agent 自己的默认模型 */
    modelId?: string
    effortId?: string
    /**
     * 恢复以前的会话：它的 AgentSession.id。文件夹要和当时的一样。没有就是新建。
     * 恢复时换了 instructions 也不会报错，但 agent 可能仍然照以前的做，比如 Codex，直到它压缩聊天内容，那时才换成新的
     */
    resumeId?: string
}

/**
 * 要恢复的会话接不上了，重试也没有用：agent 自己的记录被删掉或者归档了，或者它说明了别的原因，见 AgentDriver.explainGone。
 * 界面靠它把“再试一次”换成“开新会话”
 */
export class SessionGoneError extends Error {}

/** agent 的错误输出最多保留这么多字符，只用于出错时排查，不能无限增长 */
const STDERR_LIMIT = 8_000

/**
 * 启动 agent 后，最多等这么久（正常约 6 秒）。
 * ACP 的请求没有自带超时，不限时的话，对方卡住时会话会永远停在"启动中"。
 */
const START_TIMEOUT_MS = 30_000

/** 最多等这么久 agent 报来它的命令，见 AgentSession.isCommand。正常只要十几毫秒 */
const COMMANDS_TIMEOUT_MS = 1_000

/** 回答"取消"：用户停止了这一轮、关闭了会话，或者这一轮已经结束时，都这样回答还在等的权限请求 */
const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }

/** 一个还在等用户回答的权限请求 */
type PendingPermission = {
    /** agent 给出的选项 id，用来检查用户的回答是不是其中之一 */
    optionIds: string[]
    /** 调用它，agent 那边等着的请求就得到了答案 */
    resolve: (response: RequestPermissionResponse) => void
}

/**
 * 收集进程的错误输出，返回一个函数，调用它得到目前收集到的内容（只保留最后一段）。
 * 要在进程启动后马上调用：启动失败时最需要这些内容；而且没人读的话，输出多了会把进程堵住。
 */
function collectStderr(child: ChildProcessWithoutNullStreams): () => string {
    let output = ''
    child.stderr.on('data', (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-STDERR_LIMIT)
    })
    return () => output
}

/** agent 内部出错时，ACP 的 message 只有一句 Internal error，真正的原因在 data.details 里。没有写原因时返回 undefined */
function detailsOf(error: unknown): string | undefined {
    if (!(error instanceof RequestError) || error.code !== RequestError.internalError().code) return undefined
    const details = (error.data as { details?: unknown } | null | undefined)?.details
    return typeof details === 'string' && details.trim() ? details : undefined
}

/**
 * agent 那边还有没有这个会话。恢复失败时用它区分"记录没有了"和别的原因：ACP 没有规定专门的错误码，
 * 报错的文字又会变。查不了时当作还有，这样用户仍然可以重试。
 */
async function isListed(connection: ClientConnection, cwd: string, id: string | undefined): Promise<boolean> {
    try {
        let cursor: string | null | undefined
        do {
            const page = await connection.agent.request(methods.agent.session.list, { cwd, cursor })
            if (page.sessions.some((session) => session.sessionId === id)) return true
            cursor = page.nextCursor
        } while (cursor)
        return false
    } catch {
        return true
    }
}

/**
 * 和一个 agent 的一次会话，也就是左侧列表里的一个对话。
 * 每个会话各自启动一个 agent 进程，会话关闭时进程一起结束。
 *
 * 用法：
 *   const session = await AgentSession.start({ agentId: 'codex', folders, permissionMode: 'ask' }, onEvent)
 *   await session.prompt('...')   // 这一轮的事件陆续交给 onEvent，最后一个一定是 turn_end
 *   session.respondPermission(requestId, optionId)   // 收到 permission_request 事件后，用户选好时调用
 *   session.close()
 *
 * 这个类只认 AgentEvent，不知道 Electron 和界面的存在；事件最后去哪，由 onEvent 决定。
 */
export class AgentSession {
    private readonly driver: AgentDriver
    private readonly child: ChildProcessWithoutNullStreams
    private readonly connection: ClientConnection
    /** ACP 的会话 id，由 agent 生成。以后恢复会话时要用它 */
    readonly id: string
    /** agent 实际使用的文件夹，都是真实路径，第一个是主文件夹。保存会话时要存它：用户选的可能是符号链接，以后会指向别处 */
    readonly folders: string[]
    /** 见 SessionOptions.namedFolders。选用的 skill 中途会变，由使用会话的一方换成新的 */
    namedFolders: NamedFolder[]
    /** agent 能用的 App 的工具，不支持时是空的 */
    private readonly tools: AgentTool[]
    /** 工具走 HTTP 的 agent 才有，会话关闭时一起关掉 */
    private readonly toolServer?: ToolServer
    /** agent 正在调用的 App 的工具，键是 toolCallId，值是没做成时显示的话 */
    private readonly ownCalls = new Map<string, string>()
    private readonly onEvent: AgentEventListener
    /** 取得 agent 最近的错误输出，出错时打印出来 */
    private readonly stderr: () => string
    /** agent 提供的会话设置（模型、推理强度等）和它们当前的值，每次切换后换成 agent 返回的最新一份 */
    private configOptions: SessionConfigOption[]
    /** 每个模型支持的推理强度，键是模型的 id，启动时由 readEfforts 填好 */
    private readonly effortsByModel = new Map<string, ModelChoice[]>()
    /** 启动时有什么没能照设定来，可以直接给用户看；一切正常时没有 */
    notice?: string
    /** agent 压缩完前面的聊天内容时调用，由使用会话的一方设置。压缩后，中途告诉过它的事可能已经丢了 */
    onCompacted?: () => void
    /** agent 有哪些命令，比如 compact。启动好以后还要几毫秒才报来，在那之前没有；以后变了会再报 */
    private commands?: string[]
    /** 命令报来时调用，让正在等的 isCommand 继续 */
    private onCommands: () => void = () => {}
    /** 用户选的权限模式，和这一轮用的那个：中途切换的，下一轮才生效 */
    private mode: PermissionMode = 'ask'
    private turnMode: PermissionMode = 'ask'
    /** 是否有一轮对话正在进行；ACP 规定同一个会话一次只能进行一轮 */
    private running = false
    /** 用户点了停止，agent 还没有真正停下。这期间它还能发来工具调用，不能再让它改东西 */
    private stopping = false
    /** close() 之后为 true，用来区分"被关掉"和"出错" */
    private closed = false
    /**
     * 还在等用户回答的权限请求，键是我们生成的 requestId（也就是 permission_request 事件里的那个）。
     * 存的是 Promise 的 resolve：agent 的请求一直挂着，直到 respondPermission 或取消时调用它。
     */
    private readonly pendingPermissions = new Map<string, PendingPermission>()

    /**
     * 只存下 start() 准备好的东西。设成 private：外部必须通过 start() 创建，
     * 因为启动要 await 好几步，而 constructor 不能是 async 的。
     */
    private constructor(
        driver: AgentDriver,
        child: ChildProcessWithoutNullStreams,
        connection: ClientConnection,
        id: string,
        configOptions: SessionConfigOption[],
        folders: string[],
        namedFolders: NamedFolder[],
        tools: AgentTool[],
        onEvent: AgentEventListener,
        stderr: () => string,
        toolServer: ToolServer | undefined,
    ) {
        this.driver = driver
        this.child = child
        this.connection = connection
        this.id = id
        this.folders = folders
        this.namedFolders = namedFolders
        this.tools = tools
        this.onEvent = onEvent
        this.stderr = stderr
        this.toolServer = toolServer
        this.configOptions = configOptions
    }

    /**
     * 启动一个会话：找到 agent 的程序 → 启动会说 ACP 的进程 → 建立 ACP 连接 → 初始化 → 新建或恢复会话 → 设置权限模式和模型。
     * 任何一步失败都会关掉已经启动的进程，然后抛出错误，错误信息可以直接给用户看。
     *
     * @param onEvent 之后每一轮对话的事件都交给它
     * @param signal 可选，用来中途放弃启动（比如窗口关了）：触发后立刻结束进程并抛出错误。启动成功以后再触发没有作用，要用 close()
     * @param driver 只有测试才给，用来换成假的 agent
     */
    static async start({ agentId, folders, permissionMode, instructions, tools = [], namedFolders = [], modelId, effortId, resumeId }: SessionOptions, onEvent: AgentEventListener, signal?: AbortSignal, driver = AGENTS[agentId]): Promise<AgentSession> {
        // 先检查文件夹：不存在时 spawn 只会报出看不懂的 EPIPE，这里提前给出明确的提示。
        // 同时换成真实路径：用户选的可能是符号链接，而 agent 报告的都是真实路径，不统一的话步骤里的路径缩短不了
        const realFolders = await Promise.all(
            folders.map(async (folder) => {
                const real = await realpath(folder).catch(() => undefined)
                const info = real === undefined ? undefined : await stat(real).catch(() => undefined)
                if (real === undefined || !info?.isDirectory()) throw new Error(`Folder does not exist: ${folder}`)
                return real
            }),
        )
        const [cwd, ...additionalDirectories] = realFolders
        if (cwd === undefined) throw new Error('No folder to work in')

        const [{ command, searchPath }, startNote] = await Promise.all([findProgram(driver.program), driver.startNote(cwd)])
        if (!command) throw new Error(driver.notFound)
        // 查找程序要读取登录 shell，可能花几秒；这期间如果已经放弃启动，就不要再启动进程了
        signal?.throwIfAborted()

        const program = driver.launch(command, searchPath)
        const child = spawn(program.command, program.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: program.env })
        // 进程启动失败时会触发 error 事件。没人监听的 error 事件会让整个主进程崩溃，
        // 所以这里一定要监听。具体的失败会表现为下面的连接请求出错，在 catch 里统一处理。
        child.on('error', () => {})
        const stderr = collectStderr(child)

        // ACP 的消息格式是每行一个 JSON；toWeb 把 Node 的流转成 SDK 要求的 Web 标准流
        const stream = ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)

        // 处理函数要在连接之前登记，可那时会话对象还没造出来，所以先留一个空位，造好后再填进去。
        // 会话建好之前 agent 不会发权限请求；万一发了，就回答取消。
        let instance: AgentSession | undefined
        const toolProvider = new McpOverAcpProvider()
        let toolServer: ToolServer | undefined
        /** 已经放弃启动。握手的几步停不下来，会继续往下走，这时不能再打开新的东西 */
        let abandoned = false
        const app = client({ name: 'agent-home' })
            .onRequest(methods.client.mcp.message, toolProvider.handleRequest)
            .onRequest(methods.client.session.requestPermission, ({ params }) => (instance ? instance.askPermission(params) : CANCELLED))
            .onNotification(methods.client.session.update, ({ params }) => {
                // agent 派出的子任务有自己的会话 id，用的是同一个连接，它们的内容不属于这个会话
                if (params.sessionId === instance?.id) instance.handleUpdate(params.update)
            })

        // 用 connect 而不是 M0 的 connectWith：connectWith 的回调一结束连接就关了，
        // 而会话要一直开着，等用户发下一条消息。connect 返回的连接会保持到 close() 为止。
        const connection = app.connect(stream)

        /** 和 agent 握手的几步，全部成功才算启动完成 */
        const handshake = async (): Promise<AgentSession> => {
            const { agentCapabilities } = await connection.agent.request(methods.agent.initialize, {
                protocolVersion: PROTOCOL_VERSION,
                // 压缩聊天内容时用专门的消息通知我们，见 onCompacted。不说明的话，它发来的是普通的步骤，只能靠标题去猜
                clientCapabilities: { session: { compaction: {} } },
                // name 给程序认，用开发代号，以前的会话也是用它开的；title 才是给人看的
                clientInfo: { name: 'agent-home', title: 'Hutling', version: '0.1.0' },
            })
            // 不支持多个文件夹的 agent 可能直接忽略多出来的，用户会以为它看得到，所以宁可报错
            if (additionalDirectories.length > 0 && !agentCapabilities?.sessionCapabilities?.additionalDirectories) {
                throw new Error('This agent can only work in one folder')
            }
            // 比如 Codex 太旧。这时照样能聊，只是不能存东西，说明里也不能提
            const transport = driver.toolTransport(agentCapabilities)
            const supported = transport ? tools : []
            // 没有职责的 bot（比如 General）也要忽略用户全局的说明，所以两段各自可以没有
            const startInstructions = [instructions?.(supported.length > 0), startNote].filter(Boolean).join('\n\n')
            const extras = driver.sessionExtras(startInstructions || undefined, agentCapabilities)
            if (!extras) throw new Error(`This version of ${driver.name} does not support instructions. Update it, then try again.`)
            const handler = serveTools(supported, () => instance?.isWorking === true)
            const mcpServers: NewSessionRequest['mcpServers'] = []
            if (supported.length > 0 && transport === 'acp') mcpServers.push(toolProvider.registerServer(connection.agent, { name: TOOL_SERVER_NAME, handler }).declaration)
            if (supported.length > 0 && transport === 'http') {
                toolServer = await openToolServer(handler)
                if (abandoned) {
                    toolServer.close()
                    throw new Error('The start was abandoned')
                }
                mcpServers.push({ type: 'http', name: TOOL_SERVER_NAME, url: toolServer.url, headers: toolServer.headers })
            }
            const request: NewSessionRequest = { cwd, additionalDirectories, mcpServers, ...extras }
            let id = resumeId
            let configOptions: SessionConfigOption[] | null | undefined
            if (id === undefined) {
                const response = await connection.agent.request(methods.agent.session.new, request)
                id = response.sessionId
                configOptions = response.configOptions
            } else {
                // 恢复后 agent 记得之前聊过的内容，但不会把聊天记录再发一遍，记录由我们自己保存
                const response = await connection.agent.request(methods.agent.session.resume, { ...request, sessionId: id }).catch(async (error: unknown) => {
                    const reason = driver.explainGone?.(detailsOf(error) ?? '')
                    if (reason) throw new SessionGoneError(reason, { cause: error })
                    if (await isListed(connection, cwd, resumeId)) throw error
                    throw new SessionGoneError(`${driver.name} can no longer open this chat. It may have been archived or deleted in ${driver.name}. You can still read it here.`, { cause: error })
                })
                configOptions = response.configOptions
            }
            instance = new AgentSession(driver, child, connection, id, configOptions ?? [], realFolders, namedFolders, supported, onEvent, stderr, toolServer)
            // agent 有自己的默认模式，比如 Codex 默认自己审批，这里换成设定的。恢复的会话也会变回默认，同样要换。
            // 失败时必须算启动失败：继续下去的话，界面写着 Ask me，实际却没有人来问用户
            await instance.setPermissionMode(permissionMode).catch((error: unknown) => {
                throw new Error(`${driver.name} did not accept the permission of this chat, so it was not started. Choose another permission, or update ${driver.name}.`, { cause: error })
            })
            await instance.readEfforts()
            if (modelId !== undefined) await instance.useModel(modelId, effortId)
            return instance
        }

        // 一个永远不会成功、只会失败的 Promise：超时或者外部放弃启动时失败。
        // 下面用 Promise.race 让它和握手赛跑，谁先有结果就用谁的，这样握手卡住时也能走进 catch 去清理
        let giveUp: (reason: unknown) => void = () => {}
        const gaveUp = new Promise<never>((_resolve, reject) => {
            giveUp = reject
        })
        const timer = setTimeout(() => giveUp(new Error(`${driver.name} did not start within ${START_TIMEOUT_MS / 1000} seconds. Try again.`)), START_TIMEOUT_MS)
        const handleAbort = (): void => giveUp(signal?.reason)
        signal?.addEventListener('abort', handleAbort)

        try {
            return await Promise.race([handshake(), gaveUp])
        } catch (error) {
            abandoned = true
            // 主动放弃不是故障，不用记日志
            if (!signal?.aborted) console.error('[agent-session] start failed:', error, stderr())
            connection.close()
            child.kill()
            toolServer?.close()
            if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
                throw new Error(driver.signIn)
            }
            const details = detailsOf(error)
            throw details ? new Error(details, { cause: error }) : error
        } finally {
            clearTimeout(timer)
            signal?.removeEventListener('abort', handleAbort)
        }
    }

    /** agent 能不能用 App 给的工具。Codex 太旧时不能 */
    get hasTools(): boolean {
        return this.tools.length > 0
    }

    /** 有一轮正在进行，用户也没有点停止。其他时候 agent 不能再改东西，用户会不知道是谁改的 */
    private get isWorking(): boolean {
        return this.running && !this.stopping && !this.closed
    }

    /** 是否有一轮正在进行，这时不能发消息 */
    get busy(): boolean {
        return this.running
    }

    /**
     * 发出一条消息，并把这一轮的事件陆续交给 onEvent，直到这一轮结束才返回。
     * 不管怎么结束（正常、取消、出错），最后都会发出一个 turn_end，界面靠它恢复输入框。
     * agent 出错不会抛异常，而是变成 reason 为 'error' 的 turn_end；
     * 只有上一轮还没结束就又调用时才会抛异常，这是调用方的错误。
     * @param note 和这条消息一起告诉 agent 的话，放在 text 前面，不是用户写的。text 是命令时不能有，见 isCommand
     */
    async prompt(text: string, note?: string): Promise<void> {
        if (this.running) {
            throw new Error('The previous turn is still running, cannot send a new message')
        }
        this.running = true
        this.stopping = false
        this.turnMode = this.mode
        // 当成 agent 自己报告的来处理：显示成一个步骤，完成以后通知 onCompacted
        const compactionId = this.driver.compactsSilently && matchesCommand(text, ['compact']) ? randomUUID() : undefined
        const reportCompaction = (status: 'in_progress' | 'completed' | 'failed'): void => {
            if (compactionId !== undefined) this.handleUpdate({ sessionUpdate: 'compaction_update', compactionId, status })
        }
        try {
            reportCompaction('in_progress')
            // 整轮结束才会返回，中途的事件由 handleUpdate 交给 onEvent。
            // SDK 按收到的顺序逐条处理消息，所以返回时，这一轮的事件都已经处理完了
            const prompt: ContentBlock[] = [note, text].filter((part) => part !== undefined).map((part) => ({ type: 'text', text: part }))
            const { stopReason } = await this.connection.agent.request(methods.agent.session.prompt, { sessionId: this.id, prompt })
            reportCompaction(stopReason === 'end_turn' ? 'completed' : 'failed')
            this.onEvent(toTurnEnd(stopReason))
        } catch (error) {
            // 走到这里有两种情况：close() 关掉了会话，或者 agent 出错（进程崩溃、请求失败等）
            reportCompaction('failed')
            if (this.closed) {
                this.onEvent({ type: 'turn_end', reason: 'cancelled' })
            } else {
                console.error('[agent-session] turn failed:', error, this.stderr())
                this.onEvent({ type: 'turn_end', reason: 'error' })
            }
        } finally {
            this.running = false
            // 一轮结束了，还挂着的权限请求和工具调用已经没有意义（正常情况下这里都是空的）
            this.cancelPendingPermissions()
            this.ownCalls.clear()
        }
    }

    /**
     * 一条消息是不是 agent 自己的命令，比如 /compact。命令要放在最前面 agent 才认得，所以不能带 note。
     * 恢复会话后马上发消息时，往往还没收到有哪些命令，所以要等一下；一直没收到就按样子判断。
     */
    async isCommand(text: string): Promise<boolean> {
        if (!this.commands && matchesCommand(text)) {
            await new Promise<void>((resolve) => {
                this.onCommands = resolve
                setTimeout(resolve, COMMANDS_TIMEOUT_MS)
            })
        }
        return matchesCommand(text, this.commands)
    }

    /** agent 报告进展时，由 start() 里登记的处理函数调用 */
    private handleUpdate(update: SessionUpdate): void {
        if (update.sessionUpdate === 'available_commands_update') {
            this.commands = update.availableCommands.map(({ name }) => name)
            this.onCommands()
        }
        if (update.sessionUpdate === 'compaction_update' && update.status === 'completed') this.onCompacted?.()
        const ownStep = this.takeOwnStep(update)
        const event = ownStep === undefined ? toAgentEvent(update, this.folders, this.namedFolders) : ownStep
        if (event && !this.closed) this.onEvent(event)
    }

    /**
     * 调用 App 的工具时，存好了由工具自己通知界面，单独显示一行，所以步骤里不再写一遍；没做成的才当作失败的一步。
     * 不是调用 App 的工具时返回 undefined，null 表示不用显示。
     */
    private takeOwnStep(update: SessionUpdate): AgentEvent | null | undefined {
        if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return undefined
        const { toolCallId, status } = update
        const call = this.findOwnTool(update)
        if (call) this.ownCalls.set(toolCallId, call.tool.describe(readArguments(call.tool, call.input)))
        const title = this.ownCalls.get(toolCallId)
        if (title === undefined) return undefined
        if (status !== 'completed' && status !== 'failed') return null
        this.ownCalls.delete(toolCallId)
        return status === 'failed' ? { type: 'tool_call', toolCallId, title, status } : null
    }

    /** 一个步骤用的是 App 的哪个工具。只看样子不够：别的工具的名字也可能很像，所以还要是真的给过它的 */
    private findOwnTool(step: Parameters<AgentDriver['toOwnToolCall']>[0]): { tool: AgentTool; input: unknown } | undefined {
        const call = this.driver.toOwnToolCall(step)
        const tool = this.tools.find(({ name }) => name === call?.tool)
        return tool && { tool, input: call?.input }
    }

    /**
     * 回答一个权限请求。由界面上用户点选项后调用（经过主进程转过来）。
     * requestId 来自 permission_request 事件，optionId 是其中某个选项的 id。
     * 找不到这个请求时直接忽略：用户连点两下，或者这一轮刚好已经取消，都会出现这种情况。
     * 返回这个回答有没有被接受。
     */
    respondPermission(requestId: string, optionId: string): boolean {
        const request = this.pendingPermissions.get(requestId)
        if (!request) return false
        if (!request.optionIds.includes(optionId)) {
            // agent 没给过这个选项，转给它结果不可预测；不回答，请求继续等着
            console.warn(`[agent-session] permission request ${requestId} has no option ${optionId}, ignored`)
            return false
        }
        this.pendingPermissions.delete(requestId)
        request.resolve({ outcome: { outcome: 'selected', optionId } })
        return true
    }

    /**
     * agent 发来权限请求时由 start() 里登记的处理函数调用。
     * 发出 permission_request 事件让界面显示卡片，返回一个暂时不兑现的 Promise：
     * agent 会一直等它，直到 respondPermission 或取消时才兑现。
     */
    private async askPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
        if (!this.isWorking) return CANCELLED
        // 有的 agent 什么都来问，不用问用户的由我们直接同意。没给"只同意这一次"的话，还是问用户，不能替用户同意以后的
        const once = params.options.find(({ kind }) => kind === 'allow_once')
        if (once && this.driver.allowsWithoutAsking) {
            // App 的工具都不用问，存了什么会显示在聊天里，可以撤销
            const allowed = this.findOwnTool(params.toolCall) !== undefined || (await this.driver.allowsWithoutAsking(this.turnMode, params.toolCall, this.folders))
            // 判断的时候用户可能点了停止，或者会话关了
            if (!this.isWorking) return CANCELLED
            if (allowed) return { outcome: { outcome: 'selected', optionId: once.optionId } }
        }
        const requestId = randomUUID()
        const options: PermissionOption[] = params.options.map((option) => ({ id: option.optionId, label: option.name, kind: option.kind }))
        return new Promise((resolve) => {
            // 先登记再发事件：万一界面同步地马上回答，也能找到这个请求
            this.pendingPermissions.set(requestId, { optionIds: options.map((option) => option.id), resolve })
            // 平时用 App 的工具不会来问，见 agentTools.ts。用户自己的 Codex 配置可能要求每次都问，那时 agent 不说是什么操作
            const title = this.ownCalls.get(params.toolCall.toolCallId) ?? toPermissionTitle(params.toolCall)
            this.onEvent({ type: 'permission_request', requestId, title, options })
        })
    }

    /** 把所有还在等的权限请求都回答为"取消"。ACP 规定：客户端取消一轮时必须这样做，否则 agent 会一直等 */
    private cancelPendingPermissions(): void {
        for (const request of this.pendingPermissions.values()) {
            request.resolve(CANCELLED)
        }
        this.pendingPermissions.clear()
    }

    /**
     * 切换权限模式，agent 确认后才返回；agent 不接受时抛出错误，模式保持不变。
     * 从下一轮开始生效：正在进行的这一轮仍按原来的模式走完，想马上拦住它只能 cancel()。
     */
    async setPermissionMode(mode: PermissionMode): Promise<void> {
        await this.connection.agent.request(methods.agent.session.setMode, { sessionId: this.id, modeId: this.driver.modeIds[mode] })
        this.mode = mode
    }

    /** 当前的模型设置。agent 不支持选模型时是 undefined */
    get modelSettings(): ModelSettings | undefined {
        return toModelSettings(this.configOptions, this.effortsByModel)
    }

    /**
     * 切换模型，只影响这个会话，不改用户的 agent 配置。从下一轮开始生效。
     * 返回切换后的整份设置：换模型后可选的推理强度可能变化，原来的强度不支持时 agent 会换一个。
     * agent 不接受时抛出错误，设置保持不变。
     */
    setModel(modelId: string): Promise<ModelSettings> {
        return this.setConfigOption('model', modelId)
    }

    /** 切换推理强度，规则和 setModel 相同。effortId 要是当前模型支持的 */
    setEffort(effortId: string): Promise<ModelSettings> {
        return this.setConfigOption('thought_level', effortId)
    }

    /**
     * 记下每个模型支持的推理强度。ACP 只告诉我们当前模型的，所以挨个切换一遍，再换回来。
     * 切换只改 agent 内存里的设置，9 个模型一共约 10 毫秒，不耗用量。只在启动时做，这时用户还不能操作。
     */
    private async readEfforts(): Promise<void> {
        const original = this.modelSettings
        if (!original) return
        this.effortsByModel.set(original.modelId, original.efforts)
        // 用户在 agent 的配置里自己填的模型不在官方列表里，也没有说明，切走以后就换不回来了。这时不查
        if (!this.driver.listsEveryModel && !original.models.find((model) => model.id === original.modelId)?.description) return
        try {
            for (const { id } of original.models) {
                if (id !== original.modelId) this.effortsByModel.set(id, (await this.setModel(id)).efforts)
            }
        } catch (error) {
            // 查不到只是少几个选项，不影响使用
            console.warn('[agent-session] could not read the reasoning efforts of every model:', error)
        }
        // 换不回来必须算启动失败：否则用户会在不知情的情况下用着别的模型
        if (this.modelSettings?.modelId === original.modelId) return
        const { effortId } = await this.setModel(original.modelId)
        if (original.effortId !== undefined && effortId !== original.effortId) await this.setEffort(original.effortId)
    }

    /** 启动时换成设定的模型和强度。模型会下线，设定可能已经用不了：这时用 agent 的默认，并在 notice 里说明，不算启动失败 */
    private async useModel(modelId: string, effortId?: string): Promise<void> {
        const available = this.modelSettings?.models.some((model) => model.id === modelId)
        if (!available) {
            this.notice = `${modelId} is no longer available. This chat uses the default model.`
            return
        }
        const settings = await this.setModel(modelId)
        if (effortId === undefined || effortId === settings.effortId) return
        if (settings.efforts.some((effort) => effort.id === effortId)) await this.setEffort(effortId)
        else this.notice = `${modelId} does not support ${effortId} reasoning effort, so this chat started with ${settings.effortId ?? 'its default'}.`
    }

    /** category 是 ACP 规定的分类。各家 agent 给设置起的 id 可能不同，所以按分类找，不写死 id */
    private async setConfigOption(category: 'model' | 'thought_level', value: string): Promise<ModelSettings> {
        const option = this.configOptions.find((item) => item.category === category)
        if (!option) throw new Error(`The agent has no "${category}" setting`)
        const response = await this.connection.agent.request(methods.agent.session.setConfigOption, {
            sessionId: this.id,
            configId: option.id,
            value,
        })
        this.configOptions = response.configOptions
        const settings = this.modelSettings
        if (!settings) throw new Error('The agent returned no model settings')
        return settings
    }

    /**
     * 请 agent 停止当前这一轮。只是"请求"：agent 收尾后会以 reason 为 'cancelled' 的 turn_end 结束这一轮，
     * 那个事件仍然由 prompt() 发出。还在等用户回答的权限请求会一并回答为"取消"。
     * 没有进行中的对话时什么也不做。
     */
    cancel(): void {
        if (!this.running) return
        this.stopping = true
        void this.connection.agent.notify(methods.agent.session.cancel, { sessionId: this.id })
        this.cancelPendingPermissions()
    }

    /**
     * 关闭会话：不再接收消息，断开连接，结束 agent 进程。之后这个对象不能再用。
     * 如果有一轮正在进行，它会以 reason 为 'cancelled' 的 turn_end 结束。
     */
    close(): void {
        if (this.closed) return
        this.closed = true
        this.cancelPendingPermissions()
        this.connection.close()
        this.child.kill()
        this.toolServer?.close()
    }
}
