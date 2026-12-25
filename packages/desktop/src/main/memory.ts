import { ipcMain } from 'electron'
import type { ProjectMemory, SaveMemoryResult } from '@agent-home/core'
import { isMemoryList, MemoryStore, type AgentMemory } from '@agent-home/core/node'
import { projectStore } from './projects'

/**
 * 主进程里的记忆管理：把 core 的 MemoryStore 接到 IPC 上。撤销和挪动 bot 存的要写进聊天记录，所以在 sessions.ts 里。
 */
export const memoryStore = new MemoryStore(projectStore)

/** 登记记忆相关的 IPC 频道，要在创建窗口之前调用 */
export function registerMemoryHandlers(): void {
    ipcMain.handle('agent-home:read-memory', async (_event, projectId: unknown): Promise<ProjectMemory> => {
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

/** 发给 agent 用的，项目现在的全部记忆，没有就是空字符串。读不出来时没有 text：不能因此就不让聊天，由调用方决定怎么办 */
export async function memoryForAgent(projectId: string): Promise<Partial<AgentMemory> & Pick<AgentMemory, 'sharing'>> {
    try {
        return await memoryStore.forAgent(projectId)
    } catch (error) {
        console.warn('[memory] could not be read:', error)
        // 有没有共享仍然要知道：它决定给 agent 哪一套工具和规则
        return { sharing: (await projectStore.get(projectId))?.shared ?? false }
    }
}
