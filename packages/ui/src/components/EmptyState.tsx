import type { ReactNode, Ref } from 'react'

type EmptyStateProps = {
    /** 标题上面的图形，可以没有 */
    icon?: ReactNode
    title: string
    /** 标题下面的说明 */
    children: ReactNode
    /** 说明下面的一行小字 */
    note?: string
    /** 按钮上的文字，没有就不显示按钮；和 onAction 一起给 */
    action?: string
    onAction?: () => void
    /** 指向那个按钮，要把焦点放上去时用 */
    actionRef?: Ref<HTMLButtonElement>
}

/** 没有内容可显示时，放在区域正中的标题、说明和按钮 */
export function EmptyState({ icon, title, children, note, action, onAction, actionRef }: EmptyStateProps) {
    return (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 pt-10 pb-10 text-center">
            {icon}
            <h2 className="text-xl font-medium">{title}</h2>
            <div className="max-w-100 text-balance text-ink-2 [&_code]:whitespace-nowrap">{children}</div>
            {note && <div className="text-xs text-ink-3">{note}</div>}
            {action && (
                <button ref={actionRef} type="button" onClick={onAction} className="mt-3 h-9 rounded-lg bg-ink px-4 text-on-ink transition-colors duration-150 hover:bg-ink/85">
                    {action}
                </button>
            )}
        </div>
    )
}
