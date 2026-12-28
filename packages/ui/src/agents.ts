import type { AgentId, AgentModel } from '@agent-home/core'

/** 每个 agent 在界面上不一样的地方。ui 不能引入 core 的运行时代码，所以名字这里也写一份，要和 core 里的一样 */
type AgentLook = {
    name: string
    /**
     * 打开 bot 的页面时就在后台启动，发第一条消息不用等。
     * Antigravity 不行：只要新建会话，不发消息也会在它自己那里留下一条空记录，所以等有了第一条消息才启动
     */
    startsEarly: boolean
}

/** 顺序就是界面上列出来的顺序 */
export const AGENTS: Record<AgentId, AgentLook> = {
    codex: { name: 'Codex', startsEarly: true },
    antigravity: { name: 'Antigravity', startsEarly: false },
}

export const AGENT_IDS = Object.keys(AGENTS) as AgentId[]

/** 每个 agent 有哪些模型，还不知道的没有 */
export type AgentModels = Partial<Record<AgentId, AgentModel[]>>
