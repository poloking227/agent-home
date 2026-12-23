import type { Bot } from '@agent-home/core'

/** bot 的头像：名字的第一个字放在灰色方块里。large 用在 bot 的页面上 */
export function BotAvatar({ bot, large = false }: { bot: Bot; large?: boolean }) {
    const size = large ? 'size-11 rounded-xl text-xl' : 'size-5 rounded-md text-[11px] font-medium'
    return (
        <span aria-hidden="true" className={`flex shrink-0 items-center justify-center bg-selected text-ink-2 ${size}`}>
            {/* 用 [...] 取第一个字：直接用 name[0] 会把表情符号这类字切成半个 */}
            {[...bot.name][0]}
        </span>
    )
}
