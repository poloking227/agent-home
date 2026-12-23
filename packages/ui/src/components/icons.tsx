import type { ReactNode } from 'react'

/**
 * 界面用到的几个小图标，直接画成 SVG，不引入图标库。
 * 颜色跟随文字颜色（currentColor），大小用 className 控制，默认 14px。
 */

type IconProps = { className?: string }

function Svg({ className = 'size-3.5', children }: IconProps & { children: ReactNode }) {
    return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            {children}
        </svg>
    )
}

export function ArrowUpIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
        </Svg>
    )
}

export function StopIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />
        </Svg>
    )
}

export function PlusIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M8 3v10M3 8h10" />
        </Svg>
    )
}

export function CheckCircleIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="8" cy="8" r="6.5" />
            <path d="m5.5 8.2 1.7 1.7 3.3-3.6" />
        </Svg>
    )
}

export function XCircleIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="8" cy="8" r="6.5" />
            <path d="m6 6 4 4M10 6l-4 4" />
        </Svg>
    )
}

export function CircleIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="8" cy="8" r="6.5" />
        </Svg>
    )
}

/** 转圈的加载图标，animate-spin 让它一直旋转 */
export function SpinnerIcon({ className = 'size-3.5' }: IconProps) {
    return (
        <Svg className={`${className} animate-spin`}>
            <path d="M8 1.5A6.5 6.5 0 1 1 1.5 8" />
        </Svg>
    )
}

export function ShieldIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M8 1.5 13 3.5v4c0 3.2-2.1 5.6-5 7-2.9-1.4-5-3.8-5-7v-4z" />
        </Svg>
    )
}

/** 向右的小箭头，展开时由调用方加 rotate-90 转成向下 */
export function ChevronRightIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="m6 3.5 4.5 4.5L6 12.5" />
        </Svg>
    )
}

/** 对勾，用来标出菜单里当前选中的一项 */
export function CheckIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="m3 8.5 3.2 3.2L13 5" />
        </Svg>
    )
}
