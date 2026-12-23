import type { Bot } from '@agent-home/core'
import { BOT_DRAWINGS } from './botIcons'

const SIZE_CLASS = { small: 'size-5', medium: 'size-7', large: 'size-14' }

/** bot 的图标，一个小机器人。small 用在侧栏和名字旁边，medium 用在选图标的菜单里，large 用在 bot 的页面上 */
export function BotAvatar({ icon, size = 'small' }: { icon: Bot['icon']; size?: keyof typeof SIZE_CLASS }) {
    const { color, art } = BOT_DRAWINGS[icon]
    return (
        // 旁边总有名字，或者按钮自己有说明，所以读屏软件不用读它
        <svg viewBox="0 0 24 24" fill="currentColor" color={color} aria-hidden="true" className={`shrink-0 ${SIZE_CLASS[size]}`}>
            {art}
        </svg>
    )
}
