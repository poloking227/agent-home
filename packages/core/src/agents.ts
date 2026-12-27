import type { AgentId, AgentInfo } from './agent.ts'
import type { AgentDriver } from './agentDriver.ts'
import { describeProgram, loginShellPath } from './agentProgram.ts'
import { codex } from './codex.ts'

/** 支持的全部 agent。接进新的一家：写一份 AgentDriver，加在这里，AGENT_IDS 里也要加 */
export const AGENTS: Record<AgentId, AgentDriver> = { codex }

/** 每个 agent 在本机的位置和版本，没有安装的也有，只是没有 path。每次都重新查，用户可能刚装好或者升级了 */
export async function describeAgents(): Promise<AgentInfo[]> {
    const searchPath = await loginShellPath()
    return Promise.all(Object.values(AGENTS).map((driver) => describeProgram({ id: driver.id, name: driver.name }, driver.program, searchPath)))
}
