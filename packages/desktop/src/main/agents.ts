import { ipcMain } from 'electron'
import type { AgentInfo } from '@agent-home/core'
import { describeCodex } from '@agent-home/core/node'

/** 登记 agent 相关的 IPC 频道，要在创建窗口之前调用。每次都重新查：用户可能刚装好或者升级了 */
export function registerAgentHandlers(): void {
    ipcMain.handle('agent-home:list-agents', async (): Promise<AgentInfo[]> => [await describeCodex()])
}
