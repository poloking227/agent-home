import type { ReactNode } from 'react'
import { ChevronRightIcon } from './icons'

type DocHeaderProps = {
    /** 现在这一页，写在最后 */
    title: string
    /** 点了左边的 Docs，回到列表 */
    onBack: () => void
    /** Docs 和现在这一页中间还有一级时才有 */
    parent?: CrumbProps
    /** 右边的日期和按钮 */
    children?: ReactNode
}

type CrumbProps = {
    title: string
    /** 放不下时缩短这一级，不缩短最后一级。只有文档的标题能缩短，它在中间时才给 */
    shrinks?: boolean
    onOpen: () => void
}

/** 文档各个页面的顶栏，左边写着现在在哪里，比如 Docs › Coupon rules › History，前面几级都能点。列表自己的顶栏在 DocList 里 */
export function DocHeader({ title, onBack, parent, children }: DocHeaderProps) {
    // 顶栏是拖动窗口的区域，在里面点不了，鼠标停着也不出现提示。所以按钮，还有太长时要能看到完整标题的地方，都用 no-drag 排除
    return (
        <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
            <Crumb title="Docs" onOpen={onBack} />
            {parent && <Crumb {...parent} />}
            <span title={title} className={`font-medium [-webkit-app-region:no-drag] ${parent?.shrinks ? 'shrink-0' : 'min-w-0 truncate'}`}>
                {title}
            </span>
            {children && <div className="ml-auto flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">{children}</div>}
        </header>
    )
}

/** 前面的一级，和它后面的小箭头 */
function Crumb({ title, shrinks = false, onOpen }: CrumbProps) {
    return (
        <>
            <button
                type="button"
                title={shrinks ? title : undefined}
                onClick={onOpen}
                className={`text-ink-3 transition-colors duration-150 [-webkit-app-region:no-drag] hover:text-ink ${shrinks ? 'min-w-0 truncate' : 'shrink-0'}`}
            >
                {title}
            </button>
            <ChevronRightIcon className="size-3.5 shrink-0 text-ink-3" />
        </>
    )
}
