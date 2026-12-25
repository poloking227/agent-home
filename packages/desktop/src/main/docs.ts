import { ipcMain } from 'electron'
import type { DeletedDoc, DiffLine, DocHistory, FoundDoc, ProjectDocs, SaveDocResult } from '@agent-home/core'
import { DocStore, isDoc, isDocRef, type AgentDocs } from '@agent-home/core/node'
import { projectStore } from './projects'

/**
 * 主进程里的文档管理：把 core 的 DocStore 接到 IPC 上。
 */
export const docStore = new DocStore(projectStore)

/** 登记文档相关的 IPC 频道，要在创建窗口之前调用 */
export function registerDocHandlers(): void {
    ipcMain.handle('agent-home:list-docs', async (_event, projectId: unknown): Promise<ProjectDocs> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return docStore.list(projectId)
    })

    ipcMain.handle('agent-home:read-doc', async (_event, projectId: unknown, doc: unknown): Promise<string> => {
        if (typeof projectId !== 'string' || !isDocRef(doc)) throw new Error('Invalid doc')
        return docStore.read(projectId, doc)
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

    ipcMain.handle('agent-home:delete-doc', async (_event, projectId: unknown, doc: unknown): Promise<void> => {
        if (typeof projectId !== 'string' || !isDocRef(doc)) return
        await docStore.delete(projectId, doc)
    })

    ipcMain.handle('agent-home:move-doc', async (_event, projectId: unknown, doc: unknown): Promise<SaveDocResult> => {
        if (typeof projectId !== 'string' || !isDocRef(doc)) return { ok: false, error: 'Invalid doc' }
        try {
            return await docStore.move(projectId, doc)
        } catch (error) {
            console.error('[docs] moving failed:', error)
            return { ok: false, error: 'This doc could not be moved. Try again.' }
        }
    })

    ipcMain.handle('agent-home:read-doc-history', async (_event, projectId: unknown, doc: unknown): Promise<DocHistory> => {
        if (typeof projectId !== 'string' || !isDocRef(doc)) throw new Error('Invalid doc')
        return docStore.readHistory(projectId, doc)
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

/** 发给 agent 用的，项目现在有哪些文档，没有就是空字符串。读不出来时没有 text：不能因此就不让聊天，由调用方决定怎么办 */
export async function docsForAgent(projectId: string): Promise<Partial<AgentDocs>> {
    try {
        return await docStore.forAgent(projectId)
    } catch (error) {
        console.warn('[docs] could not be read:', error)
        return {}
    }
}
