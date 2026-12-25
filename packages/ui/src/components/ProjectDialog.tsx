import type { Project, SaveProjectResult } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { folderName, hasSharedContent, listProjects, pickFolder, saveProject, shortPath } from '../bridge'
import { Dialog, DialogButton } from './Dialog'
import { CheckIcon, FolderIcon, PlusIcon, XIcon } from './icons'

type ProjectDialogProps = {
    /** 要修改的项目；没有就是新建 */
    project?: Project
    /** sharingChanged 是有没有共享和保存之前不一样了。和打开窗口时的 project 比不出来，见下面的 sharing */
    onSaved: (project: Project, sharingChanged: boolean) => void
    /** 点了左下角的删除，还没有确认。新建时没有 */
    onDelete?: () => void
    onClose: () => void
}

/** 新建项目和项目设置共用的窗口 */
export function ProjectDialog({ project, onSaved, onDelete, onClose }: ProjectDialogProps) {
    const [name, setName] = useState(project?.name ?? '')
    const [folders, setFolders] = useState<string[]>(project?.folders ?? [])
    /** 每个文件夹的问题，和 folders 一一对应，没问题的是 null。整个是 null 表示正在检查 */
    const [problems, setProblems] = useState<(string | null)[] | null>(null)
    /** 用户点过的勾，没点过是 undefined */
    const [chosen, setChosen] = useState<boolean>()
    /**
     * 问来的，决定先不先勾上。folder 是问的哪个文件夹，和现在的主文件夹不一样就是旧的，不能用。
     * found 是里面有没有团队的内容；was 是项目现在有没有共享，新建时是 false
     */
    const [sharing, setSharing] = useState<{ folder: string; found: boolean; was: boolean }>()
    /** 选文件夹或保存时出的错，和某个文件夹本身的问题无关 */
    const [failure, setFailure] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    /** 和 saving 一样，但立刻生效。saving 要等下次渲染才变，两次点击挨得很近时拦不住第二次 */
    const savingRef = useRef(false)

    // 文件夹一变就重新检查。检查要问主进程，结果晚一点才到；
    // 如果这期间文件夹又变了，ignore 会让旧的结果作废，否则说明会对不上
    useEffect(() => {
        let ignore = false
        setProblems(null)
        const noProblems = folders.map(() => null)
        void (window.agentHome?.checkFolders(folders) ?? Promise.resolve(noProblems))
            .catch((error: unknown) => {
                // 检查本身失败时不拦着用户，保存时主进程还会再检查一遍
                console.error('[projects] checking folders failed:', error)
                return noProblems
            })
            .then((result) => {
                if (!ignore) setProblems(result)
            })
        return () => {
            ignore = true
        }
    }, [folders])

    const main = folders[0]

    // 主文件夹一变就重新问，旧的结果作废，和上面一样。
    // 项目有没有共享也重新问，不用 project 里的：App 开着的时候，用户可能刚拉到队友共享的内容，已经自动用上了
    useEffect(() => {
        if (main === undefined) return
        let ignore = false
        const asked = Promise.all([hasSharedContent(main), project && listProjects()])
        void asked
            .then(([found, projects]) => ({ folder: main, found, was: projects?.find(({ id }) => id === project?.id)?.shared ?? project?.shared ?? false }))
            .catch((error: unknown) => {
                // 和检查文件夹一样，问不出来时不拦着用户
                console.error('[projects] checking for shared content failed:', error)
                return { folder: main, found: false, was: project?.shared ?? false }
            })
            .then((result) => {
                if (!ignore) setSharing(result)
            })
        return () => {
            ignore = true
        }
    }, [main])

    /** 是 undefined 表示正在问 */
    const known = sharing?.folder === main ? sharing : undefined
    const was = known?.was ?? project?.shared ?? false
    /** 新建，或者换过主文件夹的，里面已经有团队的内容就先勾上；没换过的，项目现在是什么就是什么 */
    const shared = chosen ?? (was || (main !== project?.folders[0] && known?.found === true))
    const canSave = !saving && folders.length > 0 && problems !== null && problems.every((problem) => problem === null) && (chosen !== undefined || known !== undefined)

    async function handleAdd() {
        setFailure(null)
        try {
            const folder = await pickFolder()
            // 用"在最新的基础上加"的写法：系统面板开着的时候，folders 可能已经变了
            if (folder !== null) setFolders((prev) => [...prev, folder])
        } catch (error) {
            console.error('[projects] picking a folder failed:', error)
            setFailure('The folder picker could not be opened. Try again.')
        }
    }

    async function handleSave() {
        // 保存期间不能再点，窗口也不能关：连点会建出好几个项目
        if (savingRef.current) return
        savingRef.current = true
        setFailure(null)
        setSaving(true)
        // 没点过勾就不给，保持原来的设定，见 ProjectDraft.shared。换了主文件夹的例外：显示着勾上的话，在新的文件夹里也要算数
        const isMoved = project !== undefined && main !== project.folders[0]
        const result = await saveProject({ id: project?.id, name, folders, shared: chosen ?? (isMoved && shared ? true : undefined) }).catch((error: unknown): SaveProjectResult => {
            console.error('[projects] saving failed:', error)
            return { ok: false, error: 'The project could not be saved. Try again.' }
        })
        if (result.ok) {
            onSaved(result.project, result.project.shared !== was)
        } else {
            savingRef.current = false
            setSaving(false)
            setFailure(result.error)
        }
    }

    return (
        <Dialog title={project ? 'Project settings' : 'New project'} width="max-w-130" onClose={() => !saving && onClose()}>
            <label className="mt-4 block text-control text-ink-2">
                Name
                <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={folders[0] ? folderName(folders[0]) : 'Project name'}
                    className="mt-1.5 block w-full rounded-lg border border-line px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-ink/45"
                />
            </label>

            <div className="mt-4 mb-1.5 text-control text-ink-2">Folders</div>
            {folders.length > 0 && (
                <div className="rounded-xl border border-line">
                    {folders.map((folder, index) => (
                        // 同一个文件夹可能被加了两次，只用路径当 key 会重复
                        <div key={`${index}:${folder}`} className="flex items-center gap-2.5 border-line py-2 pr-2.5 pl-3 not-first:border-t">
                            <FolderIcon className={`size-4 shrink-0 ${problems?.[index] ? 'text-bad' : 'text-ink-3'}`} />
                            <div className="min-w-0 flex-1" title={folder}>
                                <div className={`truncate ${problems?.[index] ? 'text-bad' : ''}`}>{folderName(folder)}</div>
                                <div className="truncate font-mono text-xs text-ink-3">{shortPath(folder)}</div>
                            </div>
                            {index === 0 ? (
                                <span className="px-2 text-xs text-ink-3">Main folder</span>
                            ) : (
                                <button type="button" onClick={() => setFolders([folder, ...folders.filter((_, i) => i !== index)])} className="rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover">
                                    Make main
                                </button>
                            )}
                            <button
                                type="button"
                                title={`Remove ${folderName(folder)}`}
                                onClick={() => setFolders(folders.filter((_, i) => i !== index))}
                                className="flex size-6 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-hover"
                            >
                                <XIcon className="size-3.5" />
                            </button>
                        </div>
                    ))}
                </div>
            )}
            <div role="alert">
                {[...(problems ?? []), failure].map(
                    (problem, index) =>
                        problem && (
                            <p key={index} className="mt-2 text-control text-bad">
                                {problem}
                            </p>
                        ),
                )}
            </div>
            <button type="button" onClick={() => void handleAdd()} className="mt-1.5 flex h-8 items-center gap-2 rounded-lg px-2.5 text-control text-ink-2 hover:bg-hover">
                <PlusIcon />
                Add folder
            </button>
            <p className="mt-2 text-xs text-ink-3">Commands run in the main folder.{project && ' Changes apply to new chats.'}</p>
            {main !== undefined && (
                <button
                    type="button"
                    role="checkbox"
                    aria-checked={shared}
                    // 存的是点保存那时的，之后再点不会存
                    disabled={saving}
                    onClick={() => setChosen(!shared)}
                    className="mt-4 flex w-full items-start gap-2.5 text-left"
                >
                    <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border ${shared ? 'border-transparent bg-link text-page' : 'border-ink/45'}`}>
                        {shared && <CheckIcon className="size-3 stroke-2" />}
                    </span>
                    <span className="min-w-0 flex-1 wrap-anywhere">
                        Share memory and docs with the team
                        <span className="mt-0.5 block text-xs text-ink-3">{describeSharing(shared, known?.found ?? false, main, was ? project?.folders[0] : undefined)}</span>
                    </span>
                </button>
            )}

            <div className="mt-5 flex justify-end gap-2">
                {onDelete && (
                    <DialogButton className="mr-auto text-bad" disabled={saving} onClick={onDelete}>
                        Delete project
                    </DialogButton>
                )}
                <DialogButton disabled={saving} onClick={onClose}>Cancel</DialogButton>
                <DialogButton kind="primary" disabled={!canSave} onClick={() => void handleSave()}>
                    {project ? 'Save' : 'Create project'}
                </DialogButton>
            </div>
        </Dialog>
    )
}

/** 勾下面的说明。found 是主文件夹 main 里已经有团队的内容，sharedIn 是项目原来就共享着的话，团队的内容在哪个文件夹里 */
function describeSharing(shared: boolean, found: boolean, main: string, sharedIn: string | undefined): string {
    // 本来就共享着的，只写放在哪里
    if (shared && found && sharedIn !== main) return `${folderName(main)} already has shared memory or docs. Bots in this project use them too.`
    if (shared) return `They are saved in ${folderName(main)}/.agents/agent-home, so people who work on it get them with the code. You choose what to share.`
    // 换过主文件夹，新的里面又没有的话，团队的内容还在原来那个文件夹里
    const left = found ? main : sharedIn
    return left === undefined ? 'Memory and docs stay on this computer.' : `What is shared stays in ${folderName(left)} for everyone else, but bots in this project do not use it.`
}
