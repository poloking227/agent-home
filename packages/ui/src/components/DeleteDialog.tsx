import { useState, type ReactNode } from 'react'
import { Dialog, DialogButton } from './Dialog'

type DeleteDialogProps = {
    /** 要删的是哪一种，写在按钮和失败的说明里 */
    kind: 'project' | 'bot' | 'chat' | 'doc'
    /** 按钮上的字，不写就是 Delete 加上 kind */
    action?: string
    title: string
    /** 说明会删掉什么 */
    children: ReactNode
    /** 补充说明，字小一些，可以没有 */
    note?: string
    /** 没删成时的说明，不写就只说没删成，可以再试 */
    problem?: string
    /** 真正执行删除，失败时要抛出错误 */
    onDelete: () => Promise<void> | undefined
    onDeleted: () => void
    onClose: () => void
}

/** 删除前的确认窗口。删除成功才关掉，失败时在窗口里说明，可以再试 */
export function DeleteDialog({ kind, action, title, children, note, problem, onDelete, onDeleted, onClose }: DeleteDialogProps) {
    const [state, setState] = useState<'idle' | 'deleting' | 'failed'>('idle')

    async function handleDelete() {
        setState('deleting')
        try {
            await onDelete()
            onDeleted()
        } catch (error) {
            console.error(`[delete] deleting the ${kind} failed:`, error)
            setState('failed')
        }
    }

    return (
        <Dialog title={title} width="max-w-100" onClose={() => state !== 'deleting' && onClose()}>
            <p className="mt-1.5 wrap-anywhere text-ink-2">{children}</p>
            {note && <p className="mt-2 text-xs text-ink-3">{note}</p>}
            <div role="alert">{state === 'failed' && <p className="mt-2 text-control text-bad">{problem ?? `The ${kind} could not be deleted. Try again.`}</p>}</div>
            <div className="mt-5 flex justify-end gap-2">
                <DialogButton disabled={state === 'deleting'} onClick={onClose}>
                    Cancel
                </DialogButton>
                <DialogButton kind="danger" disabled={state === 'deleting'} onClick={() => void handleDelete()}>
                    {action ?? `Delete ${kind}`}
                </DialogButton>
            </div>
        </Dialog>
    )
}
