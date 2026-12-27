import { ipcMain } from 'electron'
import type { Bot, SaveBotResult } from '@agent-home/core'
import { BotStore, isBotDraft } from '@agent-home/core/node'
import { generalAgent } from './agents'
import { projectStore } from './projects'
import { sessionStore } from './sessionStore'

/**
 * 主进程里的 Bot 管理：把 core 的 BotStore 接到 IPC 上。
 */
export const botStore = new BotStore(projectStore, generalAgent)

/**
 * 登记 Bot 相关的 IPC 频道，要在创建窗口之前调用。
 * @param closeBotSessions 删除 Bot 后关掉它的会话，由 sessions.ts 提供
 */
export function registerBotHandlers(closeBotSessions: (projectId: string, botId: string) => void): void {
    ipcMain.handle('agent-home:list-bots', async (_event, projectId: unknown): Promise<Bot[]> => {
        if (typeof projectId !== 'string') throw new Error('Invalid project')
        return botStore.list(projectId)
    })

    ipcMain.handle('agent-home:save-bot', async (_event, projectId: unknown, draft: unknown): Promise<SaveBotResult> => {
        if (typeof projectId !== 'string' || !isBotDraft(draft)) return { ok: false, error: 'Invalid bot' }
        try {
            return await botStore.save(projectId, draft)
        } catch (error) {
            console.error('[bots] saving failed:', error)
            return { ok: false, error: 'The bot could not be saved.' }
        }
    })

    ipcMain.handle('agent-home:delete-bot', async (_event, projectId: unknown, botId: unknown): Promise<void> => {
        if (typeof projectId !== 'string' || typeof botId !== 'string') return
        // General 删不掉，也就不能关它的会话
        if ((await botStore.get(projectId, botId))?.builtIn) return
        // 先删会话再删 bot：中途失败的话 bot 还在，可以再删一次；反过来的话，剩下的会话没有 bot，再也看不到了
        await sessionStore.deleteByBot(projectId, botId)
        await botStore.delete(projectId, botId)
        closeBotSessions(projectId, botId)
        // 删除期间可能刚好有一个会话发出第一条消息、存了下来，关掉以后再清一遍
        await sessionStore.deleteByBot(projectId, botId)
    })
}
