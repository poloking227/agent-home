import type { AgentHomeApi, AgentInfo, Bot, BotDraft, CreateSessionResult, DeletedDoc, DiffLine, Doc, DocHistory, DocInfo, FoundDoc, HistoryEntry, Memory, MemorySavedEvent, ProjectDraft, ProjectSkills, SaveBotResult, SaveDocResult, SavedSession, SaveMemoryResult, SaveProjectResult, SaveSkillsResult, SessionChoice, UndoMemoryResult } from '@agent-home/core'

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

/** 撤销 bot 在某个会话里对记忆的一次修改。在浏览器里预览时不真的撤销，直接当作成功 */
export async function undoMemory(projectId: string, sessionId: string, saved: MemorySavedEvent): Promise<UndoMemoryResult> {
    return window.agentHome?.undoMemory(projectId, sessionId, saved) ?? { ok: true }
}

/**
 * bot 改了记忆或者文档时调用 listener，正开着的页面靠它重新读。返回取消订阅的函数。
 * 不看是哪个项目的：多读一次没有坏处
 */
export function onBotSaved(type: 'memory_saved' | 'doc_saved', listener: () => void): (() => void) | undefined {
    return window.agentHome?.onSessionEvent(({ event }) => {
        if (event.type === type) listener()
    })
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

/** 在浏览器里预览时的历史，删掉的那一篇也用它。预览时没有文档，要从 Deleted docs 进去才看得到历史和 diff */
const PREVIEW_HISTORY: DocHistory = {
    id: 'preview',
    versions: [
        { number: 2, savedAt: Date.UTC(2026, 11, 11), by: 'user', title: 'Holiday sale plan', lines: { added: 1, removed: 1 }, summary: 'The sale runs until January 2.' },
        { number: 1, savedAt: Date.UTC(2026, 11, 4), by: 'user', title: 'Holiday sale plan', lines: { added: 9, removed: 0 }, summary: 'The sale runs until December 31.' },
    ],
}

/** 一篇文档的历史。在浏览器里预览时是假的 */
export async function readDocHistory(projectId: string, title: string): Promise<DocHistory> {
    return window.agentHome?.readDocHistory(projectId, title) ?? PREVIEW_HISTORY
}

/** 从第 from 版到第 to 版改了什么。在浏览器里预览时不管比哪两版，都是同一份假的 */
export async function diffDoc(projectId: string, historyId: string, from: number, to: number): Promise<DiffLine[] | null> {
    return window.agentHome?.diffDoc(projectId, historyId, from, to) ?? [
        { before: 1, parts: [{ text: 'The sale runs until ', changed: false }, { text: 'December 31', changed: true }, { text: '.', changed: false }] },
        { after: 1, parts: [{ text: 'The sale runs until ', changed: false }, { text: 'January 2', changed: true }, { text: '.', changed: false }] },
        ...[2, 3, 4, 5, 6, 7, 8, 9].map((line) => ({ before: line, after: line, parts: [{ text: `Line ${line} is the same in both.`, changed: false }] })),
    ]
}

/** 恢复到第 number 版，删掉的也用它找回。在浏览器里预览时不真的恢复，直接当作成功 */
export async function restoreDoc(projectId: string, historyId: string, number: number): Promise<SaveDocResult> {
    return window.agentHome?.restoreDoc(projectId, historyId, number) ?? { ok: true, doc: { title: 'Holiday sale plan', updatedAt: Date.now() } }
}

/** 一份历史是哪一篇的，彻底删除了时是 null。在浏览器里预览时总是那篇假的 */
export async function findDoc(projectId: string, historyId: string): Promise<FoundDoc | null> {
    return window.agentHome ? window.agentHome.findDoc(projectId, historyId) : { title: 'Holiday sale plan', deleted: true }
}

/** 删掉了、还能找回的文档。在浏览器里预览时有一篇假的 */
export async function listDeletedDocs(projectId: string): Promise<DeletedDoc[]> {
    return window.agentHome?.listDeletedDocs(projectId) ?? [{ ...PREVIEW_HISTORY, deletedAt: Date.UTC(2026, 11, 21) }]
}

/** 彻底删除一篇已经删掉的文档。在浏览器里预览时不真的删除，直接当作成功 */
export async function deleteDocForever(projectId: string, historyId: string): Promise<void> {
    await window.agentHome?.deleteDocForever(projectId, historyId)
}

/** 项目能用哪些 skill，以及可以选哪些。在浏览器里预览时有两个假的 */
export async function listSkills(projectId: string): Promise<ProjectSkills> {
    return window.agentHome?.listSkills(projectId) ?? {
        chosen: ['release-notes'],
        installed: [
            { name: 'release-notes', description: 'Write release notes for a version.', from: '~/.agents/skills' },
            { name: 'ui-polish', description: 'Fix spacing, color, type and copy on a page so that it looks designed.', from: '~/.claude/skills' },
        ],
        fromFolders: [],
        searched: ['.agents/skills', '.claude/skills'],
    }
}

/** 换成选用这些 skill。在浏览器里预览时不真的保存，直接当作成功 */
export async function saveSkills(projectId: string, names: string[]): Promise<SaveSkillsResult> {
    return window.agentHome?.saveSkills(projectId, names) ?? { ok: true, chosen: [...names].sort() }
}

/** 取路径的最后一段作为文件夹名，同时兼容 macOS 的 / 和 Windows 的 \ */
export function folderName(path: string): string {
    return path.split(/[\\/]/).filter((part) => part !== '').at(-1) ?? path
}

/** 把 macOS 用户目录的部分换成 ~，路径短一些，只用来显示。/Users/Shared 是公用的文件夹，不是某个用户的目录，不缩短 */
export function shortPath(path: string): string {
    return window.agentHome?.platform === 'darwin' ? path.replace(/^\/Users\/(?!Shared(?:\/|$))[^/]+/, '~') : path
}
