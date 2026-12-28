import { ipcMain } from 'electron'
import type { AgentId, AgentInfo, AgentModel } from '@agent-home/core'
import { DEFAULT_AGENT, describeAgents, findInstalledAgent, isAgentId, listAgentModels } from '@agent-home/core/node'

/** General 用哪个 agent，找到以后记下来：每次找要几百毫秒，而每次打开项目都要用 */
let general: AgentId | undefined
/** 正在找的那一次。App 刚打开时，下面提前找的和打开项目时要的往往碰在一起，等同一次就行 */
let looking: Promise<AgentId | undefined> | undefined

/** General 用这台电脑上装了的，有 Codex 就用 Codex。都没装时是 Codex，下次再找一遍：用户可能刚装好 */
export async function generalAgent(): Promise<AgentId> {
    if (general) return general
    looking ??= findInstalledAgent().finally(() => {
        looking = undefined
    })
    general = await looking
    return general ?? DEFAULT_AGENT
}

/** 登记 agent 相关的 IPC 频道，要在创建窗口之前调用。每次都重新查：用户可能刚装好或者升级了 */
export function registerAgentHandlers(): void {
    ipcMain.handle('agent-home:list-agents', (): Promise<AgentInfo[]> => describeAgents())
    ipcMain.handle('agent-home:list-models', async (_event, agentId: unknown): Promise<AgentModel[] | null> => {
        if (!isAgentId(agentId)) throw new Error('Invalid agent')
        return listAgentModels(agentId)
    })
    // 现在就开始找，打开项目时才不用等。找不到也没关系，用到时会再找
    generalAgent().catch((error: unknown) => console.warn('[agents] could not look for agents:', error))
}
