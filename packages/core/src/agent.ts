/** 支持的 agent。会存进 Bot 和会话的文件，只能增加，不能改名 */
export const AGENT_IDS = ['codex', 'antigravity'] as const
export type AgentId = (typeof AGENT_IDS)[number]

/** 以前存的 Bot 和会话没有写用哪个，都是 Codex */
export const DEFAULT_AGENT: AgentId = 'codex'

/** 检查一个值是不是支持的 agent。网页传来的参数和文件里的内容都不可信 */
export function isAgentId(value: unknown): value is AgentId {
    return AGENT_IDS.some((id) => id === value)
}

/** 本机的一个 agent：Bot 背后真正干活的程序 */
export type AgentInfo = {
    id: AgentId
    name: string
    /** 会话实际启动的那个程序的完整路径。没有就是在本机找不到 */
    path?: string
    /** 比如 '0.172.0'。找到了程序，但读不出版本时没有，不影响使用 */
    version?: string
}
