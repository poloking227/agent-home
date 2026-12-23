import type { Bot, BotIcon } from '@agent-home/core'
import type { ReactNode } from 'react'

/** 一个小机器人。label 给读屏软件和鼠标提示用；color 是身体的颜色，脸始终是白色 */
type Drawing = { label: string; color: string; art: ReactNode }

/** 圆眼睛，也用来画眼镜和标题栏上的小圆点 */
function Eye({ x, y, r = 1.7 }: { x: number; y: number; r?: number }) {
    return <circle cx={x} cy={y} r={r} fill="#fff" />
}

/** 竖着的长眼睛 */
function TallEye({ x, y }: { x: number; y: number }) {
    return <rect x={x - 1.2} y={y - 2.2} width={2.4} height={4.4} rx={1.2} fill="#fff" />
}

/** 白色的线，画嘴和眉毛 */
function Line({ d, width = 1.5 }: { d: string; width?: number }) {
    return <path d={d} fill="none" stroke="#fff" strokeWidth={width} strokeLinecap="round" />
}

function Antenna({ x }: { x: number }) {
    return (
        <>
            <path d={`M${x} 8V3.6`} stroke="currentColor" strokeWidth={1.6} />
            <circle cx={x} cy={2.9} r={1.9} />
        </>
    )
}

/** 可以选的，顺序就是自动分配的顺序，和 core 的 BOT_ICONS 相同。类型写成 Record，core 里加了新的而这里没画，typecheck 会报错 */
const CHOICES: Record<BotIcon, Drawing> = {
    browser: {
        label: 'Browser',
        color: '#4f78b8',
        art: (
            <>
                <rect x={2.5} y={4} width={19} height={17} rx={4} />
                <path d="M2.5 8.2h19v1.2h-19z" fill="#fff" />
                <Eye x={5.8} y={6.2} r={0.8} />
                <Eye x={8.4} y={6.2} r={0.8} />
                <TallEye x={8.8} y={14.2} />
                <TallEye x={15.2} y={14.2} />
            </>
        ),
    },
    server: {
        label: 'Server',
        color: '#4a8d9e',
        art: (
            <>
                <rect x={3} y={3} width={18} height={9.8} rx={3} />
                <rect x={3} y={14} width={18} height={7.4} rx={3} />
                <Eye x={8.6} y={7.9} />
                <Eye x={15.4} y={7.9} />
                <Line d="M7 17.7h6" />
                <Eye x={17} y={17.7} r={1} />
            </>
        ),
    },
    glasses: {
        label: 'Glasses',
        color: '#8f7c37',
        art: (
            <>
                <circle cx={12} cy={12.4} r={9.6} />
                <Eye x={8} y={12} r={3.7} />
                <Eye x={16} y={12} r={3.7} />
                <circle cx={8.6} cy={12.4} r={1.5} />
                <circle cx={15.4} cy={12.4} r={1.5} />
            </>
        ),
    },
    lens: {
        label: 'Lens',
        color: '#a35f93',
        art: (
            <>
                <rect x={1} y={10} width={3} height={6} rx={1.5} />
                <rect x={20} y={10} width={3} height={6} rx={1.5} />
                <rect x={3.6} y={4.5} width={16.8} height={17} rx={5} />
                <Eye x={12} y={12.8} r={5} />
                <circle cx={12} cy={12.8} r={2.3} />
            </>
        ),
    },
    rocket: {
        label: 'Rocket',
        color: '#c2608f',
        art: (
            <>
                <path d="M12 1.6c4.6 3 6.6 7.2 6.6 11.6v.8l3.4 4.2v3.2H2v-3.2L5.4 14v-.8C5.4 8.8 7.4 4.6 12 1.6Z" />
                <Eye x={9.2} y={12} />
                <Eye x={14.8} y={12} />
                <Line d="M10 16.6h4" />
            </>
        ),
    },
    page: {
        label: 'Page',
        color: '#a8705a',
        art: (
            <>
                <path d="M7 2.5h7.5L20 8v10.5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-13a3 3 0 0 1 3-3Z" />
                <path d="M14.5 2.5V6A2 2 0 0 0 16.5 8H20Z" fill="#fff" opacity={0.55} />
                <Eye x={8.8} y={11.8} />
                <Eye x={15.2} y={11.8} />
                <Line d="M8.5 16.8h7" />
            </>
        ),
    },
    chart: {
        label: 'Chart',
        color: '#3f8c86',
        art: (
            <>
                <path d="M12 3a9 9 0 0 1 9 9v6.4a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V12a9 9 0 0 1 9-9Z" />
                <Eye x={8.6} y={10.6} />
                <Eye x={15.4} y={10.6} />
                <Line d="M8 18v-1.6M12 18v-3.4M16 18v-2.4" width={1.9} />
            </>
        ),
    },
    drop: {
        label: 'Drop',
        color: '#9463b8',
        art: (
            <>
                <path d="M12 1.8c3.8 4 7.8 7.2 7.8 11.8a7.8 7.8 0 0 1-15.6 0c0-4.6 4-7.8 7.8-11.8Z" />
                <Eye x={9.2} y={13} />
                <Line d="M13.6 13.2q1.3-1.4 2.6 0" />
                <Line d="M10 17q2 1.3 4 0" />
            </>
        ),
    },
    shield: {
        label: 'Shield',
        color: '#66758a',
        art: (
            <>
                <path d="M12 1.8 20.5 5v7c0 4.8-3.5 8-8.5 10-5-2-8.5-5.2-8.5-10V5Z" />
                <Line d="M7.2 9.8l3 1.4M16.8 9.8l-3 1.4" width={1.9} />
                <Line d="M10 16h4" />
            </>
        ),
    },
    antenna: {
        label: 'Antennas',
        color: '#7a8240',
        art: (
            <>
                <Antenna x={7} />
                <Antenna x={17} />
                <rect x={2.5} y={7} width={19} height={14.4} rx={5} />
                <rect x={5.5} y={10.4} width={13} height={5.4} rx={2.7} fill="#fff" />
                <circle cx={9.2} cy={13.1} r={1.4} />
                <circle cx={14.8} cy={13.1} r={1.4} />
            </>
        ),
    },
    fox: {
        label: 'Fox',
        color: '#9a6a8f',
        art: (
            <>
                <path d="M3.5 3.5 9 6.2h6l5.5-2.7v10.3a7.8 7.8 0 0 1-7.8 7.8h-1.4a7.8 7.8 0 0 1-7.8-7.8Z" />
                <TallEye x={8.6} y={12.6} />
                <TallEye x={15.4} y={12.6} />
                <Line d="M11 17h2" />
            </>
        ),
    },
    bubble: {
        label: 'Bubble',
        color: '#b06a6a',
        art: (
            <>
                <path d="M6 3h12a3.5 3.5 0 0 1 3.5 3.5V15a3.5 3.5 0 0 1-3.5 3.5h-6.2L7.5 22v-3.5H6A3.5 3.5 0 0 1 2.5 15V6.5A3.5 3.5 0 0 1 6 3Z" />
                <Eye x={8.4} y={9.4} />
                <Eye x={15.6} y={9.4} />
                <Line d="M8.8 13.4q3.2 2.4 6.4 0" />
            </>
        ),
    },
}

/**
 * 全部图标，画在 24×24 里。颜色直接写在这里，不放进 styles.css：每种颜色只属于这一个机器人，别处不能用，也不表示状态。
 * 深浅两种模式用同样的颜色，和两种底色的对比度都不低于 3:1，改颜色后要重新核算。
 */
export const BOT_DRAWINGS: Record<Bot['icon'], Drawing> = {
    classic: {
        label: 'Classic',
        color: '#7b6fd0',
        art: (
            <>
                <Antenna x={12} />
                <rect x={3} y={6} width={18} height={15} rx={5} />
                <Eye x={8.6} y={12.6} />
                <Eye x={15.4} y={12.6} />
                <Line d="M9.4 16.6q2.6 1.8 5.2 0" />
            </>
        ),
    },
    ...CHOICES,
}

/** 用户可以选的图标。Object.keys 的类型只是 string[]，但键就是上面写的这些 */
export const BOT_ICON_CHOICES = Object.keys(CHOICES) as BotIcon[]

/** 新建 bot 时自动给的图标：用得最少的，一样多时取排在前面的，所以用完之前不会重复。和 core 给以前的 bot 分配时规则相同 */
export function nextBotIcon(bots: readonly Bot[]): BotIcon {
    const count = (icon: BotIcon) => bots.filter((bot) => bot.icon === icon).length
    return BOT_ICON_CHOICES.reduce((best, icon) => (count(icon) < count(best) ? icon : best))
}
