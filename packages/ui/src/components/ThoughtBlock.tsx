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
        <div className="text-xs text-black/45 dark:text-white/45">
            <button type="button" onClick={() => setUserOpen(!open)} className="flex items-center gap-1 hover:text-black/70 dark:hover:text-white/70">
                <ChevronRightIcon className={`size-3 transition-transform ${open ? 'rotate-90' : ''}`} />
                {thinking ? 'Thinking…' : 'Thoughts'}
            </button>
            {open && (
                <div className="mt-1.5 ml-1.5 border-l border-black/10 pl-3 dark:border-white/10">
                    <Markdown text={item.text} streaming={thinking} />
                </div>
            )}
        </div>
    )
}
