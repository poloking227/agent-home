import type { BotIcon } from '@agent-home/core'
import { useRef } from 'react'
import { BotAvatar } from './BotAvatar'
import { BOT_DRAWINGS, BOT_ICON_CHOICES } from './botIcons'
import { usePopupMenu } from './usePopupMenu'

type BotIconPickerProps = {
    icon: BotIcon
    onChange: (icon: BotIcon) => void
}

/** 编辑 bot 的窗口里，名字左边的图标按钮，点开可以换。和名字的输入框一样高 */
export function BotIconPicker({ icon, onChange }: BotIconPickerProps) {
    const { open, setOpen, rootRef } = usePopupMenu()
    const buttonRef = useRef<HTMLButtonElement>(null)

    /** 关掉菜单，焦点还给按钮。不还的话，焦点所在的菜单项没了，键盘就不知道停在哪里 */
    function close() {
        setOpen(false)
        buttonRef.current?.focus()
    }

    return (
        <div
            ref={rootRef}
            className="relative shrink-0"
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || !open) return
                // 菜单开在对话框里：不拦下来的话，按一次 Esc 会连对话框一起关掉，填的内容就丢了
                event.preventDefault()
                close()
            }}
        >
            <button
                ref={buttonRef}
                type="button"
                title="Change icon"
                aria-label={`Change icon, now ${BOT_DRAWINGS[icon].label}`}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className={`flex size-8.5 items-center justify-center rounded-lg border border-line transition-colors duration-150 hover:bg-hover ${open ? 'bg-hover' : ''}`}
            >
                <BotAvatar icon={icon} />
            </button>

            {open && (
                <div role="menu" className="absolute top-full left-0 z-10 mt-1 grid animate-menu-in grid-cols-[repeat(6,40px)] gap-0.5 rounded-xl border border-line bg-page p-1 shadow-[0_8px_24px_#00000018] motion-reduce:animate-none">
                    {BOT_ICON_CHOICES.map((item) => (
                        <button
                            key={item}
                            type="button"
                            role="menuitemradio"
                            aria-checked={item === icon}
                            aria-label={BOT_DRAWINGS[item].label}
                            title={BOT_DRAWINGS[item].label}
                            onClick={() => {
                                onChange(item)
                                close()
                            }}
                            // 别的菜单用勾标出选中的，这里放不下，而只靠底色又看不出来，所以加一圈细边
                            className={`flex h-10 items-center justify-center rounded-lg focus-visible:-outline-offset-2 ${item === icon ? 'bg-selected shadow-[inset_0_0_0_1.5px_var(--color-ink)]' : 'hover:bg-hover'}`}
                        >
                            <BotAvatar icon={item} size="medium" />
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}
