import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { ipcMain } from 'electron'
import type { Project, ProjectDraft, SaveProjectResult } from '@agent-home/core'
import { checkFolders, ProjectStore } from '@agent-home/core/node'

/**
 * 主进程里的项目管理：把 core 的 ProjectStore 接到 IPC 上。
 */

/**
 * 用户的数据都放在这里，和 ~/.codex、~/.claude 一样，好找也好备份。
 * 不用 Electron 的 userData：那里混着浏览器缓存、Cookie 等一堆东西，而且开发版和打包版的位置不同。
 * 环境变量 AGENT_HOME_DIR 可以换成别的目录，测试时用它，避免动到真实的数据。
 */
const DATA_DIR = process.env.AGENT_HOME_DIR ? resolve(process.env.AGENT_HOME_DIR) : join(homedir(), '.agent-home')

export const projectStore = new ProjectStore(join(DATA_DIR, 'projects'))

/**
 * 登记项目相关的 IPC 频道，要在创建窗口之前调用。
 * @param closeProjectSessions 删除项目前先关掉它的会话，由 sessions.ts 提供。从参数传进来，两个文件就不用互相引用
 */
export function registerProjectHandlers(closeProjectSessions: (projectId: string) => void): void {
    ipcMain.handle('agent-home:list-projects', (): Promise<Project[]> => projectStore.list())

    ipcMain.handle('agent-home:check-folders', (_event, folders: unknown): Promise<(string | null)[]> => {
        if (!isStringArray(folders)) throw new Error('Invalid folders')
        return checkFolders(folders)
    })

    ipcMain.handle('agent-home:save-project', async (_event, draft: unknown): Promise<SaveProjectResult> => {
        if (!isProjectDraft(draft)) return { ok: false, error: 'Invalid project' }
        try {
            return await projectStore.save(draft)
        } catch (error) {
            // 比如磁盘满了、没有写入权限
            console.error('[projects] saving failed:', error)
            return { ok: false, error: 'The project could not be saved.' }
        }
    })

    ipcMain.handle('agent-home:delete-project', async (_event, projectId: unknown): Promise<void> => {
        if (typeof projectId !== 'string') return
        closeProjectSessions(projectId)
        await projectStore.delete(projectId)
    })
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

/** 参数来自网页，类型不可信，要检查 */
function isProjectDraft(value: unknown): value is ProjectDraft {
    if (typeof value !== 'object' || value === null) return false
    const { id, name, folders } = value as Record<string, unknown>
    return (id === undefined || typeof id === 'string') && typeof name === 'string' && isStringArray(folders)
}
