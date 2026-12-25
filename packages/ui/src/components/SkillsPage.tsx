import type { ProjectSkills, SaveSkillsResult } from '@agent-home/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { listSkills, saveSkills } from '../bridge'
import { chosenSkills } from '../skills/skillList'
import { EmptyState } from './EmptyState'
import { PlusIcon, XIcon } from './icons'
import { SkillPicker } from './SkillPicker'

type SkillsPageProps = {
    projectId: string
    projectName: string
}

/** 项目能用的 skill：从这台电脑上选用的，和项目的文件夹自带的。Bot 只知道这里有的 */
export function SkillsPage({ projectId, projectName }: SkillsPageProps) {
    /** null 表示还没读完，通常只有几十毫秒，这时什么都不显示 */
    const [skills, setSkills] = useState<ProjectSkills | null>(null)
    const [loadFailed, setLoadFailed] = useState(false)
    const [picking, setPicking] = useState(false)
    const [removeFailed, setRemoveFailed] = useState(false)
    /** 正在移除，或者正在为选择窗口重新找，这时不能再做另一件：每次都是把整份名单存一遍，拿着旧名单的后存，会把前一次的盖掉 */
    const busyRef = useRef(false)
    /** Choose skills 按钮。列表下面和空页面上各有一个，不会同时出现 */
    const chooseRef = useRef<HTMLButtonElement>(null)
    /** 下次画面更新后，把焦点放到 Choose skills 上 */
    const focusChooseRef = useRef(false)

    // 开发模式下 React 会故意执行两遍，ignore 让第一遍的结果作废
    useEffect(() => {
        let ignore = false
        void load(() => !ignore)
        return () => {
            ignore = true
        }
    }, [])

    /** 每次都重新找：用户可能刚装了新的。返回有没有读出来 */
    async function load(isCurrent: () => boolean = () => true): Promise<boolean> {
        try {
            const loaded = await listSkills(projectId)
            if (!isCurrent()) return false
            setSkills(loaded)
            setLoadFailed(false)
            return true
        } catch (error) {
            console.error('[skills] loading failed:', error)
            if (isCurrent()) setLoadFailed(true)
            return false
        }
    }

    // 移除或选好以后，原来有焦点的那个按钮可能没了，要等画面换好再放，所以放在这里
    useLayoutEffect(() => {
        if (!focusChooseRef.current || picking || !chooseRef.current) return
        focusChooseRef.current = false
        chooseRef.current.focus()
    })

    async function choose() {
        if (busyRef.current) return
        busyRef.current = true
        setRemoveFailed(false)
        if (await load()) setPicking(true)
        busyRef.current = false
    }

    function closePicker(chosen?: string[]) {
        if (chosen) setSkills((prev) => prev && { ...prev, chosen })
        focusChooseRef.current = true
        setPicking(false)
    }

    /** 只是从项目里去掉，不动这台电脑上的，所以不用确认 */
    async function remove(name: string) {
        if (!skills || busyRef.current) return
        busyRef.current = true
        const result = await saveSkills(projectId, skills.chosen.filter((item) => item !== name)).catch((error: unknown): SaveSkillsResult => ({ ok: false, error: String(error) }))
        busyRef.current = false
        setRemoveFailed(!result.ok)
        if (!result.ok) {
            console.error('[skills] removing failed:', result.error)
            return
        }
        setSkills((prev) => prev && { ...prev, chosen: result.chosen })
        focusChooseRef.current = true
    }

    const chosen = skills ? chosenSkills(skills) : []

    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-line px-6 [-webkit-app-region:drag]">
                <span className="font-medium">Skills</span>
                <span className="min-w-0 truncate text-ink-3">{projectName}</span>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {loadFailed ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="Skills could not be loaded" action="Try again" onAction={() => void load()}>
                            They are still on this computer. Check that you can open the .agent-home folder and the folders with skills in your home folder. Until then, new chats start without skills.
                        </EmptyState>
                    </div>
                ) : skills && chosen.length === 0 && skills.fromFolders.length === 0 ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="No skills yet" action="Choose skills" onAction={() => void choose()} actionRef={chooseRef}>
                            A skill tells a bot how to do one kind of task, step by step. Choose from the ones on this computer. Bots in this project are told only about those.
                        </EmptyState>
                    </div>
                ) : (
                    skills && (
                        <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                            <p className="text-ink-2">
                                Steps for certain kinds of tasks, for every bot in this project. Bots see the names and descriptions, and open a skill when a task needs it. They are not told about other skills
                                on this computer. Existing chats get changes with your next message.
                            </p>
                            {chosen.length > 0 && (
                                <div className={LIST}>
                                    {chosen.map(({ name, skill }) => (
                                        <SkillRow key={name} name={name} from={skill?.from} description={skill?.description} onRemove={() => void remove(name)} />
                                    ))}
                                </div>
                            )}
                            <div className="-mt-3">
                                {removeFailed && (
                                    <p role="alert" className="mx-3.5 mb-1 text-control text-bad">
                                        This skill could not be removed. Try again.
                                    </p>
                                )}
                                <button ref={chooseRef} type="button" onClick={() => void choose()} className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-control text-ink-2 hover:bg-hover">
                                    <PlusIcon />
                                    Choose skills
                                </button>
                            </div>
                            {skills.fromFolders.length > 0 && (
                                <div className="flex flex-col gap-2">
                                    <p className="px-3.5 text-xs text-ink-3">From this project’s folders. Always included.</p>
                                    <div className={LIST}>
                                        {skills.fromFolders.map(({ name, from, description }) => (
                                            <SkillRow key={name} name={name} from={from} description={description} />
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    )
                )}
            </div>
            {picking && skills && <SkillPicker projectId={projectId} skills={skills} onSaved={closePicker} onClose={() => closePicker()} />}
        </main>
    )
}

const LIST = 'overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t'

type SkillRowProps = {
    name: string
    /** 在哪个目录，或者来自哪个文件夹。找不到了的没有 */
    from?: string
    /** 没有就是这台电脑上找不到了 */
    description?: string
    /** 没有就不能在这里移除，也就没有按钮 */
    onRemove?: () => void
}

/** 一个 skill。平时右边写着在哪里，鼠标移上来或者用键盘切过来时换成移除按钮 */
function SkillRow({ name, from, description, onRemove }: SkillRowProps) {
    return (
        <div className="group relative px-3.5 py-2.5">
            <div className="flex items-baseline gap-4">
                <span title={name} className="min-w-0 flex-1 truncate select-text">
                    {name}
                </span>
                {/* 只是看不见，仍占着位置，否则名字会变长 */}
                <span title={from} className={`max-w-1/2 min-w-19 shrink-0 truncate text-right text-xs text-ink-3 ${onRemove ? 'group-focus-within:invisible group-hover:invisible' : ''}`}>
                    {from}
                </span>
            </div>
            <p title={description} className={`mt-0.5 line-clamp-2 text-control wrap-anywhere ${description === undefined ? 'text-bad' : 'text-ink-3'}`}>
                {description ?? 'Not found on this computer, so bots cannot use it. Install it again, or remove it from the list.'}
            </p>
            {onRemove && (
                <button
                    type="button"
                    title="Remove from project"
                    aria-label={`Remove skill: ${name}`}
                    onClick={onRemove}
                    className="pointer-events-none absolute top-2 right-2.5 flex size-6 items-center justify-center rounded-md text-ink-3 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-hover"
                >
                    <XIcon className="size-3.5" />
                </button>
            )}
        </div>
    )
}
