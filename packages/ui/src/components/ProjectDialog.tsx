import type { Project } from '@agent-home/core'
import { useEffect, useState } from 'react'
import { folderName, pickFolder, saveProject, shortPath } from '../bridge'
import { Dialog, DialogButton } from './Dialog'
import { FolderIcon, PlusIcon, XIcon } from './icons'

type ProjectDialogProps = {
    /** 要修改的项目；没有就是新建 */
    project?: Project
    onSaved: (project: Project) => void
    /** 点了左下角的删除，还没有确认 */
    onDelete: () => void
    onClose: () => void
}

/** 新建项目和项目设置共用的窗口 */
export function ProjectDialog({ project, onSaved, onDelete, onClose }: ProjectDialogProps) {
    const [name, setName] = useState(project?.name ?? '')
    const [folders, setFolders] = useState<string[]>(project?.folders ?? [])
    /** 每个文件夹的问题，和 folders 一一对应，没问题的是 null。整个是 null 表示正在检查 */
    const [problems, setProblems] = useState<(string | null)[] | null>(null)
    const [saveError, setSaveError] = useState<string | null>(null)

    // 文件夹一变就重新检查。检查要问主进程，结果晚一点才到；
    // 如果这期间文件夹又变了，ignore 会让旧的结果作废，否则说明会对不上
    useEffect(() => {
        let ignore = false
        setProblems(null)
        void (window.agentHome?.checkFolders(folders) ?? Promise.resolve(folders.map(() => null))).then((result) => {
            if (!ignore) setProblems(result)
        })
        return () => {
            ignore = true
        }
    }, [folders])

    const canSave = folders.length > 0 && problems !== null && problems.every((problem) => problem === null)

    async function handleAdd() {
        const folder = await pickFolder()
        // 用"在最新的基础上加"的写法：系统面板开着的时候，folders 可能已经变了
        if (folder !== null) setFolders((prev) => [...prev, folder])
    }

    async function handleSave() {
        const result = await saveProject({ id: project?.id, name, folders })
        if (result.ok) onSaved(result.project)
        else setSaveError(result.error)
    }

    return (
        <Dialog title={project ? 'Project settings' : 'New project'} width="max-w-130" onClose={onClose}>
            <label className="mt-4 block text-[13px] text-ink-2">
                Name
                <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={folders[0] ? folderName(folders[0]) : 'Project name'}
                    className="mt-1.5 block w-full rounded-lg border border-line px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-ink/45"
                />
            </label>

            <div className="mt-4 mb-1.5 text-[13px] text-ink-2">Folders</div>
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
                {[...(problems ?? []), saveError].map(
                    (problem, index) =>
                        problem && (
                            <p key={index} className="mt-2 text-[13px] text-bad">
                                {problem}
                            </p>
                        ),
                )}
            </div>
            <button type="button" onClick={() => void handleAdd()} className="mt-1.5 flex h-8 items-center gap-2 rounded-lg px-2.5 text-[13px] text-ink-2 hover:bg-hover">
                <PlusIcon />
                Add folder
            </button>
            <p className="mt-2 text-xs text-ink-3">Commands run in the main folder.{project && ' Changes apply to new sessions.'}</p>

            <div className="mt-5 flex justify-end gap-2">
                {project && (
                    <DialogButton className="mr-auto text-bad" onClick={onDelete}>
                        Delete project
                    </DialogButton>
                )}
                <DialogButton onClick={onClose}>Cancel</DialogButton>
                <DialogButton kind="primary" disabled={!canSave} onClick={() => void handleSave()}>
                    {project ? 'Save' : 'Create project'}
                </DialogButton>
            </div>
        </Dialog>
    )
}
