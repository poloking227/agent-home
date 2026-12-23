import { useEffect, useRef, useState } from 'react'

/**
 * 弹出菜单的打开和关闭，权限菜单和模型菜单共用。
 * 用法：把 rootRef 放在包住"按钮 + 菜单"的那个 div 上，点它外面、焦点移到外面或按 Esc 时菜单会关闭。
 */
export function usePopupMenu() {
    const [open, setOpen] = useState(false)
    const rootRef = useRef<HTMLDivElement>(null)

    // 点击外面和按键都发生在组件之外，只能监听整个页面；
    // 菜单关闭或组件卸载时，React 会执行 return 的函数，把监听去掉
    useEffect(() => {
        if (!open) return
        function handlePointerDown(event: PointerEvent) {
            if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
        }
        function handleKeyDown(event: KeyboardEvent) {
            if (event.key === 'Escape') setOpen(false)
        }
        // 用键盘 Tab 到别处时没有点击，要靠焦点变化来关闭，否则两个菜单会同时开着
        function handleFocusIn(event: FocusEvent) {
            if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
        }
        document.addEventListener('pointerdown', handlePointerDown)
        document.addEventListener('focusin', handleFocusIn)
        document.addEventListener('keydown', handleKeyDown)
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown)
            document.removeEventListener('focusin', handleFocusIn)
            document.removeEventListener('keydown', handleKeyDown)
        }
    }, [open])

    return { open, setOpen, rootRef }
}
