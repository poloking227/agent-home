import { useId, type ReactNode } from 'react'
import { CheckIcon } from './icons'

/** 打勾的方框，只是样子。外面是一整个能点的按钮 */
export function Tick({ checked, className = '' }: { checked: boolean; className?: string }) {
    return <span className={`flex size-4 shrink-0 items-center justify-center rounded-sm border ${checked ? 'border-transparent bg-link text-page' : 'border-ink/45'} ${className}`}>{checked && <CheckIcon className="size-3 stroke-2" />}</span>
}

type SwitchRowProps = {
    checked: boolean
    disabled?: boolean
    onChange: (checked: boolean) => void
    title: string
    /** 下面的小字，说明打开或者关掉以后会怎样 */
    children: ReactNode
}

/** 窗口里单独一个打开或关掉的设定 */
export function SwitchRow({ checked, disabled = false, onChange, title, children }: SwitchRowProps) {
    const id = useId()
    return (
        // 说明会跟着变，不能算在名字里，不然读屏软件会以为换成了另一个
        <button type="button" role="checkbox" aria-labelledby={`${id}-title`} aria-describedby={`${id}-about`} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className="mt-4 flex w-full items-start gap-2.5 text-left disabled:text-ink-3">
            <Tick checked={checked} className="mt-0.5" />
            <span className="min-w-0 flex-1 wrap-anywhere">
                <span id={`${id}-title`}>{title}</span>
                <span id={`${id}-about`} className="mt-0.5 block text-xs text-ink-3">{children}</span>
            </span>
        </button>
    )
}
