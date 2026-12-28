import type { PushResult, RepositoryRef, RepositoryState } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { findPullRequest, openPullRequest, pushBranch, readRepository } from '../bridge'
import type { SessionView } from './chatState'
import { needsPullRequest, readAgain, type RepositoryView } from './repositoryView'

/** 切回窗口时重新读，但是不要太频繁 */
const FOCUS_INTERVAL_MS = 3_000

/**
 * 聊天里改过的那些仓库现在的样子，键是仓库的文件夹。
 * 用户随时可能在终端里提交、换分支，没有人会通知我们，所以这几个时候重新读：打开会话、一轮结束、撤销以后、切回窗口、在 App 里提交或推送以后。
 */
export function useRepositories(session: SessionView) {
    const [views, setViews] = useState<ReadonlyMap<string, RepositoryView>>(new Map())
    /** 每个仓库最近一次读。读到一半又重新读的，前一次的结果不要，用后一次的 */
    const readingRef = useRef(new Map<string, Promise<RepositoryState | undefined>>())
    const readAtRef = useRef(0)
    const { projectId, sessionId, items, running } = session
    const changes = items.filter((item) => item.kind === 'changes')
    const folders = [...new Set(changes.map((item) => item.change.folder))]
    /** 变了就要重新读 */
    const key = JSON.stringify([sessionId, running, changes.map((item) => [item.id, item.undone])])

    function change(folder: string, next: Partial<RepositoryView>) {
        setViews((prev) => new Map(prev).set(folder, { ...prev.get(folder), ...next }))
    }

    const refOf = (folder: string): RepositoryRef => ({ projectId, sessionId: sessionId ?? '', folder })

    /** 重新读一个仓库，返回读到的。读不出来时返回 undefined */
    function refresh(folder: string): Promise<RepositoryState | undefined> {
        const reading: Promise<RepositoryState | undefined> = read(folder, () => readingRef.current.get(folder) === reading)
        readingRef.current.set(folder, reading)
        return reading
    }

    async function read(folder: string, isCurrent: () => boolean): Promise<RepositoryState | undefined> {
        try {
            const state = await readRepository(refOf(folder))
            if (!isCurrent()) return readingRef.current.get(folder)
            setViews((prev) => new Map(prev).set(folder, readAgain(prev.get(folder), state)))
            if (needsPullRequest(state)) {
                void findPullRequest(refOf(folder)).then(
                    (pr) => isCurrent() && change(folder, { pr }),
                    (error: unknown) => console.error('[repositories] asking about the pull request failed:', error),
                )
            }
            return state
        } catch (error) {
            console.error('[repositories] reading a repository failed:', error)
            if (!isCurrent()) return readingRef.current.get(folder)
            // 比如文件夹被移走了。卡片照样能看，只是没有提交的按钮
            change(folder, { state: undefined })
            return undefined
        }
    }

    function refreshAll() {
        readAtRef.current = Date.now()
        // 正在干活的时候文件一直在变，等这一轮结束
        if (sessionId !== undefined && !running) for (const folder of folders) void refresh(folder)
    }

    useEffect(refreshAll, [key])

    useEffect(() => {
        const handleFocus = (): void => {
            if (Date.now() - readAtRef.current > FOCUS_INTERVAL_MS) refreshAll()
        }
        window.addEventListener('focus', handleFocus)
        return () => window.removeEventListener('focus', handleFocus)
    }, [key])

    /** 点了 Commit。现在能提交的话返回最新的样子，不能的话写在卡片上 */
    async function prepareCommit(folder: string): Promise<RepositoryState | undefined> {
        change(folder, { blocked: undefined })
        const state = await refresh(folder)
        if (state && !state.blocked) return state
        change(folder, { blocked: state?.blocked ?? 'unreadable' })
        return undefined
    }

    /** 提交好了 */
    async function finishCommit(folder: string): Promise<void> {
        const branch = (await refresh(folder))?.branch
        if (branch !== undefined) change(folder, { done: { did: 'Committed', branch } })
    }

    /** PR 合并以后，切回了目标分支 */
    async function finishSwitch(folder: string): Promise<void> {
        const branch = (await refresh(folder))?.branch
        if (branch !== undefined) change(folder, { done: { did: 'Switched', branch } })
    }

    /** branch 是用户看到的，或者刚提交到的分支。返回推上去了没有 */
    async function push(folder: string, branch: string): Promise<boolean> {
        if (views.get(folder)?.pushing) return false
        change(folder, { pushing: true, problem: undefined, done: undefined })
        const result = await pushBranch(refOf(folder), branch).catch((error: unknown): PushResult => {
            console.error('[repositories] pushing failed:', error)
            return { ok: false, problem: 'failed' }
        })
        // 先读完再去掉"正在推送"，不会先闪一下原来的样子
        await refresh(folder)
        change(folder, { pushing: undefined, ...(result.ok ? { done: { did: 'Pushed', branch } } : { problem: result }) })
        return result.ok
    }

    async function openPage(folder: string): Promise<void> {
        await openPullRequest(refOf(folder)).catch((error: unknown) => console.error('[repositories] opening the page failed:', error))
    }

    return { views, refOf, refresh, prepareCommit, finishCommit, finishSwitch, push, openPage }
}
