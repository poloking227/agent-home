import type { MergeDraft, MergeResult, ProjectPullRequests, PullRequestTarget } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { mergePullRequest, readPullRequests, refreshPullRequests } from '../bridge'
import type { MergeProgress } from './pullRequestMerge'
import { isChecking, listOpen, pullsOfChat } from './pullRequestView'

/** 正看着的时候，每隔这么久重新读一次 */
const WATCH_INTERVAL_MS = 30_000
/** 切回窗口时重新读，但是不要太频繁。列表要读很久，也更费额度，停在那个页面上时也只是每两分钟读一次 */
const LIST_INTERVAL_MS = 60_000
const LIST_WATCH_MS = 120_000
const CHAT_INTERVAL_MS = 10_000
/** 刚推送完，GitHub 过几秒才开始跑检查，所以过一会儿再读两次 */
const AFTER_PUSH_MS = [0, 6_000, 20_000]
/** 有没有冲突要 GitHub 现算，第一次问常常还没有结果 */
const CONFLICT_DELAY_MS = 4_000

type Watching = {
    /** 正在看的会话，SessionView.sessionId */
    chat?: string
    /** 这个会话正在干活。做完以后可能多了 PR */
    running: boolean
    /** 会话右边那一栏开着 */
    chatOpen: boolean
    /** 停在 Pull requests 页面 */
    page: boolean
    /** 在那个页面上点开的是哪一个 */
    opened?: string
}

/**
 * 一个项目的 PR。整个 App 用一份：侧栏上的数、列表和会话里的都从这里来。
 * 先用上次读到的，再在后台读新的。没有人会通知我们 GitHub 上变了，所以打开项目、一轮结束、推送以后、切回窗口时重新读，正看着的每半分钟读一次。
 *
 * @param project 现在的项目。folders 变了要重新读，仓库可能不一样了
 */
export function usePullRequests(project: { id: string; folders: string[] } | undefined, watching: Watching) {
    const [data, setData] = useState<ProjectPullRequests>()
    /** 用户等着看结果的有几次。后台自己更新的不算，免得一直闪 */
    const [busy, setBusy] = useState(0)
    /** 正在合并的，和没合成的，键见 mergeId。放在这里，换了项目也不清掉：关掉窗口、去了别的地方，也要接着等结果 */
    const [merges, setMerges] = useState<ReadonlyMap<string, MergeProgress>>(new Map())
    const projectId = project?.id
    const { chat, running, chatOpen, page, opened } = watching
    /** 定时器和等了几秒以后的代码要用最新的 */
    const latest = useRef({ projectId, data, watching })
    latest.current = { projectId, data, watching }
    /** 换了项目，或者换了它的文件夹，就加一。之前问的还没回来的，结果不要 */
    const generationRef = useRef(0)
    const listedRef = useRef(0)
    const chatRef = useRef(0)

    async function refresh(target: PullRequestTarget, shown = false): Promise<void> {
        const id = latest.current.projectId
        if (id === undefined) return
        const generation = generationRef.current
        const isCurrent = (): boolean => generationRef.current === generation
        if (target.list) listedRef.current = Date.now()
        if (target.chat !== undefined) chatRef.current = Date.now()
        if (shown) setBusy((count) => count + 1)
        try {
            const next = await refreshPullRequests(id, target)
            if (isCurrent()) setData(next)
        } catch (error) {
            console.error('[pull-requests] refreshing failed:', error)
        } finally {
            if (shown && isCurrent()) setBusy((count) => count - 1)
        }
    }

    /** 点开着的也要一起问：已经合并了的不在列表里，不说要它的话，主进程会把它忘掉，右边那一栏就突然没有了 */
    const refreshList = ({ opened }: Watching): Promise<void> => refresh({ list: true, ...(opened !== undefined && { keys: [opened] }) })

    const folders = project?.folders.join('\n')
    useEffect(() => {
        generationRef.current += 1
        setData(undefined)
        setBusy(0)
        if (projectId === undefined) return
        let ignore = false
        void readPullRequests(projectId)
            .then((saved) => {
                if (ignore) return
                setData((current) => current ?? saved)
                if (saved.onGithub) void refresh({ list: true }, true)
            })
            .catch((error: unknown) => console.error('[pull-requests] reading failed:', error))
        return () => {
            ignore = true
        }
    }, [projectId, folders])

    // 打开了会话、一轮做完了，或者点开了右边那一栏。会话没有做过什么分支的话，主进程不会去问 GitHub
    useEffect(() => {
        if (chat !== undefined && (!running || chatOpen)) void refresh({ chat }, chatOpen)
    }, [chat, running, chatOpen])
    useEffect(() => {
        if (opened !== undefined) void refresh({ keys: [opened] }, true)
    }, [opened])
    useEffect(() => {
        // 不看 onGithub：文件夹可能刚连上 GitHub。没有连的话，主进程不会去问
        if (page && Date.now() - listedRef.current > CHAT_INTERVAL_MS) void refresh({ list: true }, true)
    }, [page])
    // 以前存的没有记合并进去的是哪个提交，要用它看旧分支能不能删。合并了的平时不再问，所以打开时补一次
    const incomplete = data && chat !== undefined && chatOpen ? pullsOfChat(data, chat).filter(({ pr }) => pr.state === 'merged' && pr.head === undefined).map(({ pr }) => pr.key).join('\n') : ''
    useEffect(() => {
        if (incomplete !== '') void refresh({ keys: incomplete.split('\n') })
    }, [incomplete])

    useEffect(() => {
        const handleFocus = (): void => {
            const { data, watching } = latest.current
            if (data?.onGithub && Date.now() - listedRef.current > LIST_INTERVAL_MS) void refreshList(watching)
            if (watching.chat !== undefined && !watching.running && Date.now() - chatRef.current > CHAT_INTERVAL_MS) void refresh({ chat: watching.chat })
        }
        const timer = setInterval(() => {
            const { data, watching } = latest.current
            if (!data || document.visibilityState !== 'visible') return
            const pulls = pullsOfChat(data, watching.chat).map(({ pr }) => pr)
            if (watching.chat !== undefined && (watching.chatOpen || pulls.some(isChecking))) void refresh({ chat: watching.chat })
            if (!watching.page) return
            const keys = [...new Set([...listOpen(data).mine.filter(isChecking).map(({ key }) => key), ...(watching.opened === undefined ? [] : [watching.opened])])]
            // 别人可能新开了
            if (Date.now() - listedRef.current > LIST_WATCH_MS) void refresh({ list: true, keys })
            else if (keys.length > 0) void refresh({ keys })
        }, WATCH_INTERVAL_MS)
        window.addEventListener('focus', handleFocus)
        return () => {
            clearInterval(timer)
            window.removeEventListener('focus', handleFocus)
        }
    }, [])

    /** 自己开的、和正看着的里面，还不知道有没有冲突的。每个只多问一次 */
    const unsure = data ? [...listOpen(data).mine, ...pullsOfChat(data, chat).map(({ pr }) => pr), ...data.items.filter(({ key }) => key === opened)].filter((pr) => !pr.state && pr.conflict === undefined).map(({ key, updatedAt }) => `${key} ${updatedAt}`) : []
    const askedRef = useRef(new Set<string>())
    const unsureKey = [...new Set(unsure)].filter((item) => !askedRef.current.has(item)).join('\n')
    useEffect(() => {
        if (unsureKey === '') return
        const timer = setTimeout(() => {
            const items = unsureKey.split('\n')
            for (const item of items) askedRef.current.add(item)
            void refresh({ keys: items.map((item) => item.slice(0, item.lastIndexOf(' '))) })
        }, CONFLICT_DELAY_MS)
        return () => clearTimeout(timer)
    }, [unsureKey])

    /** 刚推送完，或者刚开好 PR */
    function refreshAfterPush(sessionId: string) {
        const generation = generationRef.current
        for (const delay of AFTER_PUSH_MS) setTimeout(() => {
            if (generationRef.current === generation) void refresh({ chat: sessionId })
        }, delay)
    }

    const mergeId = (id: string, key: string): string => `${id}\n${key}`

    /** 合并一个，或者看上次合了没有。返回结果，没合成的原因也在 progressOf 里 */
    async function merge(draft: MergeDraft): Promise<MergeResult> {
        const id = latest.current.projectId
        const unsure: MergeResult = { ok: false, problem: 'unsure' }
        if (id === undefined) return unsure
        const generation = generationRef.current
        const set = (progress: MergeProgress): void => setMerges((prev) => new Map(prev).set(mergeId(id, draft.key), { draft, ...progress }))
        const settle = (result: MergeResult): MergeResult => {
            set(result.ok ? { ...(result.kept && { kept: true }) } : { failure: { ...result, at: Date.now() } })
            return result
        }
        set({ doing: draft.check ? 'check' : 'merge' })
        try {
            const { result, pulls } = await mergePullRequest(id, draft)
            if (generationRef.current === generation) setData(pulls)
            return settle(result)
        } catch (error) {
            console.error('[pull-requests] merging failed:', error)
            return settle(unsure)
        }
    }

    const progressOf = (key: string): MergeProgress => merges.get(mergeId(projectId ?? '', key)) ?? {}

    // 上次说不准的，后来自己读到已经合并了：接着做完，删分支、告诉 bot。和用户点 Check again 一样。
    // 每次读到只问一次：这时又连不上的话，等下次读到再问，不能一直问下去
    const finishedRef = useRef(new Set<string>())
    const landed = (data?.items ?? []).filter(({ key, state }) => state === 'merged' && progressOf(key).failure?.problem === 'unsure' && !progressOf(key).doing).map(({ key, readAt }) => `${key} ${readAt}`).join('\n')
    useEffect(() => {
        for (const item of landed === '' ? [] : landed.split('\n')) {
            const { draft } = progressOf(item.slice(0, item.lastIndexOf(' ')))
            if (!draft || finishedRef.current.has(item)) continue
            finishedRef.current.add(item)
            void merge({ ...draft, check: true })
        }
    }, [landed])

    /** 用户看到没合成的原因了，不用再写着。说不准合了没有的要一直写着，直到问清楚 */
    function forgetFailure(key: string) {
        const { failure, doing } = progressOf(key)
        if (failure && failure.problem !== 'unsure' && !doing) setMerges((prev) => new Map(prev).set(mergeId(projectId ?? '', key), {}))
    }

    return { data, busy: busy > 0, refresh, refreshAfterPush, progressOf, merge, forgetFailure }
}

export type PullRequests = ReturnType<typeof usePullRequests>
