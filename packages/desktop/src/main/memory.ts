import { ipcMain } from 'electron'
import type { Memory, SaveMemoryResult } from '@agent-home/core'
import { formatMemory, isMemoryList, MemoryStore } from '@agent-home/core/node'
import { projectStore } from './projects'

/**
 * 主进程里的记忆管理：把 core 的 MemoryStore 接到 IPC 上。撤销 bot 的修改要写进聊天记录，所以在 sessions.ts 里。
 */
export const memoryStore = new MemoryStore(projectStore)

/** 登记记忆相关的 IPC 频道，要在创建窗口之前调用 */
export function registerMemoryHandlers(): void {
    ipcMain.handle('agent-home:read-memory', async (_event, projectId: unknown): Promise<Memory[]> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return memoryStore.read(projectId)
    })

    ipcMain.handle('agent-home:save-memory', async (_event, projectId: unknown, items: unknown, previous: unknown): Promise<SaveMemoryResult> => {
        if (typeof projectId !== 'string' || !isMemoryList(items) || !isMemoryList(previous)) return { ok: false, error: 'Invalid memory' }
        try {
            return await memoryStore.save(projectId, items, previous)
        } catch (error) {
            // 比如磁盘满了、没有写入权限
            console.error('[memory] saving failed:', error)
            return { ok: false, error: 'The memory could not be saved.' }
        }
    })
}

/** 发给 agent 用的，项目现在的全部记忆，没有就是空字符串。读不出来时返回 undefined：不能因此就不让聊天，由调用方决定怎么办 */
export async function memoryForAgent(projectId: string): Promise<string | undefined> {
    try {
        return formatMemory(await memoryStore.read(projectId))
    } catch (error) {
        console.warn('[memory] could not be read:', error)
        return undefined
    }
}
