import { useState } from 'react'
import type { ChatItem } from '../chat/chatState'
import { ChevronRightIcon } from './icons'
import { Markdown } from './Markdown'

type ThoughtBlockProps = {
    item: Extract<ChatItem, { kind: 'thought' }>
    /** agent 是否还在这段思考里：它是聊天记录的最后一项，并且这一轮没结束 */
    thinking: boolean
}

/**
 * agent 的一段思考过程，灰色小字，可以折叠。
 * 默认跟着 thinking 走：思考进行中展开，让用户看到 agent 在干什么；后面来了别的内容就自动收起，只留一行标题。
 * 用户点过标题之后，就按用户的选择来，不再自动展开或收起。
 */
export function ThoughtBlock({ item, thinking }: ThoughtBlockProps) {
    // null 表示用户还没点过，跟随 thinking；点过之后是用户选的 true / false
    const [userOpen, setUserOpen] = useState<boolean | null>(null)
    const open = userOpen ?? thinking

    return (
        <div className="text-control text-ink-3">
            <button type="button" aria-expanded={open} onClick={() => setUserOpen(!open)} className="flex items-center gap-2 rounded-lg transition-colors duration-150 hover:text-ink">
                <ChevronRightIcon className={`size-4 ${open ? 'rotate-90' : ''}`} />
                {thinking ? 'Thinking' : 'Thoughts'}
            </button>
            {open && (
                <div className="mt-2 ml-2 border-l border-line pl-4 text-ink-2">
                    <Markdown text={item.text} streaming={thinking} />
                </div>
            )}
        </div>
    )
}
