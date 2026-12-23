import type { Project } from '@agent-home/core'
import { folderName } from '../bridge'
import { CheckIcon, PlusIcon, SettingsIcon, UpDownIcon } from './icons'
import { usePopupMenu } from './usePopupMenu'

type ProjectMenuProps = {
    projects: Project[]
    current: Project
    /** 有会话在等用户处理的项目的 id */
    waiting: Set<string>
    onSelect: (projectId: string) => void
    onSettings: () => void
    onNew: () => void
}

const ITEM = 'flex w-full items-start gap-2 rounded-lg p-2 text-left focus-visible:-outline-offset-2'

/** 侧栏顶部的项目名，点开后切换项目、打开设置或新建 */
export function ProjectMenu({ projects, current, waiting, onSelect, onSettings, onNew }: ProjectMenuProps) {
    const { open, setOpen, rootRef } = usePopupMenu()

    function run(action: () => void) {
        setOpen(false)
        action()
    }

    return (
        <div ref={rootRef} className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left font-medium transition-colors duration-150 hover:bg-hover">
                <span className="min-w-0 flex-1 truncate">{current.name}</span>
                {/* 侧栏只看得到当前项目，别的项目在等用户时，要在这里提醒 */}
                {projects.some((project) => project.id !== current.id && waiting.has(project.id)) && (
                    <span role="img" aria-label="Another project needs you" title="Another project needs you" className="size-[7px] shrink-0 rounded-full bg-warn" />
                )}
                <UpDownIcon className="size-4 shrink-0 text-ink-3" />
            </button>

            {open && (
                <div role="menu" className="absolute top-full left-0 z-10 mt-1 w-70 animate-menu-in rounded-xl border border-line bg-page p-1 shadow-[0_8px_24px_#00000018] motion-reduce:animate-none">
                    <div className="max-h-[50vh] overflow-y-auto">
                        {projects.map((project) => {
                            const selected = project.id === current.id
                            return (
                                <button
                                    key={project.id}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={selected}
                                    onClick={() => run(() => onSelect(project.id))}
                                    className={`${ITEM} ${selected ? 'bg-selected' : 'hover:bg-hover'}`}
                                >
                                    <CheckIcon className={`mt-0.5 size-4 shrink-0 text-link ${selected ? '' : 'invisible'}`} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate">{project.name}</span>
                                        <span className={`mt-0.5 block truncate text-xs ${selected ? 'text-ink-2' : 'text-ink-3'}`}>{project.folders.map(folderName).join(', ')}</span>
                                    </span>
                                    {waiting.has(project.id) && <span className="mt-0.5 shrink-0 text-xs text-warn">Needs you</span>}
                                </button>
                            )
                        })}
                    </div>
                    <div className="my-1 border-t border-line" />
                    <button type="button" role="menuitem" onClick={() => run(onSettings)} className={`${ITEM} hover:bg-hover`}>
                        <SettingsIcon className="mt-0.5 size-4 shrink-0 text-ink-3" />
                        Project settings
                    </button>
                    <button type="button" role="menuitem" onClick={() => run(onNew)} className={`${ITEM} hover:bg-hover`}>
                        <PlusIcon className="mt-0.5 size-4 shrink-0 text-ink-3" />
                        New project
                    </button>
                </div>
            )}
        </div>
    )
}
