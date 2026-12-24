import { ipcMain } from 'electron'
import type { DeletedDoc, DiffLine, DocHistory, DocInfo, FoundDoc, SaveDocResult } from '@agent-home/core'
import { DocStore, formatDocs, isDoc } from '@agent-home/core/node'
import { projectStore } from './projects'

/**
 * 主进程里的文档管理：把 core 的 DocStore 接到 IPC 上。
 */
export const docStore = new DocStore(projectStore)

/** 登记文档相关的 IPC 频道，要在创建窗口之前调用 */
export function registerDocHandlers(): void {
    ipcMain.handle('agent-home:list-docs', async (_event, projectId: unknown): Promise<DocInfo[]> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return docStore.list(projectId)
    })

    ipcMain.handle('agent-home:read-doc', async (_event, projectId: unknown, title: unknown): Promise<string> => {
        if (typeof projectId !== 'string' || typeof title !== 'string') throw new Error('Invalid doc')
        return docStore.read(projectId, title)
    })

    ipcMain.handle('agent-home:save-doc', async (_event, projectId: unknown, doc: unknown, previous: unknown): Promise<SaveDocResult> => {
        if (typeof projectId !== 'string' || !isDoc(doc) || (previous !== undefined && !isDoc(previous))) return { ok: false, error: 'Invalid doc' }
        try {
            return await docStore.save(projectId, doc, previous)
        } catch (error) {
            // 比如磁盘满了、没有写入权限
            console.error('[docs] saving failed:', error)
            return { ok: false, error: 'This doc could not be saved. Try again.' }
        }
    })

    ipcMain.handle('agent-home:delete-doc', async (_event, projectId: unknown, title: unknown): Promise<void> => {
        if (typeof projectId !== 'string' || typeof title !== 'string') return
        await docStore.delete(projectId, title)
    })

    ipcMain.handle('agent-home:read-doc-history', async (_event, projectId: unknown, title: unknown): Promise<DocHistory> => {
        if (typeof projectId !== 'string' || typeof title !== 'string') throw new Error('Invalid doc')
        return docStore.readHistory(projectId, title)
    })

    ipcMain.handle('agent-home:diff-doc', async (_event, projectId: unknown, historyId: unknown, from: unknown, to: unknown): Promise<DiffLine[] | null> => {
        if (typeof projectId !== 'string' || typeof historyId !== 'string' || !isInteger(from) || !isInteger(to)) throw new Error('Invalid version')
        return docStore.diff(projectId, historyId, from, to)
    })

    ipcMain.handle('agent-home:restore-doc', async (_event, projectId: unknown, historyId: unknown, number: unknown): Promise<SaveDocResult> => {
        if (typeof projectId !== 'string' || typeof historyId !== 'string' || !isInteger(number)) return { ok: false, error: 'Invalid version' }
        try {
            return await docStore.restore(projectId, historyId, number)
        } catch (error) {
            console.error('[docs] restoring failed:', error)
            return { ok: false, error: 'This version could not be restored. Try again.' }
        }
    })

    ipcMain.handle('agent-home:find-doc', async (_event, projectId: unknown, historyId: unknown): Promise<FoundDoc | null> => {
        if (typeof projectId !== 'string' || typeof historyId !== 'string') throw new Error('Invalid doc')
        return docStore.find(projectId, historyId)
    })

    ipcMain.handle('agent-home:list-deleted-docs', async (_event, projectId: unknown): Promise<DeletedDoc[]> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return docStore.listDeleted(projectId)
    })

    ipcMain.handle('agent-home:delete-doc-forever', async (_event, projectId: unknown, historyId: unknown): Promise<void> => {
        if (typeof projectId !== 'string' || typeof historyId !== 'string') return
        await docStore.deleteForever(projectId, historyId)
    })
}

function isInteger(value: unknown): value is number {
    return Number.isInteger(value)
}

/** 发给 agent 用的，项目现在有哪些文档，没有就是空字符串。读不出来时返回 undefined：不能因此就不让聊天，由调用方决定怎么办 */
export async function docsForAgent(projectId: string): Promise<string | undefined> {
    try {
        return formatDocs(await docStore.list(projectId))
    } catch (error) {
        console.warn('[docs] could not be read:', error)
        return undefined
    }
}
