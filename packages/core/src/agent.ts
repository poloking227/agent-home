/** 本机的一个 agent：Bot 背后真正干活的程序。目前只支持 Codex */
export type AgentInfo = {
    id: 'codex'
    name: string
    /** 会话实际启动的那个程序的完整路径。没有就是在本机找不到 */
    path?: string
    /** 比如 '0.172.0'。找到了程序，但读不出版本时没有，不影响使用 */
    version?: string
}
