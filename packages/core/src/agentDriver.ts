import type { AgentCapabilities, NewSessionRequest, ToolCallUpdate } from '@agentclientprotocol/sdk/unstable'
import type { AgentId } from './agent.ts'
import type { AgentProgram, FoundProgram } from './agentProgram.ts'
import type { AgentModel } from './model.ts'
import type { PermissionMode } from './permission.ts'

/** 让 agent 写一小段文字，比如提交信息，见 writer.ts */
export type TextRequest = {
    prompt: string
    /** 回答是一个 JSON 对象，有这几项，都是文字 */
    fields: string[]
    modelId?: string
    effortId?: string
    signal: AbortSignal
}

/**
 * 接入一个 agent 要写的全部东西，每家一份（Codex 的在 codex.ts），全部列在 agents.ts。
 * session.ts 只认这个类型，不知道背后是哪一家，所以里面不能出现某一家的名字和做法。
 */
export type AgentDriver = {
    id: AgentId
    /** 显示的名字，也写在报错里 */
    name: string
    program: AgentProgram
    /** 找不到程序时给用户看的话，写明怎么安装 */
    notFound: string
    /** 没有登录时给用户看的话，写明怎么登录。登录由 agent 自己处理，我们不碰凭证 */
    signIn: string
    /** 启动会说 ACP 的那个进程，通过标准输入输出和它说话。command 是 agent 的程序，searchPath 是运行它要用的 PATH */
    launch: (command: string, searchPath: string) => { command: string; args: string[]; env: NodeJS.ProcessEnv }
    /** 启动会话时额外要告诉 agent 的话，和用户、项目都无关，没有就是 undefined。cwd 是会话的主文件夹 */
    startNote: (cwd: string) => Promise<string | undefined>
    /** App 的工具怎么给它：acp 是走已有的连接，http 是另外开一个本机的端口，见 toolServer.ts。不支持就是 undefined，这时照样能聊，只是不能存东西 */
    toolTransport: (capabilities: AgentCapabilities | undefined) => 'acp' | 'http' | undefined
    /**
     * 新建和恢复会话时，请求里和这一家有关的部分：说明放在哪里。
     * 有说明却放不进去时返回 undefined，算启动失败：忽略职责的话，bot 会做它不该做的事，用户却看不出来
     */
    sessionExtras: (instructions: string | undefined, capabilities: AgentCapabilities | undefined) => Pick<NewSessionRequest, 'systemPrompt' | '_meta'> | undefined
    /** 我们的权限模式对应它的哪个 mode */
    modeIds: Record<PermissionMode, string>
    /** 一个步骤看起来是不是在调用 App 给它的工具，是的话返回哪个工具和参数。有没有这个工具由 session.ts 核对 */
    toOwnToolCall: (step: Pick<ToolCallUpdate, 'name' | 'rawInput'>) => { tool: string; input: unknown } | undefined
    /**
     * 它来请求批准时，不问用户、直接同意的有哪些，App 的工具除外，那些由 session.ts 同意。没有这一项就全部问用户。
     * 给自己不会区分的 agent 用：比如它每改一个文件都来问，而 Ask me 说的是文件夹里的可以直接改。
     * @param folders 会话能用的文件夹，都是真实路径
     */
    allowsWithoutAsking?: (mode: PermissionMode, step: ToolCallUpdate, folders: string[]) => Promise<boolean>
    /**
     * 当前的模型一定在它给的列表里，切走以后换得回来。没有这一项的，要看模型有没有说明，见 session.ts 的 readEfforts
     */
    listsEveryModel?: true
    /**
     * 恢复会话失败时，从 agent 给的原因看出现在怎么重试都接不上，返回给用户看的话，写明原因和怎么办；看不出来就返回 undefined。
     * 没有这一项的，只看它那里还有没有这个会话，见 session.ts 的 isListed
     */
    explainGone?: (details: string) => string | undefined
    /** 压缩聊天内容时什么都不说。用户自己发 /compact 时由我们补上；它自动压缩的看不出来 */
    compactsSilently?: true
    /** 不启动会话就能问到有哪些模型的才有。要联网，可能要好几秒，问不到时抛出错误 */
    listModels?: (program: Required<FoundProgram>) => Promise<AgentModel[]>
    /**
     * 不开会话就能写一小段文字的才有，这样它自己那里不会多一条聊天记录。没有的话就开一个会话来写。
     * folder 是一个空的文件夹，在里面运行，可以放临时文件，用完由调用方删掉。写不出来时抛出错误
     */
    writeText?: (program: Required<FoundProgram>, request: TextRequest, folder: string) => Promise<string>
}
