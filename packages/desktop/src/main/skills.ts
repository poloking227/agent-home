import { ipcMain } from 'electron'
import type { ProjectSkills, SaveSkillsResult } from '@agent-home/core'
import { isNameList, SkillStore, type AgentSkills } from '@agent-home/core/node'
import { projectStore } from './projects'

/**
 * 主进程里的 skill 管理：把 core 的 SkillStore 接到 IPC 上。
 */
const skillStore = new SkillStore(projectStore)

/** 登记 skill 相关的 IPC 频道，要在创建窗口之前调用 */
export function registerSkillHandlers(): void {
    ipcMain.handle('agent-home:list-skills', async (_event, projectId: unknown): Promise<ProjectSkills> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return skillStore.list(projectId)
    })

    ipcMain.handle('agent-home:save-skills', async (_event, projectId: unknown, names: unknown): Promise<SaveSkillsResult> => {
        if (typeof projectId !== 'string' || !isNameList(names)) return { ok: false, error: 'Invalid skills' }
        try {
            return await skillStore.save(projectId, names)
        } catch (error) {
            // 比如磁盘满了、没有写入权限
            console.error('[skills] saving failed:', error)
            return { ok: false, error: 'The skills could not be saved.' }
        }
    })
}

/** 会话能用的 skill，folders 是会话的文件夹。读不出来时返回 undefined：不能因此就不让聊天，由调用方决定怎么办 */
export async function skillsForAgent(projectId: string, folders: string[]): Promise<AgentSkills | undefined> {
    try {
        return await skillStore.forAgent(projectId, folders)
    } catch (error) {
        console.warn('[skills] could not be read:', error)
        return undefined
    }
}
