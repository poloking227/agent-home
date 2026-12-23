import type { PermissionMode } from '@agent-home/core'
import { CheckIcon, ShieldIcon } from './icons'
import { usePopupMenu } from './usePopupMenu'

type PermissionModeMenuProps = {
    /** 当前的权限模式 */
    mode: PermissionMode
    /** 是否正在进行一轮对话；切换要到下一轮才生效，菜单里会提示 */
    running: boolean
    onChange: (mode: PermissionMode) => void
}

/** 可选的几种权限模式，按从严到宽排列。编辑 bot 的窗口也用它 */
export const PERMISSION_MODES: { mode: PermissionMode; label: string; description: string }[] = [
    { mode: 'ask', label: 'Ask me', description: 'Can edit files in the folder. Asks before using the network or editing files elsewhere.' },
    { mode: 'auto', label: 'Auto review', description: 'The agent decides whether to allow network use or edits outside the folder.' },
    { mode: 'full-access', label: 'Full access', description: 'Runs any command and edits any file without asking.' },
]

/** 权限模式在界面上的名字 */
export function permissionModeLabel(mode: PermissionMode): string {
    return PERMISSION_MODES.find((item) => item.mode === mode)?.label ?? mode
}

/** 输入框里的权限模式按钮，点开后向上弹出菜单 */
export function PermissionModeMenu({ mode, running, onChange }: PermissionModeMenuProps) {
    const { open, setOpen, rootRef } = usePopupMenu()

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
                className={`flex h-7 items-center gap-1.5 rounded-lg px-2 text-control transition-colors duration-150 hover:bg-hover ${open ? 'bg-hover' : ''} ${mode === 'full-access' ? 'text-bad' : 'text-ink-2'}`}
            >
                <ShieldIcon />
                {permissionModeLabel(mode)}
            </button>

            {open && (
                <div role="menu" className="absolute bottom-full left-0 z-10 mb-2 w-80 animate-menu-in rounded-xl border border-line bg-page p-1 shadow-[0_8px_24px_#00000018] motion-reduce:animate-none">
                    {PERMISSION_MODES.map((item) => {
                        const selected = item.mode === mode
                        return (
                            <button
                                key={item.mode}
                                type="button"
                                role="menuitemradio"
                                aria-checked={selected}
                                onClick={() => choose(item.mode)}
                                className={`flex w-full items-start gap-2 rounded-lg p-2 text-left focus-visible:-outline-offset-2 ${selected ? 'bg-selected' : 'hover:bg-hover'}`}
                            >
                                {/* 没选中的也占着位置，三项的文字才能对齐 */}
                                <CheckIcon className={`mt-0.5 size-4 shrink-0 text-link ${selected ? '' : 'invisible'}`} />
                                <span>
                                    <span className={`block ${item.mode === 'full-access' ? 'text-bad' : ''}`}>{item.label}</span>
                                    <span className={`mt-0.5 block text-xs ${selected ? 'text-ink-2' : 'text-ink-3'}`}>{item.description}</span>
                                </span>
                            </button>
                        )
                    })}
                    {running && <div className="mt-1 border-t border-line px-2 py-2 text-xs text-ink-3">Takes effect from the next turn. The current turn is not affected.</div>}
                </div>
            )}
        </div>
    )
}
