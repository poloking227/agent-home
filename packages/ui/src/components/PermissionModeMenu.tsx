import type { PermissionMode } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { CheckIcon, ShieldIcon } from './icons'

type PermissionModeMenuProps = {
    /** 当前的权限模式 */
    mode: PermissionMode
    /** 是否正在进行一轮对话；切换要到下一轮才生效，菜单里会提示 */
    running: boolean
    onChange: (mode: PermissionMode) => void
}

/** 菜单里的几项，按从严到宽排列 */
const MODES: { mode: PermissionMode; label: string; description: string }[] = [
    { mode: 'ask', label: 'Ask me', description: 'Can edit files in the folder. Asks before using the network or editing files elsewhere.' },
    { mode: 'auto', label: 'Auto review', description: 'The agent decides whether to allow network use or edits outside the folder.' },
    { mode: 'full-access', label: 'Full access', description: 'Runs any command and edits any file without asking.' },
]

/** 权限模式在界面上的名字 */
export function permissionModeLabel(mode: PermissionMode): string {
    return MODES.find((item) => item.mode === mode)?.label ?? mode
}

/** 输入框里的权限模式按钮，点开后向上弹出菜单。菜单是否打开只有它自己关心，所以用自己的 state */
export function PermissionModeMenu({ mode, running, onChange }: PermissionModeMenuProps) {
    const [open, setOpen] = useState(false)
    const rootRef = useRef<HTMLDivElement>(null)

    // 菜单打开时，点到菜单外面或按 Esc 就关闭。这两件事发生在组件之外，只能监听整个页面；
    // 菜单关闭或组件卸载时，React 会执行 return 的函数，把监听去掉
    useEffect(() => {
        if (!open) return
        function handlePointerDown(event: PointerEvent) {
            if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
        }
        function handleKeyDown(event: KeyboardEvent) {
            if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', handlePointerDown)
        document.addEventListener('keydown', handleKeyDown)
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown)
            document.removeEventListener('keydown', handleKeyDown)
        }
    }, [open])

    function choose(next: PermissionMode) {
        setOpen(false)
        if (next !== mode) onChange(next)
    }

    return (
        <div ref={rootRef} className="relative shrink-0">
            <button
                type="button"
                onClick={() => setOpen(!open)}
                title="Permission mode"
                aria-haspopup="menu"
                aria-expanded={open}
                className={`flex h-7 items-center gap-1 rounded-full px-2 text-xs hover:bg-black/5 dark:hover:bg-white/10 ${
                    mode === 'full-access' ? 'text-orange-600 dark:text-orange-400' : 'text-black/55 dark:text-white/55'
                }`}
            >
                <ShieldIcon />
                {permissionModeLabel(mode)}
            </button>

            {open && (
                <div
                    role="menu"
                    className="absolute right-0 bottom-full mb-3 w-72 rounded-xl border border-black/10 bg-white p-1 shadow-lg shadow-black/15 dark:border-white/10 dark:bg-neutral-800 dark:shadow-black/50"
                >
                    {MODES.map((item) => (
                        <button
                            key={item.mode}
                            type="button"
                            role="menuitemradio"
                            aria-checked={item.mode === mode}
                            onClick={() => choose(item.mode)}
                            className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"
                        >
                            {/* 没选中的也占着位置，三项的文字才能对齐 */}
                            <CheckIcon className={`mt-0.5 size-3.5 shrink-0 text-accent ${item.mode === mode ? '' : 'invisible'}`} />
                            <span>
                                <span className={`block font-medium ${item.mode === 'full-access' ? 'text-orange-600 dark:text-orange-400' : ''}`}>{item.label}</span>
                                <span className="block text-xs text-black/50 dark:text-white/50">{item.description}</span>
                            </span>
                        </button>
                    ))}
                    {running && (
                        <div className="mt-1 border-t border-black/10 px-2 py-1.5 text-xs text-black/50 dark:border-white/10 dark:text-white/50">
                            Takes effect from the next turn. The current turn is not affected.
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}
