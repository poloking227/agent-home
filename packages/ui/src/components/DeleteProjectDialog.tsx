import type { Project } from '@agent-home/core'
import { useState } from 'react'
import { Dialog, DialogButton } from './Dialog'

type DeleteProjectDialogProps = {
    project: Project
    onDeleted: () => void
    onClose: () => void
}

/** 确认删除项目。删除成功才关掉，失败时在窗口里说明，可以再试 */
export function DeleteProjectDialog({ project, onDeleted, onClose }: DeleteProjectDialogProps) {
    const [state, setState] = useState<'idle' | 'deleting' | 'failed'>('idle')

    async function handleDelete() {
        setState('deleting')
        try {
            await window.agentHome?.deleteProject(project.id)
            onDeleted()
        } catch (error) {
            console.error('[projects] deleting failed:', error)
            setState('failed')
        }
    }

    return (
        <Dialog title={`Delete “${project.name}”?`} width="max-w-100" onClose={() => state !== 'deleting' && onClose()}>
            <p className="mt-1.5 text-ink-2">This removes the project and its chats from Agent Home. It cannot be undone. Your folders are not touched.</p>
            <div role="alert">{state === 'failed' && <p className="mt-2 text-[13px] text-bad">The project could not be deleted. Try again.</p>}</div>
            <div className="mt-5 flex justify-end gap-2">
                <DialogButton disabled={state === 'deleting'} onClick={onClose}>
                    Cancel
                </DialogButton>
                <DialogButton kind="danger" disabled={state === 'deleting'} onClick={() => void handleDelete()}>
                    Delete project
                </DialogButton>
            </div>
        </Dialog>
    )
}
