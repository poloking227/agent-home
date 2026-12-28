import type { AgentHomeApi, AgentId, AgentInfo, AgentModel, Bot, BotDraft, CommitDraft, CommitResult, CreateSessionResult, DeletedDoc, DiffLine, Doc, DocHistory, DocInfo, DocRef, FoundDoc, HistoryEntry, LeaveResult, Memory, MemorySavedEvent, MergeDraft, MergeResult, MoveMemoryResult, Project, ProjectDocs, ProjectDraft, ProjectMemory, ProjectPullRequests, ProjectSkills, PullRequestBase, PullRequestDraft, PullRequestFolder, PullRequestResult, PullRequestState, PullRequestTarget, PushResult, RepositoryRef, RepositoryState, SaveBotResult, SaveDocResult, SavedSession, SaveMemoryResult, SaveProjectResult, SaveSkillsResult, SessionChoice, UndoChangesResult, UndoMemoryResult, WrittenCommit, WrittenPullRequest } from '@agent-home/core'
import { isSameDoc, refOf } from './docs/docRef.ts'
import { moveAt } from './memory/memoryEdit.ts'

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

/** 在浏览器里预览时的项目，第一个和团队共享，第二个没有。新建和改过的也放进来，关掉页面就没了 */
const previewProjects: Project[] = [
    { id: 'preview-shared', name: 'Shop', folders: ['/Users/demo/Projects/shop-web', '/Users/demo/Projects/shop-api'], shared: true },
    { id: 'preview-own', name: 'Blog', folders: ['/Users/demo/Projects/blog'], shared: false },
]

/** 全部项目。在浏览器里预览时有两个假的 */
export async function listProjects(): Promise<Project[]> {
    return window.agentHome?.listProjects() ?? [...previewProjects]
}

/** 保存项目。在浏览器里预览时只记在内存里 */
export async function saveProject(draft: ProjectDraft): Promise<SaveProjectResult> {
    if (window.agentHome) return window.agentHome.saveProject(draft)
    const project = { id: draft.id ?? `preview-${Date.now()}`, name: draft.name || 'Preview', folders: draft.folders, shared: draft.shared ?? (previewProjects.find(({ id }) => id === draft.id)?.shared ?? (await hasSharedContent(draft.folders[0] ?? ''))) }
    const at = previewProjects.findIndex(({ id }) => id === project.id)
    previewProjects.splice(at < 0 ? previewProjects.length : at, 1, project)
    return { ok: true, project }
}

/** 主文件夹里有没有团队共享的内容。在浏览器里预览时，只有上面那个共享的项目的主文件夹里有 */
export async function hasSharedContent(folder: string): Promise<boolean> {
    return window.agentHome?.hasSharedContent(folder) ?? folder === '/Users/demo/Projects/shop-web'
}

/** 本机的 agent。在浏览器里预览时返回假的，方便调界面 */
export async function listAgents(): Promise<AgentInfo[]> {
    return window.agentHome?.listAgents() ?? [
        { id: 'codex', name: 'Codex', path: '/usr/local/bin/codex', version: '0.0.0' },
        { id: 'antigravity', name: 'Antigravity' },
    ]
}

/** 不启动会话，问一个 agent 有哪些模型，只有会话里才知道的是 null。在浏览器里预览时都不知道 */
export async function listModels(agentId: AgentId): Promise<AgentModel[] | null> {
    return window.agentHome?.listModels(agentId) ?? null
}

/** 项目的全部 bot。在浏览器里预览时只有 General */
export async function listBots(projectId: string): Promise<Bot[]> {
    return window.agentHome?.listBots(projectId) ?? [{ id: 'general', name: 'General', icon: 'classic', instructions: '', agentId: 'codex', permissionMode: 'ask', builtIn: true }]
}

/** 保存 bot。在浏览器里预览时不真的保存，直接当作成功 */
export async function saveBot(projectId: string, draft: BotDraft): Promise<SaveBotResult> {
    return window.agentHome?.saveBot(projectId, draft) ?? { ok: true, bot: { ...draft, id: draft.id ?? `preview-${Date.now()}` } }
}

/** 在浏览器里预览时，上面两个项目的记忆。没有共享的那个只看得到后面两条自己的，新建的项目里没有记忆 */
const PREVIEW_MEMORY: Memory[] = [
    { text: 'Amounts are stored in cents.', updatedAt: Date.UTC(2026, 11, 2), person: 'Li Wei', shared: true, file: '2026-12-02-7c0d.md' },
    { text: 'Use pnpm, not npm.', updatedAt: Date.UTC(2026, 11, 2), shared: true, file: '2026-12-02-a41f.md' },
    { text: '', shared: true, file: '2026-12-02-4e1b.md', problem: 'conflict' },
    { text: 'Keep existing endpoints working, and add a new version when a response has to change.', updatedAt: Date.UTC(2026, 11, 15), person: 'Li Wei', by: 'Reviewer', shared: true, file: '2026-12-15-90b2.md' },
    { text: 'Reply to me in Chinese.', updatedAt: Date.UTC(2026, 11, 21), by: 'Frontend' },
    { text: 'The test shop on this computer runs on port 4100.', updatedAt: Date.UTC(2026, 11, 22) },
]

/** 项目的全部记忆。在浏览器里预览时是假的 */
export async function readMemory(projectId: string): Promise<ProjectMemory> {
    if (window.agentHome) return window.agentHome.readMemory(projectId)
    const sharing = previewProjects.some(({ id, shared }) => id === projectId && shared)
    const items = ['preview-shared', 'preview-own'].includes(projectId) ? PREVIEW_MEMORY : []
    return { items: items.filter(({ shared }) => sharing || !shared), sharing }
}

/** 保存项目的记忆，previous 是改之前的。在浏览器里预览时不真的保存，直接当作成功，只给团队新加的起个文件名 */
export async function saveMemory(projectId: string, items: Memory[], previous: Memory[]): Promise<SaveMemoryResult> {
    return window.agentHome?.saveMemory(projectId, items, previous) ?? { ok: true, items: items.map((item, index) => (item.shared && !item.file ? { ...item, file: `preview-${Date.now()}-${index}.md` } : item)) }
}

/** 撤销 bot 在某个会话里对记忆的一次修改。在浏览器里预览时不真的撤销，直接当作成功 */
export async function undoMemory(projectId: string, sessionId: string, saved: MemorySavedEvent): Promise<UndoMemoryResult> {
    return window.agentHome?.undoMemory(projectId, sessionId, saved) ?? { ok: true }
}

/** 把 bot 在某个会话里存的一条记忆挪到另一边。在浏览器里预览时不真的挪，直接当作成功 */
export async function moveMemory(projectId: string, sessionId: string, saved: MemorySavedEvent): Promise<MoveMemoryResult> {
    const { change } = saved
    return window.agentHome?.moveMemory(projectId, sessionId, saved) ?? { ok: true, change: { ...change, after: change.after && moveAt([change.after], 0)[0] } }
}

/** 某一轮里第 file 个文件具体改了什么。在浏览器里预览时没有会话，用不到 */
export async function diffChange(projectId: string, sessionId: string, changeId: string, file: number): Promise<DiffLine[]> {
    return window.agentHome?.diffChange(projectId, sessionId, changeId, file) ?? []
}

/** 撤销某一轮里一个仓库的改动，redo 是再改回来。在浏览器里预览时没有会话，用不到 */
export async function undoChanges(projectId: string, sessionId: string, changeId: string, redo: boolean): Promise<UndoChangesResult> {
    return window.agentHome?.undoChanges(projectId, sessionId, changeId, redo) ?? { ok: true }
}

/** 下面这组是提交、推送和开 PR。在浏览器里预览时没有会话，用不到，所以没有假的数据 */
function desktop(): AgentHomeApi {
    if (!window.agentHome) throw new Error('The browser preview has no Git repositories')
    return window.agentHome
}

export const readRepository = async (ref: RepositoryRef): Promise<RepositoryState> => desktop().readRepository(ref)
export const findPullRequest = async (ref: RepositoryRef): Promise<PullRequestState> => desktop().findPullRequest(ref)
export const writeCommit = async (ref: RepositoryRef, files: string[]): Promise<WrittenCommit> => desktop().writeCommit(ref, files)
export const commitFiles = async (ref: RepositoryRef, draft: CommitDraft): Promise<CommitResult> => desktop().commitFiles(ref, draft)
export const stopCommit = async (ref: RepositoryRef): Promise<void> => desktop().stopCommit(ref)
export const pushBranch = async (ref: RepositoryRef, branch: string): Promise<PushResult> => desktop().pushBranch(ref, branch)
export const comparePullRequest = async (ref: RepositoryRef, into?: string): Promise<PullRequestBase> => desktop().comparePullRequest(ref, into)
export const writePullRequest = async (ref: RepositoryRef, into: string): Promise<WrittenPullRequest> => desktop().writePullRequest(ref, into)
export const createPullRequest = async (ref: RepositoryRef, draft: PullRequestDraft): Promise<PullRequestResult> => desktop().createPullRequest(ref, draft)
export const openPullRequest = async (ref: RepositoryRef): Promise<void> => desktop().openPullRequest(ref)

/**
 * bot 改了记忆或者文档时调用 listener，正开着的页面靠它重新读。返回取消订阅的函数。
 * 不看是哪个项目的：多读一次没有坏处
 */
export function onBotSaved(type: 'memory_saved' | 'doc_saved', listener: () => void): (() => void) | undefined {
    return window.agentHome?.onSessionEvent(({ event }) => {
        if (event.type === type) listener()
    })
}

/** 在浏览器里预览时，和团队共享的那个项目的文档。别的项目没有 */
const PREVIEW_DOCS: DocInfo[] = [
    { title: 'Coupon rules', updatedAt: Date.UTC(2026, 11, 23), shared: true },
    { title: 'Test shop on this computer', updatedAt: Date.UTC(2026, 11, 22) },
    { title: 'Checkout page design', updatedAt: Date.UTC(2026, 11, 18), shared: true, problem: 'conflict' },
    { title: 'Release checklist', updatedAt: Date.UTC(2026, 11, 9) },
]

/** 项目的全部文档，不含正文。在浏览器里预览时是假的 */
export async function listDocs(projectId: string): Promise<ProjectDocs> {
    if (window.agentHome) return window.agentHome.listDocs(projectId)
    const sharing = previewProjects.some(({ id, shared }) => id === projectId && shared)
    const items = projectId === 'preview-shared' ? PREVIEW_DOCS : []
    return { items: items.filter(({ shared }) => sharing || !shared), sharing }
}

/** 一篇文档的正文。在浏览器里预览时是空的 */
export async function readDoc(projectId: string, doc: DocRef): Promise<string> {
    return window.agentHome?.readDoc(projectId, doc) ?? ''
}

/** 保存一篇文档，previous 是改之前的，新建时没有。在浏览器里预览时不真的保存，直接当作成功 */
export async function saveDoc(projectId: string, doc: Doc, previous?: Doc): Promise<SaveDocResult> {
    return window.agentHome?.saveDoc(projectId, doc, previous) ?? { ok: true, doc: { ...refOf(doc), title: doc.title.trim(), updatedAt: Date.now() } }
}

/** 删除一篇文档。在浏览器里预览时不真的删除，直接当作成功 */
export async function deleteDoc(projectId: string, doc: DocRef): Promise<void> {
    await window.agentHome?.deleteDoc(projectId, doc)
}

/** 把一篇文档挪到另一边。在浏览器里预览时真的在假的列表里挪，这样重新读出来的才对得上 */
export async function moveDoc(projectId: string, doc: DocRef): Promise<SaveDocResult> {
    if (window.agentHome) return window.agentHome.moveDoc(projectId, doc)
    const at = PREVIEW_DOCS.findIndex((item) => isSameDoc(item, doc))
    const moved: DocInfo = { title: doc.title, updatedAt: PREVIEW_DOCS[at]?.updatedAt ?? Date.now(), ...(!doc.shared && { shared: true }) }
    if (at >= 0) PREVIEW_DOCS[at] = moved
    return { ok: true, doc: moved }
}

/** 在浏览器里预览时的历史，每一篇都用它，包括删掉的那一篇 */
const PREVIEW_HISTORY: DocHistory = {
    id: 'preview',
    versions: [
        { number: 2, savedAt: Date.UTC(2026, 11, 11), by: 'user', title: 'Holiday sale plan', lines: { added: 1, removed: 1 }, summary: 'The sale runs until January 2.' },
        { number: 1, savedAt: Date.UTC(2026, 11, 4), by: 'user', title: 'Holiday sale plan', lines: { added: 9, removed: 0 }, summary: 'The sale runs until December 31.' },
    ],
}

/** 一篇文档的历史。在浏览器里预览时是假的 */
export async function readDocHistory(projectId: string, doc: DocRef): Promise<DocHistory> {
    return window.agentHome?.readDocHistory(projectId, doc) ?? PREVIEW_HISTORY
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

/** 项目里能看到的 PR，上次读到的。在浏览器里预览时没有 */
export async function readPullRequests(projectId: string): Promise<ProjectPullRequests> {
    return window.agentHome?.readPullRequests(projectId) ?? { items: [], listed: [], more: [], hidden: [], chats: [], onGithub: false, several: false }
}

/** 向 GitHub 重新读一部分，返回全部。在浏览器里预览时读不到 */
export async function refreshPullRequests(projectId: string, target: PullRequestTarget): Promise<ProjectPullRequests> {
    return window.agentHome?.refreshPullRequests(projectId, target) ?? readPullRequests(projectId)
}

/** 合并一个 PR，见 AgentHomeApi.mergePullRequest。在浏览器里预览时没有 PR，用不到下面三个 */
export const mergePullRequest = async (projectId: string, draft: MergeDraft): Promise<{ result: MergeResult; pulls: ProjectPullRequests }> => desktop().mergePullRequest(projectId, draft)
export const readPullRequestFolder = async (projectId: string, key: string): Promise<PullRequestFolder | null> => desktop().readPullRequestFolder(projectId, key)
export const leavePullRequestBranch = async (projectId: string, key: string, folder: string): Promise<LeaveResult> => desktop().leavePullRequestBranch(projectId, key, folder)

/** 取路径的最后一段作为文件夹名，同时兼容 macOS 的 / 和 Windows 的 \ */
export function folderName(path: string): string {
    return path.split(/[\\/]/).filter((part) => part !== '').at(-1) ?? path
}

/** 把 macOS 用户目录的部分换成 ~，路径短一些，只用来显示。/Users/Shared 是公用的文件夹，不是某个用户的目录，不缩短 */
export function shortPath(path: string): string {
    return window.agentHome?.platform === 'darwin' ? path.replace(/^\/Users\/(?!Shared(?:\/|$))[^/]+/, '~') : path
}
