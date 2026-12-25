import { useLayoutEffect, useRef, type ReactNode } from 'react'

type DialogProps = {
    title: string
    /** 宽度用的类名，比如 'max-w-100' */
    width: string
    /** 高度固定时用的类名，比如 'h-160'，不给就跟着内容变。高度固定的，内容自己决定哪里滚动 */
    height?: string
    /** 用户按了 Esc。点背景不会关闭，免得误点丢掉填了一半的内容 */
    onClose: () => void
    children: ReactNode
}

/**
 * 盖在窗口上的对话框。用浏览器自带的 <dialog>：showModal 会挡住后面的内容、把键盘焦点留在里面、
 * 关闭后把焦点还回去，这些自己写很容易漏。
 */
export function Dialog({ title, width, height = '', onClose, children }: DialogProps) {
    const ref = useRef<HTMLDialogElement>(null)

    // 用 useLayoutEffect：它的清理在元素从页面上去掉之前执行，这样关闭时浏览器才能把焦点还给原来的按钮
    useLayoutEffect(() => {
        const dialog = ref.current
        dialog?.showModal()
        return () => dialog?.close()
    }, [])

    return (
        <dialog
            ref={ref}
            aria-label={title}
            // 按 Esc 时浏览器会自己关掉，但显示与否由 App 的数据决定，所以拦下来，改为通知 App
            onCancel={(event) => {
                event.preventDefault()
                onClose()
            }}
            className={`m-auto max-h-[calc(100vh-48px)] w-[calc(100vw-48px)] overflow-y-auto rounded-xl border border-line bg-page p-5 text-sm text-ink shadow-[0_8px_24px_#00000024] select-none backdrop:bg-black/25 ${width} ${height}`}
        >
            <h2 className="text-base font-medium wrap-anywhere">{title}</h2>
            {children}
        </dialog>
    )
}

type DialogButtonProps = {
    kind?: 'normal' | 'primary' | 'danger'
    disabled?: boolean
    className?: string
    onClick: () => void
    children: ReactNode
}

const KIND_CLASS = {
    normal: 'border-line enabled:hover:bg-hover disabled:text-ink-3',
    primary: 'border-transparent bg-ink text-on-ink enabled:hover:bg-ink/85 disabled:bg-selected disabled:text-ink-3',
    danger: 'border-transparent bg-bad text-on-ink hover:bg-bad/85',
}

/** 对话框底部的按钮 */
export function DialogButton({ kind = 'normal', disabled = false, className = '', onClick, children }: DialogButtonProps) {
    return (
        <button type="button" disabled={disabled} onClick={onClick} className={`min-h-8 rounded-lg border px-3.5 transition-colors duration-150 ${KIND_CLASS[kind]} ${className}`}>
            {children}
        </button>
    )
}
