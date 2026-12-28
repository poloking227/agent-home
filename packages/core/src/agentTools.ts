import type { McpOperationContext, McpOutcome } from '@agentclientprotocol/sdk/unstable'

/**
 * 把 App 自己的功能做成工具给 agent 用。
 * 走的是 MCP（agent 调用外部工具的协议）。能走 ACP 的 agent，消息就在已有的连接上传（mcp/message），不用另开端口；
 * 不能的走 HTTP，见 toolServer.ts。都不用另外启动进程。
 * 这里只有协议，具体有哪些工具见 projectTools.ts，由 session.ts 接到会话上。
 */

/** agent 看到的一个工具 */
export type AgentTool = {
    name: string
    description: string
    /** 参数的名字和说明。全是文字，都要给 */
    parameters: Record<string, string>
    /** 有的参数 agent 没给也照样运行，这时用这里的。告诉它的仍然是要给 */
    fallbacks?: Record<string, string>
    /** 没做成时，步骤里显示的一句话，比如 Edit project doc “Coupon rules” */
    describe: (args: Record<string, string>) => string
    /** text 是告诉 agent 的话，ok 是 false 时是没做成的原因。不能抛出错误 */
    run: (args: Record<string, string>) => Promise<{ ok: boolean; text: string }>
}

/** 在 agent 那边叫什么，说明里也用这个名字，见 briefing.ts */
export const TOOL_SERVER_NAME = 'agent_home'

export const SERVER_INFO = { name: 'agent-home', version: '0.1.0' }

/** 结果里固定要有的几项。ttlMs 是 0：不让对方存着以后再用 */
const COMPLETE = { resultType: 'complete' }
const NOT_CACHED = { ttlMs: 0, cacheScope: 'private' }

/** MCP 规定的错误码：没有这个方法、参数不对 */
export const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

/** 回答一个 MCP 请求。两种走法共用 */
export type ToolRequestHandler = (request: Pick<McpOperationContext, 'method' | 'params' | 'protocolVersion'>) => Promise<McpOutcome>

/**
 * 回答 agent 关于工具的请求：有什么功能、有哪些工具、运行其中一个。
 * @param canRun 现在能不能运行工具。一轮已经结束或者会话关了以后才到的，不能再改东西，用户会不知道是谁改的
 */
export function serveTools(tools: AgentTool[], canRun: () => boolean): ToolRequestHandler {
    return async ({ method, params, protocolVersion }) => {
        switch (method) {
            case 'server/discover':
                return { result: { ...COMPLETE, ...NOT_CACHED, supportedVersions: [protocolVersion], capabilities: { tools: {} }, serverInfo: SERVER_INFO } }
            case 'tools/list':
                return { result: { ...COMPLETE, ...NOT_CACHED, tools: tools.map(toDefinition) } }
            case 'tools/call': {
                const tool = tools.find(({ name }) => name === params?.name)
                if (!tool) return { error: { code: INVALID_PARAMS, message: 'There is no tool with this name.' } }
                const { ok, text } = await runTool(tool, params?.arguments, canRun)
                return { result: { ...COMPLETE, content: [{ type: 'text', text }], isError: !ok } }
            }
            default:
                return { error: { code: METHOD_NOT_FOUND, message: 'Method not found' } }
        }
    }
}

/** 参数来自模型，类型和有没有给都不可信 */
async function runTool(tool: AgentTool, input: unknown, canRun: () => boolean): Promise<{ ok: boolean; text: string }> {
    if (!canRun()) return { ok: false, text: 'This turn has already ended, so nothing was saved.' }
    const args = readArguments(tool, input)
    const missing = Object.keys(tool.parameters).find((name) => args[name] === undefined)
    if (missing !== undefined) return { ok: false, text: `Give ${missing} as text.` }
    return tool.run(args)
}

/** 取出是文字的参数，别的不要。describe 也用它，所以缺了的不在这里报错 */
export function readArguments({ parameters, fallbacks }: AgentTool, input: unknown): Record<string, string> {
    const given = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
    return { ...fallbacks, ...Object.fromEntries(Object.keys(parameters).flatMap((name) => (typeof given[name] === 'string' ? [[name, given[name]]] : []))) }
}

function toDefinition({ name, description, parameters }: AgentTool): Record<string, unknown> {
    return {
        name,
        description,
        inputSchema: {
            type: 'object',
            properties: Object.fromEntries(Object.entries(parameters).map(([key, text]) => [key, { type: 'string', description: text }])),
            required: Object.keys(parameters),
            additionalProperties: false,
        },
        // 不写后两项的话，Ask me 下 Codex 每次都来问，而且问的时候看不出要存什么（0.172.0）。我们决定了不问：存了什么都显示在聊天里，可以撤销
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    }
}
