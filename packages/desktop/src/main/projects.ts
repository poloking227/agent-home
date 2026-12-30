import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { ipcMain } from 'electron'
import type { Project, ProjectDraft, SaveProjectResult } from '@agent-home/core'
import { findDataFolder, hasSharedContent, ProjectStore } from '@agent-home/core/node'

/**
 * 主进程里的项目管理：把 core 的 ProjectStore 接到 IPC 上。
 */

/**
 * 用户的数据都放在 ~/.hutling，和 ~/.codex、~/.claude 一样，好找也好备份。以前叫 ~/.agent-home，这里会改成新的名字。
 * 不用 Electron 的 userData：那里混着浏览器缓存、Cookie 等一堆东西，而且开发版和打包版的位置不同。
 * 环境变量 AGENT_HOME_DIR 可以换成别的目录，测试时用它，避免动到真实的数据。
 */
const DATA_DIR = process.env.AGENT_HOME_DIR ? resolve(process.env.AGENT_HOME_DIR) : findDataFolder(homedir())

export const projectStore = new ProjectStore(DATA_DIR)

/**
 * 登记项目相关的 IPC 频道，要在创建窗口之前调用。
 * @param closeProjectSessions 删除项目后关掉它的会话，由 sessions.ts 提供。从参数传进来，两个文件就不用互相引用
 */
export function registerProjectHandlers(closeProjectSessions: (projectId: string) => void): void {
    ipcMain.handle('agent-home:list-projects', (): Promise<Project[]> => projectStore.list())

    ipcMain.handle('agent-home:check-folders', (_event, folders: unknown): Promise<(string | null)[]> => {
        if (!isStringArray(folders)) throw new Error('Invalid folders')
        return projectStore.checkFolders(folders)
    })

    ipcMain.handle('agent-home:has-shared-content', (_event, folder: unknown): Promise<boolean> => {
        if (typeof folder !== 'string') throw new Error('Invalid folder')
        return hasSharedContent(folder)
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
        // 先删再关会话：删除失败时会话还能继续用。删除期间刚开始启动的会话已经登记过，也会被关掉
        await projectStore.delete(projectId)
        closeProjectSessions(projectId)
    })
}

function isStringArray(value: unknown): value is string[] {
    // Array.from 把数组里的空位变成 undefined，every 会跳过空位，直接用查不出来
    return Array.isArray(value) && Array.from(value).every((item) => typeof item === 'string')
}

/** 参数来自网页，类型不可信，要检查 */
function isProjectDraft(value: unknown): value is ProjectDraft {
    if (typeof value !== 'object' || value === null) return false
    const { id, name, folders, shared } = value as Record<string, unknown>
    return (id === undefined || typeof id === 'string') && typeof name === 'string' && isStringArray(folders) && (shared === undefined || typeof shared === 'boolean')
}
