import { AGENT_IDS, type AgentId, type AgentInfo } from './agent.ts'
import type { AgentDriver } from './agentDriver.ts'
import { describeProgram, findProgram, loginShellPath } from './agentProgram.ts'
import { antigravity } from './antigravity.ts'
import { codex } from './codex.ts'
import type { AgentModel } from './model.ts'

/** 支持的全部 agent。接进新的一家：写一份 AgentDriver，加在这里，AGENT_IDS 里也要加 */
export const AGENTS: Record<AgentId, AgentDriver> = { codex, antigravity }

/** 每个 agent 在本机的位置和版本，没有安装的也有，只是没有 path。每次都重新查，用户可能刚装好或者升级了 */
export async function describeAgents(): Promise<AgentInfo[]> {
    const searchPath = await loginShellPath()
    return Promise.all(Object.values(AGENTS).map((driver) => describeProgram({ id: driver.id, name: driver.name }, driver.program, searchPath)))
}

/** 按 AGENT_IDS 的顺序，第一个装了的 agent。都没装时是 undefined */
export async function findInstalledAgent(): Promise<AgentId | undefined> {
    const searchPath = await loginShellPath()
    for (const id of AGENT_IDS) if ((await findProgram(AGENTS[id].program, searchPath)).command) return id
    return undefined
}

/** 不启动会话，问一个 agent 有哪些模型。只能在会话里才知道的（Codex）返回 null；没有安装，或者问不到时抛出错误 */
export async function listAgentModels(id: AgentId): Promise<AgentModel[] | null> {
    const { program, listModels, notFound } = AGENTS[id]
    if (!listModels) return null
    const { command, searchPath } = await findProgram(program)
    if (!command) throw new Error(notFound)
    return listModels({ command, searchPath })
}
