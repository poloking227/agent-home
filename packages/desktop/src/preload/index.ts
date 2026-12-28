import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AgentHomeApi, SessionEvent } from '@agent-home/core'

/**
 * 网页能用的全部功能：这个对象会出现在网页的 window.agentHome 上。
 * 网页不能直接用 Node 和 Electron，需要做的事都经过这里交给主进程。
 * 每加一个方法，主进程里要用 ipcMain.handle 登记同名频道。
 */
const api: AgentHomeApi = {
    /** 当前系统：'darwin' 是 macOS，'win32' 是 Windows */
    platform: process.platform,
    /** 测试用，返回主进程回复的 'pong'。invoke 返回的是 Promise，网页里要 await */
    ping: () => ipcRenderer.invoke('agent-home:ping'),

    /** 弹出选择文件夹面板，返回路径，取消时返回 null */
    pickFolder: () => ipcRenderer.invoke('agent-home:pick-folder'),

    /** 项目相关的方法，主进程那边在 main/projects.ts 里登记 */
    listProjects: () => ipcRenderer.invoke('agent-home:list-projects'),
    checkFolders: (folders) => ipcRenderer.invoke('agent-home:check-folders', folders),
    hasSharedContent: (folder) => ipcRenderer.invoke('agent-home:has-shared-content', folder),
    saveProject: (draft) => ipcRenderer.invoke('agent-home:save-project', draft),
    deleteProject: (projectId) => ipcRenderer.invoke('agent-home:delete-project', projectId),

    /** 本机的 agent，主进程那边在 main/agents.ts 里登记 */
    listAgents: () => ipcRenderer.invoke('agent-home:list-agents'),
    listModels: (agentId) => ipcRenderer.invoke('agent-home:list-models', agentId),

    /** bot 相关的方法，主进程那边在 main/bots.ts 里登记 */
    listBots: (projectId) => ipcRenderer.invoke('agent-home:list-bots', projectId),
    saveBot: (projectId, draft) => ipcRenderer.invoke('agent-home:save-bot', projectId, draft),
    deleteBot: (projectId, botId) => ipcRenderer.invoke('agent-home:delete-bot', projectId, botId),

    /** 项目的记忆，主进程那边在 main/memory.ts 里登记 */
    readMemory: (projectId) => ipcRenderer.invoke('agent-home:read-memory', projectId),
    saveMemory: (projectId, items, previous) => ipcRenderer.invoke('agent-home:save-memory', projectId, items, previous),
    undoMemory: (projectId, sessionId, saved) => ipcRenderer.invoke('agent-home:undo-memory', projectId, sessionId, saved),
    moveMemory: (projectId, sessionId, saved) => ipcRenderer.invoke('agent-home:move-memory', projectId, sessionId, saved),

    /** 项目的文档，主进程那边在 main/docs.ts 里登记 */
    listDocs: (projectId) => ipcRenderer.invoke('agent-home:list-docs', projectId),
    readDoc: (projectId, doc) => ipcRenderer.invoke('agent-home:read-doc', projectId, doc),
    saveDoc: (projectId, doc, previous) => ipcRenderer.invoke('agent-home:save-doc', projectId, doc, previous),
    deleteDoc: (projectId, doc) => ipcRenderer.invoke('agent-home:delete-doc', projectId, doc),
    moveDoc: (projectId, doc) => ipcRenderer.invoke('agent-home:move-doc', projectId, doc),
    readDocHistory: (projectId, doc) => ipcRenderer.invoke('agent-home:read-doc-history', projectId, doc),
    diffDoc: (projectId, historyId, from, to) => ipcRenderer.invoke('agent-home:diff-doc', projectId, historyId, from, to),
    restoreDoc: (projectId, historyId, number) => ipcRenderer.invoke('agent-home:restore-doc', projectId, historyId, number),
    findDoc: (projectId, historyId) => ipcRenderer.invoke('agent-home:find-doc', projectId, historyId),
    listDeletedDocs: (projectId) => ipcRenderer.invoke('agent-home:list-deleted-docs', projectId),
    deleteDocForever: (projectId, historyId) => ipcRenderer.invoke('agent-home:delete-doc-forever', projectId, historyId),

    /** 项目的 skill，主进程那边在 main/skills.ts 里登记 */
    listSkills: (projectId) => ipcRenderer.invoke('agent-home:list-skills', projectId),
    saveSkills: (projectId, names) => ipcRenderer.invoke('agent-home:save-skills', projectId, names),

    /** 下面这组是会话相关的方法，主进程那边在 main/sessions.ts 里登记，参数原样转过去 */
    createSession: (projectId, botId) => ipcRenderer.invoke('agent-home:create-session', projectId, botId),
    listSessions: (projectId) => ipcRenderer.invoke('agent-home:list-sessions', projectId),
    readSession: (projectId, sessionId) => ipcRenderer.invoke('agent-home:read-session', projectId, sessionId),
    resumeSession: (projectId, sessionId, choice) => ipcRenderer.invoke('agent-home:resume-session', projectId, sessionId, choice),
    deleteSession: (projectId, sessionId) => ipcRenderer.invoke('agent-home:delete-session', projectId, sessionId),
    sendPrompt: (sessionId, text, fix) => ipcRenderer.invoke('agent-home:send-prompt', sessionId, text, fix),
    diffChange: (projectId, sessionId, changeId, file) => ipcRenderer.invoke('agent-home:diff-change', projectId, sessionId, changeId, file),
    undoChanges: (projectId, sessionId, changeId, redo) => ipcRenderer.invoke('agent-home:undo-changes', projectId, sessionId, changeId, redo),

    /** 提交、推送和开 PR，主进程那边在 main/repositories.ts 里登记 */
    readRepository: (ref) => ipcRenderer.invoke('agent-home:read-repository', ref),
    findPullRequest: (ref) => ipcRenderer.invoke('agent-home:find-pull-request', ref),
    writeCommit: (ref, files) => ipcRenderer.invoke('agent-home:write-commit', ref, files),
    commitFiles: (ref, draft) => ipcRenderer.invoke('agent-home:commit-files', ref, draft),
    stopCommit: (ref) => ipcRenderer.invoke('agent-home:stop-commit', ref),
    pushBranch: (ref, branch) => ipcRenderer.invoke('agent-home:push-branch', ref, branch),
    comparePullRequest: (ref, into) => ipcRenderer.invoke('agent-home:compare-pull-request', ref, into),
    writePullRequest: (ref, into) => ipcRenderer.invoke('agent-home:write-pull-request', ref, into),
    createPullRequest: (ref, draft) => ipcRenderer.invoke('agent-home:create-pull-request', ref, draft),
    openPullRequest: (ref) => ipcRenderer.invoke('agent-home:open-pull-request', ref),

    /** 看 PR 的检查和审查，主进程那边在 main/pullRequests.ts 里登记 */
    readPullRequests: (projectId) => ipcRenderer.invoke('agent-home:read-pull-requests', projectId),
    refreshPullRequests: (projectId, target) => ipcRenderer.invoke('agent-home:refresh-pull-requests', projectId, target),

    /** 合并 PR 和合并以后整理，主进程那边在 main/merging.ts 里登记 */
    mergePullRequest: (projectId, draft) => ipcRenderer.invoke('agent-home:merge-pull-request', projectId, draft),
    readPullRequestFolder: (projectId, key) => ipcRenderer.invoke('agent-home:read-pull-request-folder', projectId, key),
    leavePullRequestBranch: (projectId, key, folder) => ipcRenderer.invoke('agent-home:leave-pull-request-branch', projectId, key, folder),

    respondPermission: (sessionId, requestId, optionId) => ipcRenderer.invoke('agent-home:respond-permission', sessionId, requestId, optionId),
    setPermissionMode: (sessionId, mode) => ipcRenderer.invoke('agent-home:set-permission-mode', sessionId, mode),
    setModel: (sessionId, modelId) => ipcRenderer.invoke('agent-home:set-model', sessionId, modelId),
    setEffort: (sessionId, effortId) => ipcRenderer.invoke('agent-home:set-effort', sessionId, effortId),
    cancelTurn: (sessionId) => ipcRenderer.invoke('agent-home:cancel-turn', sessionId),
    closeSession: (sessionId) => ipcRenderer.invoke('agent-home:close-session', sessionId),

    /**
     * 订阅主进程推来的会话事件，返回取消订阅的函数。
     * 只把数据（message）交给网页，不交出 Electron 的 event 参数：
     * 它带着 ipcRenderer 本身，网页拿到就能绕过这座桥随意发 IPC 消息。
     */
    onSessionEvent: (listener) => {
        const handler = (_event: IpcRendererEvent, message: SessionEvent) => listener(message)
        ipcRenderer.on('agent-home:session-event', handler)
        return () => {
            ipcRenderer.removeListener('agent-home:session-event', handler)
        }
    },
}

contextBridge.exposeInMainWorld('agentHome', api)
