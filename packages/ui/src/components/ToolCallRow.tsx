import type { ToolCallKind } from '@agent-home/core'
import { useState } from 'react'
import type { ChatItem } from '../chat/chatState'
import { CheckIcon, ChevronRightIcon, CircleIcon, SpinnerIcon, XIcon } from './icons'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

type ToolCallGroupProps = {
    /** 连在一起的几次工具调用，至少一次 */
    items: ToolItem[]
    /** 这几步所在的那一轮是否还在进行 */
    active: boolean
    /** 正在等用户批准。agent 此时停着，没完成的步骤不显示转圈 */
    paused: boolean
}

/**
 * 连续的几个步骤，收在一个框里。
 * 一轮进行中是展开的，让用户看到 agent 在做什么；结束后收成一行 "3 steps"，免得长对话被命令占满。
 * 有失败的步骤时不自动收起。用户点过之后，按用户的选择来。
 */
export function ToolCallGroup({ items, active, paused }: ToolCallGroupProps) {
    // null 表示用户还没点过
    const [userOpen, setUserOpen] = useState<boolean | null>(null)
    const failed = items.some((item) => item.status === 'failed')
    const open = userOpen ?? (active || failed)

    return (
        <div className="flex flex-col gap-2">
            {/* 自动展开时不显示这一行，只有收起了，或者用户自己展开过，才需要它 */}
            {(!open || userOpen !== null) && (
                <button type="button" aria-expanded={open} onClick={() => setUserOpen(!open)} className="flex items-center gap-2 self-start rounded-lg text-[13px] text-ink-3 transition-colors duration-150 hover:text-ink">
                    <ChevronRightIcon className={`size-4 ${open ? 'rotate-90' : ''}`} />
                    {items.length === 1 ? '1 step' : `${items.length} steps`}
                </button>
            )}
            {open && (
                <div className="overflow-hidden rounded-xl border border-line">
                    {items.map((item) => (
                        <div key={item.id} className="flex min-h-9 items-center gap-2.5 border-line px-3.5 py-1.5 text-[13px] text-ink-2 not-first:border-t">
                            <StatusIcon status={item.status} paused={paused} />
                            {item.action && <span className="shrink-0">{ACTION_TEXT[item.action]}</span>}
                            {/* 命令和文件名用等宽字体；没有 action 时 title 是一句话，用普通字体 */}
                            <span title={item.title} className={`truncate select-text ${item.action ? 'font-mono text-[12.5px] text-ink' : ''}`}>
                                {item.title}
                            </span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}

const ACTION_TEXT: Record<ToolCallKind, string> = { read: 'Read', edit: 'Edit', run: 'Run' }

function StatusIcon({ status, paused }: { status: ToolItem['status']; paused: boolean }) {
    if (status === 'completed') return <CheckIcon className="size-4 shrink-0 text-ok" />
    if (status === 'failed') return <XIcon className="size-4 shrink-0 text-bad" />
    if (status === 'pending' || paused) return <CircleIcon className="size-4 shrink-0 text-ink-3" />
    return <SpinnerIcon className="size-4 shrink-0 text-ink-2" />
}
