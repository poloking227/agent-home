import type { PermissionMode, PermissionOption } from '@agent-home/core'
import { useLayoutEffect, useRef } from 'react'
import type { ChatItem, SessionView } from '../chat/chatState'
import { Composer } from './Composer'
import { SpinnerIcon } from './icons'
import { Markdown } from './Markdown'
import { PermissionCard } from './PermissionCard'
import { ThoughtBlock } from './ThoughtBlock'
import { ToolCallRow } from './ToolCallRow'

type ChatViewProps = {
    session: SessionView
    onSend: (text: string) => void
    onStop: () => void
    onChoosePermission: (requestId: string, option: PermissionOption) => void
    onChangePermissionMode: (mode: PermissionMode) => void
    onChangeModel: (modelId: string) => void
    onChangeEffort: (effortId: string) => void
}

/** 离底部不超过这么多像素，就算用户"在底部"，新内容来了自动跟着滚 */
const NEAR_BOTTOM_PX = 80

/** 右侧聊天区：顶栏 + 聊天记录 + 输入框。显示的全部内容都来自 props 里的 session */
export function ChatView({ session, onSend, onStop, onChoosePermission, onChangePermissionMode, onChangeModel, onChangeEffort }: ChatViewProps) {
    const scrollRef = useRef<HTMLDivElement>(null)
    // 是否跟着新内容滚动。用户往上翻就停下，翻回底部再继续。它不影响显示，所以用 ref 而不是 state
    const followRef = useRef(true)

    const last = session.items.at(-1)

    // 用户手动滚动和下面自动滚动都会走到这里；自动滚动后本来就在底部，结果不变
    function handleScroll() {
        const box = scrollRef.current
        if (box) followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX
    }

    // 内容一变就滚到真正的底部，包括给输入框留的空白，否则最后几行会被输入框挡住。
    // 用 useLayoutEffect：在画面显示之前滚好，不会先闪一下旧位置
    useLayoutEffect(() => {
        // 用户自己刚发了消息，不管之前翻到哪，都回到底部
        if (last?.kind === 'user') followRef.current = true
        const box = scrollRef.current
        if (box && followRef.current) box.scrollTop = box.scrollHeight
    }, [session.items, session.running, last])

    const waitingForUser = last?.kind === 'permission' && last.chosenOptionId === undefined

    return (
        <main className="relative flex min-w-0 flex-1 flex-col bg-content">
            <header className="flex h-13 shrink-0 items-center gap-2 border-b border-black/10 px-5 [-webkit-app-region:drag] dark:border-white/10">
                <span className="font-semibold">{session.title}</span>
                <span className="truncate text-[11px] text-black/45 dark:text-white/45">
                    {session.agentName} · {session.cwd}
                </span>
            </header>

            <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto px-5">
                {session.items.length === 0 ? (
                    <EmptyChat session={session} />
                ) : (
                    // pb-36 给底部悬浮的输入框留出位置，避免最后一条消息被挡住
                    <div className="mx-auto flex max-w-3xl flex-col gap-3.5 pt-5 pb-36">
                        {session.items.map((item) => (
                            <ChatItemView key={item.id} item={item} running={session.running} isLast={item === last} onChoosePermission={onChoosePermission} />
                        ))}
                        {session.running && (
                            <div className="flex items-center gap-2 text-xs text-black/40 dark:text-white/40">
                                <SpinnerIcon />
                                {waitingForUser ? 'Waiting for your approval…' : `${session.agentName} is working…`}
                            </div>
                        )}
                    </div>
                )}
            </div>

            <Composer
                agentName={session.agentName}
                running={session.running}
                disabled={session.status !== 'ready'}
                permissionMode={session.permissionMode}
                modelSettings={session.modelSettings}
                switchFailed={session.switchFailed}
                onSend={onSend}
                onStop={onStop}
                onChangePermissionMode={onChangePermissionMode}
                onChangeModel={onChangeModel}
                onChangeEffort={onChangeEffort}
            />
        </main>
    )
}

/** 还没有聊天记录时，聊天区中间显示的内容：启动中、启动失败的原因，或提示发第一条消息 */
function EmptyChat({ session }: { session: SessionView }) {
    const titleClass = 'flex items-center gap-2 text-base text-black/80 dark:text-white/80'
    return (
        <div className="flex h-full flex-col items-center justify-center gap-1 pb-24 text-center text-black/45 dark:text-white/45">
            {session.status === 'starting' && (
                <div className={titleClass}>
                    <SpinnerIcon />
                    Starting {session.agentName}…
                </div>
            )}
            {session.status === 'failed' && (
                <>
                    <div className={titleClass}>{session.agentName} failed to start</div>
                    <div className="max-w-md whitespace-pre-wrap text-red-500 select-text">{session.error}</div>
                </>
            )}
            {session.status === 'ready' && <div className={titleClass}>Send {session.agentName} your first message</div>}
            <div className="text-xs">Folder: {session.cwd}</div>
        </div>
    )
}

type ChatItemViewProps = {
    item: ChatItem
    /** 所在会话是否正在进行一轮对话 */
    running: boolean
    /** 是否是聊天记录的最后一项；靠它和 running 判断这一项是不是还在往外冒字 */
    isLast: boolean
    onChoosePermission: (requestId: string, option: PermissionOption) => void
}

/** 按聊天记录的种类选择对应的画法 */
function ChatItemView({ item, running, isLast, onChoosePermission }: ChatItemViewProps) {
    switch (item.kind) {
        case 'user':
            return (
                <div className="flex justify-end">
                    <div className="max-w-[75%] rounded-[18px] bg-accent px-3.5 py-1.5 whitespace-pre-wrap text-white select-text">{item.text}</div>
                </div>
            )
        case 'agent':
            return <Markdown text={item.text} streaming={running && isLast} />
        case 'thought':
            return <ThoughtBlock item={item} thinking={running && isLast} />
        case 'tool':
            return <ToolCallRow item={item} />
        case 'permission':
            return <PermissionCard item={item} onChoose={(option) => onChoosePermission(item.id, option)} />
        case 'notice':
            return <div className="text-center text-xs text-black/40 dark:text-white/40">{NOTICE_TEXT[item.reason]}</div>
        default: {
            const unreachable: never = item
            return unreachable
        }
    }
}

/** 一轮对话没有正常结束时，聊天记录里显示的提示 */
const NOTICE_TEXT: Record<Extract<ChatItem, { kind: 'notice' }>['reason'], string> = {
    cancelled: 'Turn cancelled',
    error: 'Something went wrong and the turn ended',
    max_tokens: 'The reply was too long and was cut off',
    max_turn_requests: 'The turn ended because it reached the request limit',
    refusal: 'The model refused this request',
}
