import type { LeaveResult, PullRequestFolder, PullRequestInfo } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { folderName, leavePullRequestBranch, readPullRequestFolder, shortPath } from '../bridge'
import { describeFolder, describeLeft } from '../pulls/pullRequestMerge'
import { CommandOutput } from './CommandOutput'
import { CheckIcon } from './icons'
import { BUTTON, Part, ROW } from './PullRequestPart'
import { TONE } from './PullRequestStatus'

/** 这台电脑上有这个 PR 的分支的文件夹 */
type LocalFolder = {
    /** 头一次还没读完时是 reading。没读出来是 failed，不能当成没有 */
    status: 'reading' | 'ready' | 'failed'
    folder: PullRequestFolder | null
    /** 读过几次，用来看是不是之后又读过 */
    count: number
    reload: () => Promise<void>
}

const NOTHING = { status: 'ready' as const, folder: null, count: 0 }

/**
 * 用户随时会在终端里提交、换分支，所以切回窗口时重新读。
 * @param wanted 不用看的时候是 false
 * @param watch 变了就要重新读，比如 bot 做完了一轮
 */
export function usePullRequestFolder(projectId: string, { key, state, head }: PullRequestInfo, wanted: boolean, watch: string): LocalFolder {
    /** 是哪一个的。换了 PR 以后，以前读到的不算 */
    const id = JSON.stringify([projectId, key, state])
    const [read, setRead] = useState<Omit<LocalFolder, 'reload'> & { id: string }>({ id: '', ...NOTHING })
    const readingRef = useRef(0)

    async function reload(): Promise<void> {
        if (!wanted) return
        const reading = ++readingRef.current
        const found = await readPullRequestFolder(projectId, key).then(
            (folder) => ({ status: 'ready' as const, folder }),
            (error: unknown) => {
                console.error('[pull-requests] reading the folder failed:', error)
                return { status: 'failed' as const, folder: null }
            },
        )
        if (reading === readingRef.current) setRead((prev) => ({ id, ...found, count: prev.count + 1 }))
    }

    useEffect(() => {
        const handleFocus = (): void => void reload()
        handleFocus()
        window.addEventListener('focus', handleFocus)
        return () => {
            readingRef.current += 1
            window.removeEventListener('focus', handleFocus)
        }
    }, [id, head, wanted, watch])

    if (!wanted) return { ...NOTHING, reload }
    return read.id === id ? { ...read, reload } : { status: 'reading', folder: null, count: read.count, reload }
}

type FolderPartProps = {
    projectId: string
    /** 已经合并了的 */
    pr: PullRequestInfo
    local: LocalFolder
    /** 切过去了，不管更新成了没有 */
    onLeft: (folder: string) => void
}

/** 合并以后，这台电脑上还停在旧分支的文件夹。不自动动它，由用户点 */
export function FolderPart({ projectId, pr, local, onLeft }: FolderPartProps) {
    /** 正在切换哪个文件夹。切过去了以后它就不在旧分支上了，读不到了，所以要自己记着 */
    const [working, setWorking] = useState<string | null>(null)
    /** 点过以后的结果。count 是当时读过几次 */
    const [left, setLeft] = useState<{ folder: string; result: Exclude<LeaveResult, { problem: 'changed' }>; count: number } | null>(null)
    /** 切换要几分钟时，中间可能又读过几次 */
    const countRef = useRef(local.count)
    countRef.current = local.count
    // 只是有这个分支、停在别处的，没有什么要切的
    const folder = local.folder?.away ? null : local.folder
    // 之后又读到文件夹停在旧分支上，比如用户在终端里切回来了，上次的结果就不算了
    const shown = left && (!folder || local.count === left.count) ? left : null
    const at = working ?? shown?.folder ?? folder?.folder
    if (at === undefined) return null
    const name = folderName(at)

    async function leave(target: string) {
        setWorking(target)
        const result = await leavePullRequestBranch(projectId, pr.key, target).catch((error: unknown): LeaveResult => {
            console.error('[pull-requests] leaving the branch failed:', error)
            return { ok: false, switched: false, problem: 'failed' }
        })
        const isChanged = !result.ok && result.problem === 'changed'
        // 和看到的不一样了，重新读一次就知道为什么不能切
        if (isChanged) await local.reload()
        setLeft(isChanged ? null : { folder: target, result, count: countRef.current })
        setWorking(null)
        if (result.ok || result.switched) onLeft(target)
    }

    if (working !== null) {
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
    const said = shown ? describeLeft(pr, shown.result, name) : folder && describeFolder(pr, folder, name, shortPath)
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
