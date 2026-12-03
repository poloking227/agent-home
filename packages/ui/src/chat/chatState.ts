import type { AgentEvent, PermissionOption, SessionEvent } from '@agent-home/core'

/**
 * 聊天记录里的一项，界面按 kind 决定怎么画。
 * 它是界面自己的数据结构：core 发来的是一连串零碎事件，界面把它们整理成这个列表再显示。
 */
export type ChatItem =
    /** 用户发出的消息 */
    | { kind: 'user'; id: string; text: string }
    /** agent 的一条回复，id 就是 messageId，text 是到目前为止拼起来的全部片段 */
    | { kind: 'agent'; id: string; text: string }
    /** 一次工具调用，id 就是 toolCallId */
    | { kind: 'tool'; id: string; title: string; status: Extract<AgentEvent, { type: 'tool_call' }>['status'] }
    /** 权限请求卡片，id 就是 requestId；chosenOptionId 在用户点了按钮之后才有值 */
    | { kind: 'permission'; id: string; title: string; options: PermissionOption[]; chosenOptionId?: string }
    /** 一轮对话没有正常结束时的提示 */
    | { kind: 'notice'; id: string; reason: 'cancelled' | 'error' }

/** 左侧列表里的一个会话，以及它的全部聊天记录 */
export type SessionView = {
    id: string
    /** 显示在列表和顶栏里的名字，目前用项目文件夹名 */
    title: string
    agentName: string
    /** agent 的工作目录 */
    cwd: string
    /** 这一轮对话是否还没结束；为 true 时输入框不能发送，显示停止按钮 */
    running: boolean
    items: ChatItem[]
}

let idCounter = 0
/** 生成界面内部用的 id（用户消息、提示等没有 agent 给的 id） */
export function makeId(prefix: string): string {
    idCounter += 1
    return `${prefix}-${idCounter}`
}

/**
 * 把一个事件合并进会话列表，返回新的会话列表。
 * 不修改传入的数组和对象，而是创建新的：React 靠"是不是新对象"来判断要不要重新渲染。
 */
export function applyEvent(sessions: SessionView[], { sessionId, event }: SessionEvent): SessionView[] {
    return sessions.map((session) => (session.id === sessionId ? applyToSession(session, event) : session))
}

function applyToSession(session: SessionView, event: AgentEvent): SessionView {
    switch (event.type) {
        case 'message_delta': {
            const exists = session.items.some((item) => item.kind === 'agent' && item.id === event.messageId)
            if (!exists) {
                return { ...session, items: [...session.items, { kind: 'agent', id: event.messageId, text: event.text }] }
            }
            // 已有这条回复：把新片段接在末尾
            return {
                ...session,
                items: session.items.map((item) => (item.kind === 'agent' && item.id === event.messageId ? { ...item, text: item.text + event.text } : item)),
            }
        }
        case 'tool_call': {
            const exists = session.items.some((item) => item.kind === 'tool' && item.id === event.toolCallId)
            if (!exists) {
                return { ...session, items: [...session.items, { kind: 'tool', id: event.toolCallId, title: event.title, status: event.status }] }
            }
            // 已有这次调用：原地更新标题和状态，不新增一行
            return {
                ...session,
                items: session.items.map((item) => (item.kind === 'tool' && item.id === event.toolCallId ? { ...item, title: event.title, status: event.status } : item)),
            }
        }
        case 'permission_request':
            return {
                ...session,
                items: [...session.items, { kind: 'permission', id: event.requestId, title: event.title, options: event.options }],
            }
        case 'turn_end': {
            const items: ChatItem[] = event.reason === 'end_turn' ? session.items : [...session.items, { kind: 'notice', id: makeId('notice'), reason: event.reason }]
            return { ...session, running: false, items }
        }
        default: {
            const unreachable: never = event
            return unreachable
        }
    }
}

/** 用户发出一条消息：加进聊天记录，并标记这一轮开始 */
export function addUserMessage(sessions: SessionView[], sessionId: string, text: string): SessionView[] {
    return sessions.map((session) =>
        session.id === sessionId ? { ...session, running: true, items: [...session.items, { kind: 'user', id: makeId('user'), text }] } : session,
    )
}

/** 记下用户在某张权限卡片上选了哪个选项，卡片据此显示结果、不再可点 */
export function choosePermission(sessions: SessionView[], sessionId: string, requestId: string, optionId: string): SessionView[] {
    return sessions.map((session) =>
        session.id === sessionId
            ? {
                  ...session,
                  items: session.items.map((item) => (item.kind === 'permission' && item.id === requestId ? { ...item, chosenOptionId: optionId } : item)),
              }
            : session,
    )
}
