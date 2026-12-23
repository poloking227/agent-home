import type { PermissionMode, PermissionOption } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { folderName } from '../bridge'
import { isWaitingForUser, type ChatItem, type SessionView } from '../chat/chatState'
import { Composer } from './Composer'
import { EmptyState } from './EmptyState'
import { SpinnerIcon } from './icons'
import { Markdown } from './Markdown'
import { PermissionCard } from './PermissionCard'
import { ThoughtBlock } from './ThoughtBlock'
import { ToolCallGroup } from './ToolCallRow'

type ChatViewProps = {
    session: SessionView
    onSend: (text: string) => void
    onStop: () => void
    /** 启动失败后再试一次 */
    onRetry: () => void
    onChoosePermission: (requestId: string, option: PermissionOption) => void
    onChangePermissionMode: (mode: PermissionMode) => void
    onChangeModel: (modelId: string) => void
    onChangeEffort: (effortId: string) => void
}

/** 离底部不超过这么多像素，就算用户"在底部"，新内容来了自动跟着滚 */
const NEAR_BOTTOM_PX = 80

/** 右侧聊天区：顶栏 + 聊天记录 + 输入框。显示的全部内容都来自 props 里的 session */
export function ChatView({ session, onSend, onStop, onRetry, onChoosePermission, onChangePermissionMode, onChangeModel, onChangeEffort }: ChatViewProps) {
    const scrollRef = useRef<HTMLDivElement>(null)
    // 是否跟着新内容滚动。用户往上翻就停下，翻回底部再继续。它不影响显示，所以用 ref 而不是 state
    const followRef = useRef(true)

    const last = session.items.at(-1)

    // 用户手动滚动和下面自动滚动都会走到这里；自动滚动后本来就在底部，结果不变
    function handleScroll() {
        const box = scrollRef.current
        if (box) followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM_PX
    }

    // 内容一变就滚到底部。
    // 用 useLayoutEffect：在画面显示之前滚好，不会先闪一下旧位置
    useLayoutEffect(() => {
        // 用户自己刚发了消息，不管之前翻到哪，都回到底部
        if (last?.kind === 'user') followRef.current = true
        const box = scrollRef.current
        if (box && followRef.current) box.scrollTop = box.scrollHeight
    }, [session.items, session.running, last])

    // 输入框变高（打了好几行字、出现提示）时，聊天区会变矮，最后几行就露不出来了，要重新贴到底部。
    // 这种变化没有对应的数据，只能让浏览器在尺寸变化时通知
    useEffect(() => {
        const box = scrollRef.current
        if (!box) return
        const observer = new ResizeObserver(() => {
            if (followRef.current) box.scrollTop = box.scrollHeight
        })
        observer.observe(box)
        return () => observer.disconnect()
    }, [])

    const waitingForUser = isWaitingForUser(session)

    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
                <span className="min-w-0 truncate font-medium">{session.title}</span>
                <span title={session.cwd} className="max-w-2/5 shrink-0 truncate text-ink-3">
                    {folderName(session.cwd)}
                </span>
            </header>

            {/* scrollbar-gutter：两边都给滚动条留位置，出现滚动条时内容不会左移，始终和输入框对齐 */}
            <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {session.items.length === 0 ? (
                    <EmptyChat session={session} onRetry={onRetry} />
                ) : (
                    <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                        {groupItems(session).map((group) =>
                            group.kind === 'tools' ? (
                                <ToolCallGroup key={group.items[0]?.id} items={group.items} active={group.active} paused={waitingForUser} />
                            ) : (
                                <ChatItemView
                                    key={group.item.id}
                                    item={group.item}
                                    agentName={session.agentName}
                                    streaming={session.running && group.item === last}
                                    onChoosePermission={onChoosePermission}
                                />
                            ),
                        )}
                        {/* 等用户批准时不显示：卡片已经说清楚了，agent 也确实停着 */}
                        {session.running && !waitingForUser && <div className="text-[13px] text-ink-3">{session.agentName} is working</div>}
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

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

/** 界面上的一块：连在一起的几个步骤，或者单独一项其他内容 */
type ItemGroup = { kind: 'tools'; items: ToolItem[]; active: boolean } | { kind: 'single'; item: Exclude<ChatItem, ToolItem> }

/** 把相邻的工具调用合成一组。active 表示这组属于正在进行的那一轮，也就是在最后一条用户消息之后 */
function groupItems(session: SessionView): ItemGroup[] {
    const lastUserIndex = session.items.map((item) => item.kind).lastIndexOf('user')
    const groups: ItemGroup[] = []
    session.items.forEach((item, index) => {
        if (item.kind !== 'tool') {
            groups.push({ kind: 'single', item })
            return
        }
        const previous = groups.at(-1)
        if (previous?.kind === 'tools') previous.items.push(item)
        else groups.push({ kind: 'tools', items: [item], active: session.running && index > lastUserIndex })
    })
    return groups
}

/** 还没有聊天记录时，聊天区中间显示的内容：启动中、启动失败的原因，或提示发第一条消息 */
function EmptyChat({ session, onRetry }: { session: SessionView; onRetry: () => void }) {
    if (session.status === 'starting') {
        return (
            <div className="flex h-full items-center justify-center gap-2 pb-10 text-ink-3">
                <SpinnerIcon />
                Starting {session.agentName}
            </div>
        )
    }
    if (session.status === 'failed') {
        return (
            <EmptyState title={`${session.agentName} could not start`} action="Try again" onAction={onRetry}>
                <ErrorText text={session.error ?? ''} />
            </EmptyState>
        )
    }
    return (
        <EmptyState title={`What should ${session.agentName} work on?`}>
            It can read and edit files in <span className="whitespace-nowrap">{folderName(session.cwd)}</span>.{session.permissionMode === 'ask' && ' It asks before using the network.'}
        </EmptyState>
    )
}

/**
 * 启动失败的原因，按原文显示，只有反引号里的命令用等宽字体。
 * 不能用 Markdown：里面可能有文件路径，像 _project_ 这样的文件夹名会被当成斜体，显示成别的名字。
 */
function ErrorText({ text }: { text: string }) {
    // 按反引号切开后，第奇数段（从 0 数）就是反引号里面的
    return text.split('`').map((part, index) =>
        index % 2 === 1 ? (
            <code key={index} className="rounded-sm bg-hover px-1 py-0.5 font-mono text-[12.5px] select-text">
                {part}
            </code>
        ) : (
            <span key={index} className="wrap-anywhere whitespace-pre-wrap select-text">
                {part}
            </span>
        ),
    )
}

type ChatItemViewProps = {
    item: Exclude<ChatItem, ToolItem>
    agentName: string
    /** 这一项的文字是否还在增加：是聊天记录的最后一项，并且这一轮没结束 */
    streaming: boolean
    onChoosePermission: (requestId: string, option: PermissionOption) => void
}

/** 按聊天记录的种类选择对应的画法 */
function ChatItemView({ item, agentName, streaming, onChoosePermission }: ChatItemViewProps) {
    switch (item.kind) {
        case 'user':
            return <div className="max-w-140 self-end rounded-xl border border-line bg-card px-3.5 py-2.5 wrap-anywhere whitespace-pre-wrap select-text">{item.text}</div>
        case 'agent':
            return <Markdown text={item.text} streaming={streaming} />
        case 'thought':
            return <ThoughtBlock item={item} thinking={streaming} />
        case 'permission':
            return <PermissionCard item={item} agentName={agentName} onChoose={(option) => onChoosePermission(item.id, option)} />
        case 'notice':
            return <div className={`text-center text-xs ${item.reason === 'cancelled' ? 'text-ink-3' : 'text-bad'}`}>{NOTICE_TEXT[item.reason]}</div>
        default: {
            const unreachable: never = item
            return unreachable
        }
    }
}

/** 一轮对话没有正常结束时，聊天记录里显示的提示 */
const NOTICE_TEXT: Record<Extract<ChatItem, { kind: 'notice' }>['reason'], string> = {
    cancelled: 'Turn stopped',
    error: 'Something went wrong and the turn ended',
    max_tokens: 'The reply was too long and was cut off',
    max_turn_requests: 'The turn ended because it reached the request limit',
    refusal: 'The model refused this request',
}
