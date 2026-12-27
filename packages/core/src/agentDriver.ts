import type { AgentCapabilities, NewSessionRequest, ToolCallUpdate } from '@agentclientprotocol/sdk/unstable'
import type { AgentId } from './agent.ts'
import type { AgentProgram } from './agentProgram.ts'
import type { PermissionMode } from './permission.ts'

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
    /** App 的工具怎么给它，不支持就是 undefined，这时照样能聊，只是不能存东西 */
    toolTransport: (capabilities: AgentCapabilities | undefined) => 'acp' | undefined
    /**
     * 新建和恢复会话时，请求里和这一家有关的部分：说明放在哪里。
     * 有说明却放不进去时返回 undefined，算启动失败：忽略职责的话，bot 会做它不该做的事，用户却看不出来
     */
    sessionExtras: (instructions: string | undefined, capabilities: AgentCapabilities | undefined) => Pick<NewSessionRequest, 'systemPrompt'> | undefined
    /** 我们的权限模式对应它的哪个 mode */
    modeIds: Record<PermissionMode, string>
    /** 一个步骤是不是在调用 App 给它的工具，是的话返回哪个工具和参数 */
    toOwnToolCall: (step: Pick<ToolCallUpdate, 'name' | 'rawInput'>) => { tool: string; input: unknown } | undefined
}
