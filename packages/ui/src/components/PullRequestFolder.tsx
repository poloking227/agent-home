import type { LeaveResult, PullRequestFolder, PullRequestInfo } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { folderName, leavePullRequestBranch, readPullRequestFolder, shortPath } from '../bridge'
import { describeFolder, describeLeft } from '../pulls/pullRequestMerge'
import { CommandOutput } from './CommandOutput'
import { CheckIcon } from './icons'
import { BUTTON, Part, ROW } from './PullRequestPart'
import { TONE } from './PullRequestStatus'

/**
 * 这台电脑上停在这个 PR 的分支上的文件夹，没有时是 null。用户随时会在终端里提交、换分支，所以切回窗口时重新读。
 * @param wanted 不用看的时候是 false
 * @param watch 变了就要重新读，比如 bot 做完了一轮
 */
export function usePullRequestFolder(projectId: string, { key, state, head }: PullRequestInfo, wanted: boolean, watch: string) {
    const [folder, setFolder] = useState<PullRequestFolder | null>(null)
    const readingRef = useRef(0)

    async function reload(): Promise<void> {
        const reading = ++readingRef.current
        const found = wanted
            ? await readPullRequestFolder(projectId, key).catch((error: unknown) => {
                  console.error('[pull-requests] reading the folder failed:', error)
                  return null
              })
            : null
        if (reading === readingRef.current) setFolder(found)
    }

    useEffect(() => {
        const handleFocus = (): void => void reload()
        handleFocus()
        window.addEventListener('focus', handleFocus)
        return () => {
            readingRef.current += 1
            window.removeEventListener('focus', handleFocus)
        }
    }, [projectId, key, state, head, wanted, watch])

    return { folder, reload }
}

type FolderPartProps = {
    projectId: string
    /** 已经合并了的 */
    pr: PullRequestInfo
    folder: PullRequestFolder | null
    onReload: () => Promise<void>
    /** 切过去了，不管更新成了没有 */
    onLeft: (folder: string) => void
}

/** 合并以后，这台电脑上还停在旧分支的文件夹。不自动动它，由用户点 */
export function FolderPart({ projectId, pr, folder, onReload, onLeft }: FolderPartProps) {
    const [working, setWorking] = useState(false)
    /** 点过以后的结果。切过去了以后文件夹就不在旧分支上了，读不到了，所以要自己记着是哪个 */
    const [left, setLeft] = useState<{ folder: string; result: Exclude<LeaveResult, { problem: 'changed' }> } | null>(null)
    const at = left?.folder ?? folder?.folder
    if (at === undefined) return null
    const name = folderName(at)

    async function leave(target: string) {
        setWorking(true)
        const result = await leavePullRequestBranch(projectId, pr.key, target).catch((error: unknown): LeaveResult => {
            console.error('[pull-requests] leaving the branch failed:', error)
            return { ok: false, switched: false, problem: 'failed' }
        })
        const isChanged = !result.ok && result.problem === 'changed'
        // 和看到的不一样了，重新读一次就知道为什么不能切
        if (isChanged) await onReload()
        setLeft(isChanged ? null : { folder: target, result })
        setWorking(false)
        if (result.ok || result.switched) onLeft(target)
    }

    if (working) {
        return (
            <Part
                title="On this computer"
                status={{ text: `Switching ${name} to ${pr.into}`, tone: 'ink-2' }}
                action={
                    <button type="button" disabled className={`ml-auto shrink-0 ${BUTTON}`}>
                        Switch to {pr.into}
                    </button>
                }
            />
        )
    }
    const said = left ? describeLeft(pr, left.result, name) : folder && describeFolder(pr, folder, name, shortPath)
    if (!said) return null
    return (
        <Part
            title="On this computer"
            status={{ text: said.text, tone: said.tone }}
            action={
                said.button && (
                    <button type="button" disabled={!said.button.enabled} onClick={() => void leave(at)} className={`ml-auto max-w-3/5 shrink-0 truncate ${BUTTON}`}>
                        {said.button.text}
                    </button>
                )
            }
        >
            <div role="status" className={`${ROW} ${TONE[said.rowTone]}`}>
                {said.isDone && <CheckIcon className="size-4 shrink-0 text-ok" />}
                <span className="min-w-0 flex-1 wrap-anywhere">
                    {said.row}
                    {said.output !== undefined && <CommandOutput text={said.output} />}
                </span>
            </div>
        </Part>
    )
}
