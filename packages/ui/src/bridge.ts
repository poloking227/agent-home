import type { AgentHomeApi, AgentInfo, Bot, BotDraft, CreateSessionResult, Doc, DocInfo, HistoryEntry, Memory, ProjectDraft, SaveBotResult, SaveDocResult, SavedSession, SaveMemoryResult, SaveProjectResult, SessionChoice } from '@agent-home/core'

/**
 * 告诉 TypeScript：网页的 window 上有一个 agentHome，它符合 AgentHomeApi 的约定。
 * 这个对象是 preload 放上去的，ui 自己的代码里看不到它是怎么来的，所以要在这里声明。
 *
 * 写成可选（?:）是因为 ui 也会在普通浏览器里单独预览，那时没有 preload，window.agentHome 不存在。
 * 在 Electron 里它一定存在。
 */
declare global {
    interface Window {
        agentHome?: AgentHomeApi
    }
}

/**
 * 让用户选择一个文件夹，取消时返回 null。
 * 在 Electron 里弹出系统面板；在浏览器里预览时没有桥，直接返回一个假路径，方便调界面。
 */
export async function pickFolder(): Promise<string | null> {
    if (!window.agentHome) {
        return '/Users/demo/Projects/preview-project'
    }
    return window.agentHome.pickFolder()
}

/**
 * 和项目里的一个 bot 开始会话，要等几秒。
 * 在浏览器里预览时没有主进程，直接返回失败，界面会像真的启动失败那样显示这句话。
 */
export async function createSession(projectId: string, botId: string): Promise<CreateSessionResult> {
    if (!window.agentHome) {
        return { ok: false, error: 'The browser preview cannot connect to an agent. Run pnpm dev and use the desktop window.' }
    }
    return window.agentHome.createSession(projectId, botId)
}

/** 项目里保存过的会话。在浏览器里预览时没有 */
export async function listSessions(projectId: string): Promise<SavedSession[]> {
    return window.agentHome?.listSessions(projectId) ?? []
}

/** 一个会话的聊天记录 */
export async function readSession(projectId: string, sessionId: string): Promise<HistoryEntry[]> {
    return window.agentHome?.readSession(projectId, sessionId) ?? []
}

/** 恢复一个保存过的会话 */
export async function resumeSession(projectId: string, sessionId: string, choice: SessionChoice): Promise<CreateSessionResult> {
    return window.agentHome?.resumeSession(projectId, sessionId, choice) ?? { ok: false, error: 'The browser preview cannot connect to an agent.' }
}

/** 保存项目。在浏览器里预览时不真的保存，直接当作成功，方便调界面 */
export async function saveProject(draft: ProjectDraft): Promise<SaveProjectResult> {
    if (!window.agentHome) {
        return { ok: true, project: { id: draft.id ?? `preview-${Date.now()}`, name: draft.name || 'Preview', folders: draft.folders } }
    }
    return window.agentHome.saveProject(draft)
}

/** 本机的 agent。在浏览器里预览时返回假的，方便调界面 */
export async function listAgents(): Promise<AgentInfo[]> {
    return window.agentHome?.listAgents() ?? [{ id: 'codex', name: 'Codex', path: '/usr/local/bin/codex', version: '0.0.0' }]
}

/** 项目的全部 bot。在浏览器里预览时只有 General */
export async function listBots(projectId: string): Promise<Bot[]> {
    return window.agentHome?.listBots(projectId) ?? [{ id: 'general', name: 'General', icon: 'classic', instructions: '', permissionMode: 'ask', builtIn: true }]
}

/** 保存 bot。在浏览器里预览时不真的保存，直接当作成功 */
export async function saveBot(projectId: string, draft: BotDraft): Promise<SaveBotResult> {
    return window.agentHome?.saveBot(projectId, draft) ?? { ok: true, bot: { ...draft, id: draft.id ?? `preview-${Date.now()}` } }
}

/** 项目的全部记忆。在浏览器里预览时没有 */
export async function readMemory(projectId: string): Promise<Memory[]> {
    return window.agentHome?.readMemory(projectId) ?? []
}

/** 保存项目的记忆，previous 是改之前的。在浏览器里预览时不真的保存，直接当作成功 */
export async function saveMemory(projectId: string, items: Memory[], previous: Memory[]): Promise<SaveMemoryResult> {
    return window.agentHome?.saveMemory(projectId, items, previous) ?? { ok: true, items }
}

/** 项目的全部文档，不含正文。在浏览器里预览时没有 */
export async function listDocs(projectId: string): Promise<DocInfo[]> {
    return window.agentHome?.listDocs(projectId) ?? []
}

/** 一篇文档的正文。在浏览器里预览时是空的 */
export async function readDoc(projectId: string, title: string): Promise<string> {
    return window.agentHome?.readDoc(projectId, title) ?? ''
}

/** 保存一篇文档，previous 是改之前的，新建时没有。在浏览器里预览时不真的保存，直接当作成功 */
export async function saveDoc(projectId: string, doc: Doc, previous?: Doc): Promise<SaveDocResult> {
    return window.agentHome?.saveDoc(projectId, doc, previous) ?? { ok: true, doc: { title: doc.title.trim(), updatedAt: Date.now() } }
}

/** 删除一篇文档。在浏览器里预览时不真的删除，直接当作成功 */
export async function deleteDoc(projectId: string, title: string): Promise<void> {
    await window.agentHome?.deleteDoc(projectId, title)
}

/** 取路径的最后一段作为文件夹名，同时兼容 macOS 的 / 和 Windows 的 \ */
export function folderName(path: string): string {
    return path.split(/[\\/]/).filter((part) => part !== '').at(-1) ?? path
}

/** 把 macOS 用户目录的部分换成 ~，路径短一些，只用来显示。/Users/Shared 是公用的文件夹，不是某个用户的目录，不缩短 */
export function shortPath(path: string): string {
    return window.agentHome?.platform === 'darwin' ? path.replace(/^\/Users\/(?!Shared(?:\/|$))[^/]+/, '~') : path
}
