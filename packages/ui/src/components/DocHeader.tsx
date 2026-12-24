import type { ReactNode } from 'react'
import { ChevronRightIcon } from './icons'

type DocHeaderProps = {
    title: string
    /** 点了左边的 Docs，回到列表 */
    onBack: () => void
    /** 右边的日期和按钮 */
    children?: ReactNode
}

/** 看一篇和写一篇的顶栏 */
export function DocHeader({ title, onBack, children }: DocHeaderProps) {
    // 顶栏是拖动窗口的区域，在里面点不了，鼠标停着也不出现提示。所以按钮，还有太长时要能看到完整标题的地方，都用 no-drag 排除
    return (
        <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
            <button type="button" onClick={onBack} className="shrink-0 text-ink-3 transition-colors duration-150 [-webkit-app-region:no-drag] hover:text-ink">
                Docs
            </button>
            <ChevronRightIcon className="size-3.5 shrink-0 text-ink-3" />
            <span title={title} className="min-w-0 truncate font-medium [-webkit-app-region:no-drag]">
                {title}
            </span>
            {children && <div className="ml-auto flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">{children}</div>}
        </header>
    )
}
