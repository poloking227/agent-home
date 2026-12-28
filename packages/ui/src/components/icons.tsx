import type { ReactNode } from 'react'

/**
 * 界面用到的几个小图标，直接画成 SVG，不引入图标库。
 * 颜色跟随文字颜色（currentColor），大小用 className 控制，默认 16px。
 */

type IconProps = { className?: string }

function Svg({ className = 'size-4', children }: IconProps & { children: ReactNode }) {
    return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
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

export function XIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="m4 4 8 8M12 4l-8 8" />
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
export function SpinnerIcon({ className = 'size-4' }: IconProps) {
    return (
        <Svg className={`${className} animate-spin motion-reduce:[animation-duration:3s]`}>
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

/** 对勾：完成的步骤，以及菜单里当前选中的一项 */
export function CheckIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="m3 8.5 3.2 3.2L13 5" />
        </Svg>
    )
}

export function FolderIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M13.2 13.3a1.3 1.3 0 0 0 1.3-1.3V5.3A1.3 1.3 0 0 0 13.2 4H8L6.6 2.3H2.8A1.3 1.3 0 0 0 1.5 3.6V12a1.3 1.3 0 0 0 1.3 1.3z" />
        </Svg>
    )
}

/** 文档 */
export function DocIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M10 1.3H4A1.3 1.3 0 0 0 2.7 2.7v10.6A1.3 1.3 0 0 0 4 14.7h8a1.3 1.3 0 0 0 1.3-1.4V4.7zM9.3 1.3v4h4M5.3 8.7h5.4M5.3 11.3h3.4" />
        </Svg>
    )
}

/** 记忆 */
export function MemoryIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="m12.7 14-4.7-2.7L3.3 14V3.3A1.3 1.3 0 0 1 4.7 2h6.6a1.3 1.3 0 0 1 1.4 1.3z" />
        </Svg>
    )
}

export function SkillIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M2.7 13A1.7 1.7 0 0 1 4.3 11.3h9M4.3 1.3h9v13.4h-9A1.7 1.7 0 0 1 2.7 13V3a1.7 1.7 0 0 1 1.6-1.7z" />
        </Svg>
    )
}

/** 团队：和团队共享 */
export function PeopleIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="6" cy="5.3" r="2.5" />
            <path d="M1.5 13.5c0-2.6 2-4.2 4.5-4.2s4.5 1.6 4.5 4.2M10.7 3a2.5 2.5 0 0 1 0 4.6M12.2 9.7c1.5.6 2.3 1.9 2.3 3.8" />
        </Svg>
    )
}

/** 一个人：只有自己有 */
export function PersonIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="8" cy="5.3" r="2.5" />
            <path d="M3.5 13.5c0-2.6 2-4.2 4.5-4.2s4.5 1.6 4.5 4.2" />
        </Svg>
    )
}

export function TrashIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M2 4h12M5.3 4V2.7c0-.4.3-.7.7-.7h4c.4 0 .7.3.7.7V4M12.7 4 12 13.3c0 .4-.3.7-.7.7H4.7c-.4 0-.7-.3-.7-.7L3.3 4M6.7 7.3v3.4M9.3 7.3v3.4" />
        </Svg>
    )
}

/** git 的分支 */
export function BranchIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="4.7" cy="3.4" r="1.7" />
            <circle cx="4.7" cy="12.6" r="1.7" />
            <circle cx="11.6" cy="4.7" r="1.7" />
            <path d="M4.7 5.1v5.8M11.6 6.4c0 2.4-2 2.6-3.9 2.9-1.6.2-2.6.6-3 1.5" />
        </Svg>
    )
}

/** PR 的几种样子，颜色由调用方按状态给，见 PullRequestIcon */
export function PullIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="4" cy="4" r="2" />
            <circle cx="12" cy="12" r="2" />
            <path d="M4 6v8M8.7 4h2A1.3 1.3 0 0 1 12 5.3V10" />
        </Svg>
    )
}

export function PullDraftIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="4" cy="4" r="2" />
            <circle cx="12" cy="12" r="2" />
            <path d="M4 6v8M12 4v-.7M12 7.4v-.7" />
        </Svg>
    )
}

export function PullMergedIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="4" cy="4" r="2" />
            <circle cx="12" cy="12" r="2" />
            <path d="M4 14V6a6 6 0 0 0 6 6" />
        </Svg>
    )
}

export function PullClosedIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="4" cy="4" r="2" />
            <circle cx="12" cy="12" r="2" />
            <path d="M4 6v8M12 10V7.8M14 2l-4 4M14 6l-4-4" />
        </Svg>
    )
}

/** 有冲突 */
export function PullConflictIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <circle cx="4" cy="4" r="2" />
            <circle cx="4" cy="12" r="2" />
            <path d="M4 6v4M11.5 2.5v6.7M11.5 13.2v.1" />
        </Svg>
    )
}

/** 重新读 */
export function RefreshIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M14 8a6 6 0 1 1-6-6c1.7 0 3.3.7 4.5 1.8L14 5.3M14 2v3.3h-3.3" />
        </Svg>
    )
}

/** 在浏览器里打开 */
export function OutIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M4.7 4.7h6.6v6.6M4.7 11.3l6.6-6.6" />
        </Svg>
    )
}

/** 上下两个小箭头，表示点开可以换成别的 */
export function UpDownIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="m4.7 10 3.3 3.3 3.3-3.3M4.7 6 8 2.7 11.3 6" />
        </Svg>
    )
}

export function SettingsIcon(props: IconProps) {
    return (
        <Svg {...props}>
            <path d="M13.3 4.7h-6M9.3 11.3h-6" />
            <circle cx="11.3" cy="11.3" r="2" />
            <circle cx="4.7" cy="4.7" r="2" />
        </Svg>
    )
}
