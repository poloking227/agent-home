import type { AgentEvent, PermissionOption, SessionEvent } from '@agent-home/core'
import { makeId, type SessionView } from './chatState'

/**
 * 假的 agent，用来在没接 core 之前调界面。
 * 它按 M0 里观察到的真实顺序，用定时器一条条发出 SessionEvent：
 * 思考 → 文字片段 → 工具调用 → 权限请求 → 等用户选择 → 继续或取消。
 * 接上 core 以后整个文件删掉，换成从 window.agentHome 收事件。
 */

/** 正在进行的一轮假对话，界面通过它把用户的操作"告诉" agent */
export type FakeTurn = {
    /** 用户在权限卡片上选了一个选项 */
    respond: (option: PermissionOption) => void
    /** 用户点了停止 */
    stop: () => void
}

const PERMISSION_OPTIONS: PermissionOption[] = [
    { id: 'approved', label: 'Yes, proceed', kind: 'allow_once' },
    { id: 'approved-always', label: 'Always allow', kind: 'allow_always' },
    { id: 'abort', label: 'No', kind: 'reject_once' },
]

/** 把一段文字切成几个字一段，模拟流式到达的 message_delta（回复）或 thought_delta（思考） */
function textDeltas(type: 'message_delta' | 'thought_delta', messageId: string, text: string): AgentEvent[] {
    const chunks: AgentEvent[] = []
    for (let i = 0; i < text.length; i += 3) {
        chunks.push({ type, messageId, text: text.slice(i, i + 3) })
    }
    return chunks
}

/** 开始一轮假对话，emit 是"把事件交给界面"的函数 */
export function startFakeTurn(sessionId: string, prompt: string, emit: (event: SessionEvent) => void): FakeTurn {
    const timers: ReturnType<typeof setTimeout>[] = []
    let finished = false

    /** 按间隔依次发出一组事件，delay 从"现在"算起 */
    function play(steps: { gap: number; event: AgentEvent }[]): void {
        let at = 0
        for (const step of steps) {
            at += step.gap
            timers.push(
                setTimeout(() => {
                    if (step.event.type === 'turn_end') finished = true
                    emit({ sessionId, event: step.event })
                }, at),
            )
        }
    }

    const listCall = makeId('tool')
    const writeCall = makeId('tool')
    const fileName = 'hello.txt'

    play([
        ...textDeltas('thought_delta', makeId('thought'), `用户想要「${prompt}」。先看看目录里有什么，再决定要不要新建文件。`).map((event) => ({ gap: 25, event })),
        ...textDeltas('message_delta', makeId('msg'), `收到：「${prompt}」。我先看一下当前目录的文件。`).map((event) => ({ gap: 35, event })),
        { gap: 300, event: { type: 'tool_call', toolCallId: listCall, title: 'ls -la', status: 'pending' } },
        { gap: 250, event: { type: 'tool_call_update', toolCallId: listCall, status: 'in_progress' } },
        { gap: 700, event: { type: 'tool_call_update', toolCallId: listCall, status: 'completed' } },
        ...textDeltas('message_delta', makeId('msg'), `目录里还没有 ${fileName}，我来创建它。`).map((event) => ({ gap: 35, event })),
        { gap: 300, event: { type: 'tool_call', toolCallId: writeCall, title: `printf hello > ${fileName}`, status: 'pending' } },
        {
            gap: 200,
            event: { type: 'permission_request', requestId: makeId('perm'), title: `printf hello > ${fileName}`, options: PERMISSION_OPTIONS },
        },
    ])

    return {
        respond(option) {
            if (finished) return
            if (option.kind === 'reject_once' || option.kind === 'reject_always') {
                // M0 实测：拒绝后 Codex 直接以 cancelled 结束这一轮
                play([
                    { gap: 200, event: { type: 'tool_call_update', toolCallId: writeCall, status: 'failed' } },
                    { gap: 100, event: { type: 'turn_end', reason: 'cancelled' } },
                ])
                return
            }
            play([
                { gap: 200, event: { type: 'tool_call_update', toolCallId: writeCall, status: 'in_progress' } },
                { gap: 600, event: { type: 'tool_call_update', toolCallId: writeCall, status: 'completed' } },
                ...textDeltas('message_delta', makeId('msg'), `已经创建好 ${fileName}，内容是 hello。`).map((event) => ({ gap: 35, event })),
                { gap: 200, event: { type: 'turn_end', reason: 'end_turn' } },
            ])
        },
        stop() {
            if (finished) return
            timers.forEach(clearTimeout)
            finished = true
            emit({ sessionId, event: { type: 'turn_end', reason: 'cancelled' } })
        },
    }
}

/** 启动时显示的两个假会话 */
export const INITIAL_SESSIONS: SessionView[] = [
    { id: 'demo-session-1', title: 'agent-home', agentName: 'Codex', cwd: '~/Desktop/agent-home', running: false, items: [] },
    {
        id: 'demo-session-2',
        title: 'blog',
        agentName: 'Codex',
        cwd: '~/Projects/blog',
        running: false,
        items: [
            { kind: 'user', id: 'demo-user', text: '首页的标题字体太小了' },
            { kind: 'agent', id: 'demo-agent', text: '我把首页标题从 24px 调到了 32px，改动在 src/pages/index.astro。' },
        ],
    },
]
