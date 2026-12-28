import type {
    AgentEvent,
    AgentId,
    Bot,
    ChangesUndoneEvent,
    CreateSessionResult,
    DocSavedEvent,
    FilesChangedEvent,
    FixSentEvent,
    HistoryEntry,
    MemoryChange,
    MemoryMovedEvent,
    MemoryUndoneEvent,
    ModelSettings,
    MoveMemoryResult,
    PermissionMode,
    PermissionOption,
    Project,
    PullRequestFix,
    SavedSession,
    SessionEvent,
    ToolCallKind,
    UndoChangesResult,
    UndoMemoryResult,
} from '@agent-home/core'
import { AGENTS } from '../agents.ts'

/**
 * 聊天记录里的一项，界面按 kind 决定怎么画。
 * 它是界面自己的数据结构：core 发来的是一连串零碎事件，界面把它们整理成这个列表再显示。
 */
export type ChatItem =
    /** 用户发出的消息。fix 是点了按钮让 bot 去修一个 PR 时发的，交给主进程时要带上；以前的聊天记录里没有 */
    | { kind: 'user'; id: string; text: string; fix?: PullRequestFix }
    /**
     * agent 的一条回复，text 是到目前为止拼起来的全部片段。
     * id 由界面生成，用作 React 的 key；messageId 是 agent 给的，可能没有，只用来判断片段该接到哪条回复上。
     */
    | { kind: 'agent'; id: string; messageId?: string; text: string }
    /** agent 的一段思考过程，字段含义和 agent 相同，界面显示成可折叠的灰色文字 */
    | { kind: 'thought'; id: string; messageId?: string; text: string }
    /** 一次工具调用，id 就是 toolCallId；action 是操作类型，含义见 AgentEvent 里 tool_call 的 kind */
    | { kind: 'tool'; id: string; action?: ToolCallKind; title: string; status: Extract<AgentEvent, { type: 'tool_call' }>['status'] }
    /**
     * 权限请求卡片，id 就是 requestId；chosenOptionId 在用户点了按钮之后才有值。
     * expired 为 true 表示那一轮结束时用户还没选，请求已经作废，卡片永远不能再点。
     */
    | { kind: 'permission'; id: string; title: string; options: PermissionOption[]; chosenOptionId?: string; expired?: true }
    /** 一轮对话没有正常结束时的提示，reason 是 turn_end 里除 'end_turn' 以外的原因；interrupted 表示上次没跑完 App 就关了 */
    | { kind: 'notice'; id: string; reason: Exclude<Extract<AgentEvent, { type: 'turn_end' }>['reason'], 'end_turn'> | 'interrupted' }
    /** 上面那条用户消息带上了新的记忆 */
    | { kind: 'memory'; id: string }
    /** 上面那条用户消息带上了新的文档列表 */
    | { kind: 'docs'; id: string }
    /** 上面那条用户消息带上了新的 skill 列表 */
    | { kind: 'skills'; id: string }
    /** 上面那条用户消息带上了没过的检查的输出，或者 PR 的评论，含义见 FixSentEvent */
    | { kind: 'fix-sent'; id: string; what: FixSentEvent['what']; count: number }
    /**
     * bot 改了一条记忆，id 就是 changeId。undone 表示用户已经撤销了；sharing 的含义见 MemorySavedEvent，挪过的话 change 是挪过以后的。
     * problem 是刚才没做成的原因。没撤销成：changed 是它后来又变过，failed 是写不进去；
     * 没挪成：moveChanged、moveFailed 和上面两个一样，notSharing 是项目已经不和团队共享了
     */
    | { kind: 'saved-memory'; id: string; change: MemoryChange; sharing?: true; undone?: true; problem?: 'changed' | 'failed' | 'moveChanged' | 'moveFailed' | 'notSharing' }
    /** bot 新建或修改了一篇文档，一轮里同一篇只有一项 */
    | { kind: 'saved-doc'; id: string; doc: Omit<DocSavedEvent, 'type'> }
    /**
     * 一轮里一个仓库改了的文件，id 就是 changeId。undone 表示用户已经撤销了；
     * problem 是刚才没撤销成的原因，已经撤销了的话是没改回来的原因
     */
    | { kind: 'changes'; id: string; change: Omit<FilesChangedEvent, 'type' | 'changeId'>; undone?: true; problem?: Extract<UndoChangesResult, { ok: false }> }
    /** 上面这一轮改了哪些文件没有记下来。repo 的含义见 FilesChangedEvent */
    | { kind: 'not-recorded'; id: string; repo?: string }

/** 和某个 bot 的一次会话，以及它的全部聊天记录 */
export type SessionView = {
    /** 界面自己生成的 id，从头到尾不变，用作 React 的 key 和"当前选中哪个会话" */
    id: string
    /**
     * 主进程给的会话 id，第一次启动成功以后才有，保存和恢复都用它，不会变。发消息、收事件也用它，不要和上面的 id 混用。
     * 有它不代表 agent 正在运行，要看 status。
     */
    sessionId?: string
    /**
     * 背后的 agent 进程的情况。启动要几秒，变成 ready 才能把消息交给它；
     * idle 表示没有启动：以前的会话打开时是这样，聊完离开后也会关掉，发消息时再启动
     */
    status: 'idle' | 'starting' | 'ready' | 'failed'
    /** 启动失败的原因，可以直接显示给用户；只在 status 为 failed 时有值 */
    error?: string
    /** 启动失败，而且 agent 那边的记录已经没有了，重试也没用，只能看 */
    gone?: true
    /** 是不是草稿：还没发过消息，不出现在侧栏里，也不保存 */
    draft: boolean
    /**
     * 是否有消息真的交给过 agent。没有的话，主进程没有保存它，agent 那边也没有内容，关掉以后要新建，不能恢复。
     * 和 draft 不一样：启动时就点了停止的，消息没有交出去，但会话已经不是草稿了
     */
    sent: boolean
    /**
     * 还没交给 agent 的那条用户消息的 id，等 agent 启动好以后补发。交出去、点了停止或者拿到新会话里发以后就没有了。
     * 不能靠"最后一项是用户消息"来判断：恢复会话期间 agent 也会发来内容，比如警告，会排在那条消息后面
     */
    unsentId?: string
    /** 保存过的会话，聊天记录要打开时才读。读完以后没有这一项，这之前 items 是空的 */
    history?: 'unloaded' | 'loading' | 'failed'
    /** 最近一次发消息的时间，毫秒。侧栏按它排序，新的在前 */
    updatedAt: number
    /** 当前的权限模式，启动成功以后才有。只在主进程确认切换成功后才更新，保证显示的就是实际的 */
    permissionMode?: PermissionMode
    /** 当前的模型设置，启动成功以后才有；agent 不支持选模型时一直没有。同样只在确认切换成功后更新 */
    modelSettings?: ModelSettings
    /** 最近一次切换失败的是哪一项，它的值仍是原来的；同一项下次切换成功后清除 */
    switchFailed?: 'permissionMode' | 'model'
    /** 显示在列表和顶栏里的名字：发第一条消息之前是 NEW_SESSION_TITLE，之后是那条消息的第一行 */
    title: string
    /** 启动时有什么没能照 bot 的设定来，可以直接显示。用户换了模型或者发了消息，就算看到了，清除；只换推理强度时保留 */
    notice?: string
    /** 背后干活的 agent，启动成功以后不变，就算 bot 换了别的。平时界面上显示 bot 的名字，只有启动和启动失败时才提到它 */
    agentId: AgentId
    /** 属于哪个项目、和哪个 bot 聊，新建后不变 */
    projectId: string
    botId: string
    /** 启动时项目的文件夹。之后修改项目不影响已经启动的会话，所以要自己记一份，不能用项目现在的 */
    folders: string[]
    /** 这一轮对话是否还没结束；为 true 时输入框不能发送，显示停止按钮 */
    running: boolean
    items: ChatItem[]
}

/** 还没发过消息的会话显示的名字 */
const NEW_SESSION_TITLE = 'New chat'

let idCounter = 0
/** 生成界面内部用的 id（用户消息、提示等没有 agent 给的 id） */
export function makeId(prefix: string): string {
    idCounter += 1
    return `${prefix}-${idCounter}`
}

/**
 * 把一个事件合并进会话列表，返回新的会话列表。
 * 不修改传入的数组和对象，而是创建新的：React 靠"是不是新对象"来判断要不要重新渲染。
 * 事件里的 sessionId 是主进程给的那个，所以要和 session.sessionId 比，不是 session.id。
 */
export function applyEvent(sessions: SessionView[], { sessionId, event }: SessionEvent): SessionView[] {
    return sessions.map((session) => (session.sessionId === sessionId ? applyToSession(session, event) : session))
}

function applyToSession(session: SessionView, event: SessionEvent['event'] | MemoryUndoneEvent | MemoryMovedEvent | ChangesUndoneEvent): SessionView {
    switch (event.type) {
        case 'message_delta':
            return appendText(session, 'agent', event.messageId, event.text)
        case 'thought_delta':
            return appendText(session, 'thought', event.messageId, event.text)
        case 'tool_call': {
            const exists = session.items.some((item) => item.kind === 'tool' && item.id === event.toolCallId)
            if (!exists) {
                return { ...session, items: [...session.items, { kind: 'tool', id: event.toolCallId, action: event.kind, title: event.title, status: event.status }] }
            }
            // 按约定同一个 toolCallId 只会发一次 tool_call；万一重复了，原地覆盖，不新增一行
            return {
                ...session,
                items: session.items.map((item) => (item.kind === 'tool' && item.id === event.toolCallId ? { ...item, action: event.kind, title: event.title, status: event.status } : item)),
            }
        }
        case 'tool_call_update':
            // 找不到对应的那一行时 map 不会改动任何一项，相当于忽略这条更新
            return {
                ...session,
                items: session.items.map((item) =>
                    item.kind === 'tool' && item.id === event.toolCallId
                        ? // 只覆盖给了的字段：直接展开 event 的话，值为 undefined 的字段会把旧值冲掉
                          { ...item, ...(event.title === undefined ? {} : { action: event.kind, title: event.title }), status: event.status ?? item.status }
                        : item,
                ),
            }
        case 'permission_request':
            return {
                ...session,
                items: [...session.items, { kind: 'permission', id: event.requestId, title: event.title, options: event.options }],
            }
        case 'turn_end': {
            const items = settleItems(session.items, event.reason === 'end_turn')
            if (event.reason !== 'end_turn') items.push({ kind: 'notice', id: makeId('notice'), reason: event.reason })
            return { ...session, running: false, unsentId: undefined, items }
        }
        case 'memory_updated':
            return { ...session, items: [...session.items, { kind: 'memory', id: makeId('memory') }] }
        case 'docs_updated':
            return { ...session, items: [...session.items, { kind: 'docs', id: makeId('docs') }] }
        case 'skills_updated':
            return { ...session, items: [...session.items, { kind: 'skills', id: makeId('skills') }] }
        case 'fix_sent':
            return { ...session, items: [...session.items, { kind: 'fix-sent', id: makeId('fix'), what: event.what, count: event.count }] }
        case 'memory_saved':
            return { ...session, items: [...session.items, { kind: 'saved-memory', id: event.changeId, change: event.change, ...(event.sharing && { sharing: true }) }] }
        case 'memory_undone':
            return changeSavedMemory(session, event.changeId, { undone: true, problem: undefined })
        case 'memory_moved':
            return changeSavedMemory(session, event.changeId, { change: event.change, problem: undefined })
        case 'doc_saved':
            return saveDocItem(session, event)
        case 'files_changed': {
            const { type: _, changeId, ...change } = event
            return { ...session, items: [...session.items, { kind: 'changes', id: changeId, change }] }
        }
        case 'changes_not_recorded':
            return { ...session, items: [...session.items, { kind: 'not-recorded', id: makeId('not-recorded'), ...(event.repo !== undefined && { repo: event.repo }) }] }
        case 'changes_undone':
        case 'changes_redone':
            return changeFiles(session, event.changeId, { undone: event.type === 'changes_undone' ? true : undefined, problem: undefined })
        default: {
            const unreachable: never = event
            return unreachable
        }
    }
}

function changeSavedMemory(session: SessionView, changeId: string, change: Partial<Pick<Extract<ChatItem, { kind: 'saved-memory' }>, 'change' | 'undone' | 'problem'>>): SessionView {
    return { ...session, items: session.items.map((item) => (item.kind === 'saved-memory' && item.id === changeId ? { ...item, ...change } : item)) }
}

function changeFiles(session: SessionView, changeId: string, change: Partial<Pick<Extract<ChatItem, { kind: 'changes' }>, 'undone' | 'problem'>>): SessionView {
    return { ...session, items: session.items.map((item) => (item.kind === 'changes' && item.id === changeId ? { ...item, ...change } : item)) }
}

/** 一轮里对同一篇改几次，历史里是同一版，所以换掉前面那一项，不多加一行 */
function saveDocItem(session: SessionView, { type: _, ...doc }: DocSavedEvent): SessionView {
    const turnStart = session.items.map((item) => item.kind).lastIndexOf('user')
    const at = session.items.findIndex((item, index) => index > turnStart && item.kind === 'saved-doc' && doc.historyId !== undefined && item.doc.historyId === doc.historyId && item.doc.version === doc.version)
    if (at < 0) return { ...session, items: [...session.items, { kind: 'saved-doc', id: makeId('doc'), doc }] }
    return { ...session, items: session.items.map((item, index) => (index === at ? { ...item, doc } : item)) }
}

/**
 * 一轮结束时，处理这一轮里还没有结果的项，返回新的数组。以前几轮的不动，它们早就结束了：
 * - 没回答的权限卡片：标记为作废。不标记的话，下一轮开始后它又会变成可以点的样子
 * - 没完成的工具调用：这一轮没有正常结束时，不会再有它的消息了，标记为失败，否则会一直转圈
 */
function settleItems(items: ChatItem[], endedNormally: boolean): ChatItem[] {
    const turnStart = items.map((item) => item.kind).lastIndexOf('user')
    return items.map((item, index) => {
        if (index < turnStart) return item
        if (item.kind === 'permission' && item.chosenOptionId === undefined) return { ...item, expired: true }
        if (item.kind === 'tool' && !endedNormally && (item.status === 'pending' || item.status === 'in_progress')) return { ...item, status: 'failed' }
        return item
    })
}

/**
 * 把一段文字片段（回复或思考）接到聊天记录上。
 * 只看最后一项：它和片段是同一种（kind 相同），并且两边的 messageId 不冲突，就接在它后面；否则新开一项。
 * "不冲突"指两边相同，或至少一边没有 messageId（codex-acp 有时不给）。
 * 所以回复被工具调用、思考等隔开后，后面的片段会成为新的一项，显示成新的一段。
 */
function appendText(session: SessionView, kind: 'agent' | 'thought', messageId: string | undefined, text: string): SessionView {
    const last = session.items.at(-1)
    const sameMessage = last !== undefined && last.kind === kind && (messageId === undefined || last.messageId === undefined || last.messageId === messageId)
    if (sameMessage) {
        return { ...session, items: [...session.items.slice(0, -1), { ...last, text: last.text + text }] }
    }
    return { ...session, items: [...session.items, { kind, id: makeId(kind), messageId, text }] }
}

/**
 * 新建一个草稿。status 是 starting 的要马上启动，等主进程返回结果后再用 finishStarting 更新；
 * 是 idle 的等有了第一条消息再启动，见 AGENTS 的 startsEarly
 */
export function draftSession(project: Project, { id: botId, agentId }: Pick<Bot, 'id' | 'agentId'>): SessionView {
    return { id: makeId('session'), status: AGENTS[agentId].startsEarly ? 'starting' : 'idle', draft: true, sent: false, updatedAt: Date.now(), title: NEW_SESSION_TITLE, agentId, projectId: project.id, botId, folders: project.folders, running: false, items: [] }
}

/** 把保存过的会话变成界面用的格式。聊天记录还没读，agent 也没有启动 */
export function savedSessionView(projectId: string, saved: SavedSession): SessionView {
    const { id, botId, agentId, title, folders, permissionMode, modelSettings, updatedAt } = saved
    return { id, sessionId: id, status: 'idle', draft: false, sent: true, history: 'unloaded', updatedAt, title, agentId, projectId, botId, folders, permissionMode, modelSettings, running: false, items: [] }
}

/** 读聊天记录的进展。id 是界面自己的 id */
export function setHistoryState(sessions: SessionView[], id: string, history: SessionView['history']): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, history } : session))
}

/** 聊天记录读好了：把当时发生的事按顺序重放一遍，得到和当时一样的 items */
export function restoreHistory(sessions: SessionView[], id: string, entries: HistoryEntry[]): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...entries.reduce(replay, session), history: undefined, running: false } : session))
}

function replay(session: SessionView, entry: HistoryEntry): SessionView {
    switch (entry.type) {
        case 'user':
            return { ...session, items: [...session.items, { kind: 'user', id: makeId('user'), text: entry.text }] }
        case 'permission_answer':
            return answerItem(session, entry.requestId, entry.optionId)
        case 'undo_told':
        case 'git_done':
        case 'git_told':
        case 'branches_worked':
            return session
        case 'interrupted':
            return { ...session, items: [...settleItems(session.items, false), { kind: 'notice', id: makeId('notice'), reason: 'interrupted' }] }
        default:
            return applyToSession(session, entry)
    }
}

/** agent 启动或关闭了，只改 status。id 是界面自己的 id */
export function setStatus(sessions: SessionView[], id: string, status: 'idle' | 'starting'): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, status, error: undefined, gone: undefined } : session))
}

/** 消息已经交给 agent，以后可以恢复。id 是界面自己的 id */
export function markSent(sessions: SessionView[], id: string): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, sent: true, unsentId: undefined } : session))
}

/** 去掉那条没交给 agent 的消息：接不上的会话要改到新会话里发时用 */
export function dropUnsentMessage(sessions: SessionView[], id: string): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, unsentId: undefined, items: session.items.filter((item) => item !== unsentMessage(session)) } : session))
}

/** 还没交给 agent 的那条用户消息，没有就是 undefined。见 SessionView.unsentId */
export function unsentMessage(session: SessionView): Extract<ChatItem, { kind: 'user' }> | undefined {
    return session.items.find((item): item is Extract<ChatItem, { kind: 'user' }> => item.kind === 'user' && item.id === session.unsentId)
}

/** 启动失败的会话再试一次：回到"启动中"，之后同样用 finishStarting 更新。有消息等着发的，这一轮重新开始。folders 是换成项目现在的文件夹，保存过的会话不换，不给 */
export function retryStarting(sessions: SessionView[], id: string, folders: string[] | undefined): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, status: 'starting', error: undefined, folders: folders ?? session.folders, running: session.unsentId !== undefined } : session))
}

/** 会话是否在等用户批准。只要还有没回答的请求就算，不能只看最后一项：请求之后可能又来了别的消息，或者同时有两个请求 */
export function isWaitingForUser(session: SessionView): boolean {
    return session.running && session.items.some((item) => item.kind === 'permission' && !item.expired && item.chosenOptionId === undefined)
}

/** 会话启动有结果了：成功就记下主进程给的 sessionId、实际启动的 agent、权限模式和模型设置，失败就记下原因 */
export function finishStarting(sessions: SessionView[], id: string, result: CreateSessionResult): SessionView[] {
    return sessions.map((session) => {
        if (session.id !== id) return session
        return result.ok
            ? { ...session, status: 'ready', sessionId: result.sessionId, agentId: result.agentId, permissionMode: result.permissionMode, modelSettings: result.modelSettings, notice: result.notice }
            : { ...session, status: 'failed', error: result.error, gone: result.gone, running: false }
    })
}

/** 界面自己结束这一轮：消息没有交给 agent 的时候，不会有 turn_end 事件。id 是界面自己的 id */
export function endTurnLocally(sessions: SessionView[], id: string, reason: 'cancelled' | 'error'): SessionView[] {
    return sessions.map((session) => (session.id === id ? applyToSession(session, { type: 'turn_end', reason }) : session))
}

/** 权限模式已经切换成功，更新显示。id 是界面自己的 id */
export function changePermissionMode(sessions: SessionView[], id: string, mode: PermissionMode): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, permissionMode: mode, switchFailed: clearFailed(session, 'permissionMode') } : session))
}

/** 模型或推理强度已经切换成功，换成 agent 返回的整份设置。id 是界面自己的 id */
export function changeModelSettings(sessions: SessionView[], id: string, settings: ModelSettings): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, modelSettings: settings, notice: settings.modelId === session.modelSettings?.modelId ? session.notice : undefined, switchFailed: clearFailed(session, 'model') } : session))
}

/** what 切换成功后，只清掉它自己的失败提示；另一项的失败用户可能还没看到，要留着 */
function clearFailed(session: SessionView, what: 'permissionMode' | 'model'): SessionView['switchFailed'] {
    return session.switchFailed === what ? undefined : session.switchFailed
}

/** 切换失败，原来的值保持不变，只记下是哪一项失败，界面据此提示。id 是界面自己的 id */
export function failSwitch(sessions: SessionView[], id: string, what: 'permissionMode' | 'model'): SessionView[] {
    return sessions.map((session) => (session.id === id ? { ...session, switchFailed: what } : session))
}

/** 用户发出一条消息：加进聊天记录，并标记这一轮开始，消息在 markSent 之前都算没交出去；第一条消息同时成为会话的标题。id 是界面自己的 id */
export function addUserMessage(sessions: SessionView[], id: string, text: string, fix?: PullRequestFix): SessionView[] {
    return sessions.map((session) => {
        if (session.id !== id) return session
        const isFirst = !session.items.some((item) => item.kind === 'user')
        const title = isFirst ? (text.trim().split('\n')[0] ?? session.title) : session.title
        const messageId = makeId('user')
        return { ...session, title, draft: false, updatedAt: Date.now(), notice: undefined, running: true, unsentId: messageId, items: [...session.items, { kind: 'user', id: messageId, text, ...(fix && { fix }) }] }
    })
}

/** 撤销一条记忆有结果了。id 是界面自己的 id */
export function finishUndo(sessions: SessionView[], id: string, changeId: string, result: UndoMemoryResult): SessionView[] {
    const change = result.ok ? { undone: true as const, problem: undefined } : { problem: result.changed ? ('changed' as const) : ('failed' as const) }
    return sessions.map((session) => (session.id === id ? changeSavedMemory(session, changeId, change) : session))
}

/** 撤销一轮的改动，或者再改回来（redo）有结果了。id 是界面自己的 id */
export function finishUndoChanges(sessions: SessionView[], id: string, changeId: string, redo: boolean, result: UndoChangesResult): SessionView[] {
    return sessions.map((session) => {
        if (session.id !== id) return session
        return result.ok ? applyToSession(session, { type: redo ? 'changes_redone' : 'changes_undone', changeId }) : changeFiles(session, changeId, { problem: result })
    })
}

/** 把一条记忆挪到另一边有结果了。挪成了就换成挪过以后的 change，之后撤销和再挪都用它。id 是界面自己的 id */
export function finishMove(sessions: SessionView[], id: string, changeId: string, result: MoveMemoryResult): SessionView[] {
    const change = result.ok ? { change: result.change, problem: undefined } : { problem: result.notSharing ? ('notSharing' as const) : result.changed ? ('moveChanged' as const) : ('moveFailed' as const) }
    return sessions.map((session) => (session.id === id ? changeSavedMemory(session, changeId, change) : session))
}

/** 记下用户在某张权限卡片上选了哪个选项，卡片据此显示结果、不再可点。id 是界面自己的 id */
export function choosePermission(sessions: SessionView[], id: string, requestId: string, optionId: string): SessionView[] {
    return sessions.map((session) => (session.id === id ? answerItem(session, requestId, optionId) : session))
}

function answerItem(session: SessionView, requestId: string, optionId: string): SessionView {
    return { ...session, items: session.items.map((item) => (item.kind === 'permission' && item.id === requestId ? { ...item, chosenOptionId: optionId } : item)) }
}
