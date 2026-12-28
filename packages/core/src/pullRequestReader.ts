import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { findPullRequestOf, type BranchWork } from './branchWork.ts'
import { findBranchUses, GithubError, listOpenPullRequests, readPullRequests, type BranchUses, type RunGh, type Wanted } from './githubPullRequests.ts'
import { findRepositories, inBatches, type Repository } from './gitSnapshot.ts'
import type { ProjectStore } from './projectStore.ts'
import { githubRepository } from './pullRequest.ts'
import { pullRequestKey, type ChatPullRequest, type HiddenRepository, type MergeBlock, type ProjectPullRequests, type PullRequestInfo, type PullRequestTarget } from './pullRequests.ts'
import { siteName } from './remote.ts'
import { readBranch, SHARED_BRANCHES } from './repositoryState.ts'
import type { SessionStore } from './sessionStore.ts'
import { isNotFound, writeJson } from './storage.ts'

/**
 * 一个项目里的 PR：向 GitHub 问，和会话对上，存一份。
 * 大仓库问一次要好几秒，也可能连不上，所以界面先用存着的，读到新的再换。存着的只是一份复制品，坏了、没有了都不要紧。
 */

const FILE = 'pull-requests.json'
/** 存的格式变了就加一，以前存的不要了 */
const VERSION = 1
const LOCAL_LIMIT_MS = 15_000
/** 一个会话里还没有找到 PR 的分支、列表里不见了的 PR，一次最多问这么多个，先问新的 */
const MAX_ASKED = 20
/** 分支没有别的 PR 用着，过这么久再问一次：随时可能又开一个 */
const USES_FRESH_MS = 60_000

/** 一个文件夹是哪个仓库 */
type Folder = {
    /** 在 GitHub 上的名字，不在的没有 */
    repository?: string
    defaultBranch?: string
}
/** 刚看过的，多几样只有现在才算数的 */
type LocalFolder = Folder & { root: string; site?: string; branch?: string }

type State = {
    items: Map<string, PullRequestInfo>
    listed: string[]
    listedAt?: number
    more: ProjectPullRequests['more']
    /** 上次读列表时看不到的，键是仓库 */
    hidden: Map<string, HiddenRepository>
    /** 以前看过的文件夹。文件夹后来没有了（比如 worktree 删掉了），会话的 PR 还要找得到 */
    folders: Map<string, Folder>
    /** 分支还有谁用着，键见 branchKey。只在 App 开着时记着，真的要删 GitHub 上的之前还会再问 */
    uses: Map<string, BranchUses & { at: number }>
    problem?: Problem
    listProblem?: Problem
}

type Problem = ProjectPullRequests['problem']
/** skipped 是没有什么要问的，这时不知道 GitHub 连不连得上 */
type Outcome = 'skipped' | 'ok' | NonNullable<Problem>

type Options = { projects: ProjectStore; sessions: Pick<SessionStore, 'listWork'>; gh: RunGh }

export class PullRequestReader {
    private readonly options: Options
    private readonly states = new Map<string, Promise<State>>()
    /** 正在读的列表，键是项目和它的仓库。大仓库要读十来秒，这期间又要读的话等同一次 */
    private readonly listing = new Map<string, Promise<Outcome>>()

    constructor(options: Options) {
        this.options = options
    }

    /** 上次读到的，不联网 */
    async read(projectId: string): Promise<ProjectPullRequests> {
        const state = await this.load(projectId)
        return describe(state, await this.look(projectId, state))
    }

    /** 一个已经知道的 PR，做过它的会话，和这台电脑上同一个仓库的文件夹现在在哪个分支上。不知道的 PR 是 undefined */
    async find(projectId: string, key: string): Promise<{ pr: PullRequestInfo; folders: { root: string; branch?: string }[]; chats: ChatPullRequest[] } | undefined> {
        const state = await this.load(projectId)
        const pr = state.items.get(key)
        if (!pr) return undefined
        const local = await this.look(projectId, state)
        return { pr, folders: [...local.folders.values()].filter((folder) => sameRepository(folder.repository, pr.repository)), chats: matchChats(state, local).filter((chat) => chat.key === key) }
    }

    /** 刚合并完，或者刚为了合并问过，直接用问到的，不用再等一次。返回全部 */
    async put(projectId: string, item: PullRequestInfo): Promise<ProjectPullRequests> {
        const state = await this.load(projectId)
        merge(state, [item])
        await this.save(projectId, state)
        return describe(state, await this.look(projectId, state))
    }

    /** 重新读一部分，返回全部。没读到的话返回的还是以前的，原因在 problem 里 */
    async refresh(projectId: string, { list, chat, keys = [] }: PullRequestTarget): Promise<ProjectPullRequests> {
        const state = await this.load(projectId)
        const asked = await this.look(projectId, state)
        const before = snapshot(state)
        const outcomes = await Promise.all([
            ...(list ? [this.refreshListOnce(projectId, state, asked)] : []),
            ...(chat !== undefined || keys.length > 0 ? [attempt(() => this.refreshSome(state, asked, chat, keys))] : []),
        ])
        const answered = outcomes.filter((outcome) => outcome !== 'skipped')
        if (answered.length > 0) state.problem = answered.find((outcome) => outcome !== 'ok')
        // 可能等了好几秒，这期间会换分支，也会有新的会话
        const local = await this.look(projectId, state)
        if (list) forgetUnused(state, local, keys)
        if (snapshot(state) !== before) await this.save(projectId, state)
        return describe(state, local)
    }

    /** 返回有没有要问的 */
    private async refreshSome(state: State, local: Local, chat: string | undefined, keys: string[]): Promise<boolean> {
        const { gh } = this.options
        const wanted = wantedFrom(state, local, chat, keys)
        if (wanted.length === 0) return false
        const asked = new Set<string>()
        // 分支的名字一般已经知道了，一起问，不用多等
        const [items] = await Promise.all([readPullRequests(gh, wanted), this.findUses(state, wanted, asked)])
        merge(state, items)
        // 刚按分支找到的，还没有评论的内容，也不知道能不能合并、合并了的能不能删旧分支。别的会话的不用
        const known = new Set(matchChats(state, local).filter(({ sessionId }) => sessionId === chat).map(({ key }) => key))
        const missing = items.filter(({ key }) => known.has(key) && !isComplete(state.items.get(key))).map(({ key }) => key)
        if (missing.length > 0) merge(state, await readPullRequests(gh, wantedFrom(state, local, undefined, missing)))
        await this.findUses(state, wantedFrom(state, local, undefined, [...keys, ...known]), asked)
        return true
    }

    /** 看看这几个 PR 的分支还有没有别的 PR 用着。问不到也不影响看，删之前还会再问。asked 是这一次已经问过的，没问到的话不再等一次 */
    private async findUses(state: State, wanted: Wanted[], asked: Set<string>): Promise<void> {
        const items = wanted.flatMap(({ repository, numbers }) => numbers.flatMap((number) => state.items.get(pullRequestKey(repository, number)) ?? [])).filter(({ fork }) => !fork)
        const isFresh = (key: string): boolean => { const uses = state.uses.get(key); return uses !== undefined && (uses.used || Date.now() - uses.at < USES_FRESH_MS) }
        const unknown = new Map(items.filter((item) => !asked.has(branchKey(item)) && !isFresh(branchKey(item))).map((item) => [branchKey(item), item]))
        for (const key of unknown.keys()) asked.add(key)
        try {
            const found = await findBranchUses(this.options.gh, [...unknown.values()])
            for (const [index, key] of [...unknown.keys()].entries()) if (found[index]) state.uses.set(key, { ...found[index], at: Date.now() })
        } catch (error) {
            console.warn('[pull-requests] could not ask who uses the branches:', error)
        }
        for (const { key } of items) {
            const item = state.items.get(key)
            if (item) state.items.set(key, withLasting(state, item, item.lasting))
        }
    }

    private refreshListOnce(projectId: string, state: State, local: Local): Promise<Outcome> {
        const key = [projectId, ...repositoriesOf(local.own)].join('\n')
        const listing = this.listing.get(key) ?? this.refreshList(state, local).finally(() => this.listing.delete(key))
        this.listing.set(key, listing)
        return listing
    }

    /** 项目还开着的，一个仓库问一次。有的没问到时，别的照样更新 */
    private async refreshList(state: State, local: Local): Promise<Outcome> {
        const { gh } = this.options
        const startedAt = Date.now()
        const repositories = repositoriesOf(local.own)
        // 项目里去掉了的仓库
        state.listed = state.listed.filter((key) => repositories.some((repository) => sameRepository(repository, state.items.get(key)?.repository)))
        const outcomes = await Promise.all(
            repositories.map((repository) =>
                attempt(async () => {
                    const { items, more, parent, denied } = await listOpenPullRequests(gh, repository)
                    const isHere = (key: string): boolean => sameRepository(state.items.get(key)?.repository, repository)
                    state.listed = [...state.listed.filter((key) => !isHere(key)), ...items.map(({ key }) => key)]
                    state.more = [...state.more.filter((item) => !sameRepository(item.repository, repository)), ...(more > 0 ? [{ repository, count: more }] : [])]
                    state.hidden.delete(repository.toLowerCase())
                    const repo = repository.split('/').at(-1) ?? repository
                    if (denied) state.hidden.set(repository.toLowerCase(), { repo, why: 'denied' })
                    else if (parent !== undefined) state.hidden.set(repository.toLowerCase(), { repo, why: 'fork', where: parent })
                    merge(state, items)
                    // 会话里还开着、列表里却没有的，多半是合并了，单独再问一次才知道。没问到的话，下次读列表时还会再问
                    const gone = new Set(matchChats(state, local).filter(({ key }) => isHere(key) && !items.some((item) => item.key === key)).map(({ key }) => key))
                    const numbers = [...gone].flatMap((key) => state.items.get(key) ?? []).filter((item) => !item.state).map(({ number }) => number).slice(0, MAX_ASKED)
                    if (numbers.length > 0) merge(state, await readPullRequests(gh, [{ repository, numbers, branches: [] }]))
                    return true
                }),
            ),
        )
        const problem = outcomes.find((outcome) => outcome !== 'ok' && outcome !== 'skipped') as Problem
        state.listProblem = problem
        if (!problem) state.listedAt = startedAt
        return problem ?? (repositories.length === 0 ? 'skipped' : 'ok')
    }

    /** 看看项目的文件夹、会话用过的文件夹现在是什么样 */
    private async look(projectId: string, state: State): Promise<Local> {
        const [project, sessions] = await Promise.all([this.options.projects.get(projectId), this.options.sessions.listWork(projectId).catch((error: unknown) => {
            // 列表和会话没有关系，照样能看
            console.warn('[pull-requests] could not read the chats:', error)
            return []
        })])
        const own = await lookAt(project?.folders ?? [])
        const others = [...new Set(sessions.flatMap(({ work }) => work.map(({ folder }) => folder)))].filter((folder) => !own.some(({ root }) => root === folder))
        const found = [...own, ...(await lookAt(others))]
        for (const { root, repository, defaultBranch } of found) state.folders.set(root, { ...(repository !== undefined && { repository }), ...(defaultBranch !== undefined && { defaultBranch }) })
        return { own, folders: new Map(found.map((folder) => [folder.root, folder])), sessions }
    }

    private load(projectId: string): Promise<State> {
        const existing = this.states.get(projectId)
        if (existing) return existing
        const loading = this.readFile(projectId)
        this.states.set(projectId, loading)
        return loading
    }

    private async readFile(projectId: string): Promise<State> {
        const folder = this.options.projects.folderOf(projectId)
        try {
            const data: unknown = folder && JSON.parse(await readFile(path.join(folder, FILE), 'utf8'))
            if (isStored(data)) return { ...data, items: new Map(data.items.map((item) => [item.key, item])), hidden: new Map(data.hidden), folders: new Map(data.folders), uses: new Map() }
        } catch (error) {
            if (!isNotFound(error)) console.warn('[pull-requests] could not read the saved pull requests:', error)
        }
        return { items: new Map(), listed: [], more: [], hidden: new Map(), folders: new Map(), uses: new Map() }
    }

    /** 存不了也不影响看，只是下次打开 App 时要等 */
    private async save(projectId: string, state: State): Promise<void> {
        const { problem: _, listProblem: __, uses: ___, items, hidden, folders, ...rest } = state
        const data = { version: VERSION, ...rest, items: [...items.values()], hidden: [...hidden], folders: [...folders] }
        await this.options.projects.withProject(projectId, (folder) => writeJson(path.join(folder, FILE), data)).catch((error: unknown) => console.warn('[pull-requests] could not save the pull requests:', error))
    }
}

type Local = {
    /** 项目自己的仓库 */
    own: LocalFolder[]
    /** 连同会话用过的，键是仓库的文件夹 */
    folders: Map<string, LocalFolder>
    sessions: { sessionId: string; work: BranchWork[] }[]
}

const sameRepository = (a: string | undefined, b: string | undefined): boolean => a !== undefined && a.toLowerCase() === b?.toLowerCase()
/** 几个文件夹可能是同一个仓库，比如几个 worktree */
const repositoriesOf = (folders: Folder[]): string[] => [...new Map(folders.flatMap(({ repository }) => (repository === undefined ? [] : [[repository.toLowerCase(), repository]]))).values()]

/** 不是仓库的、读不出来的不在结果里。几个文件夹在同一个仓库里的只有一个 */
async function lookAt(folders: string[]): Promise<LocalFolder[]> {
    const found: LocalFolder[][] = folders.map(() => [])
    await inBatches([...folders.entries()], async ([index, folder]) => {
        const signal = AbortSignal.timeout(LOCAL_LIMIT_MS)
        try {
            found[index] = await Promise.all((await findRepositories([folder], signal)).map((repository) => describeFolder(repository, signal)))
        } catch (error) {
            // 不影响别的文件夹
            console.warn(`[pull-requests] could not look at ${folder}:`, error)
        }
    })
    return [...new Map(found.flat().map((folder) => [folder.root, folder])).values()]
}

async function describeFolder(repository: Repository, signal: AbortSignal): Promise<LocalFolder> {
    const info = await readBranch(repository, signal)
    const name = githubRepository(info)
    return {
        root: repository.root,
        ...(name !== undefined && { repository: name }),
        ...(info.remote && { site: siteName(info.remote) }),
        ...(info.branch !== undefined && { branch: info.branch }),
        ...(info.defaultBranch !== undefined && { defaultBranch: info.defaultBranch }),
    }
}

/** 做一次，返回做成了没有。work 返回 false 是没有什么要问的 */
async function attempt(work: () => Promise<boolean>): Promise<Outcome> {
    try {
        return (await work()) ? 'ok' : 'skipped'
    } catch (error) {
        console.warn('[pull-requests] could not ask GitHub:', error)
        return error instanceof GithubError ? error.problem : 'failed'
    }
}

const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const branchKey = ({ repository, branch }: Pick<PullRequestInfo, 'repository' | 'branch'>): string => `${repository.toLowerCase()}\n${branch}`
/** 点开以后要看的都读到了。合并了的没有 merge，看有没有问过评论 */
const isComplete = (item: PullRequestInfo | undefined): boolean => item?.comments !== undefined && item.head !== undefined && (item.state !== undefined || item.merge !== undefined)

/** 写上分支还要不要用。own 是 PR 自己读出来的，或者以前知道的 */
function withLasting(state: State, { lasting: _, ...item }: PullRequestInfo, own: PullRequestInfo['lasting']): PullRequestInfo {
    const uses = item.fork ? undefined : state.uses.get(branchKey(item))
    const lasting = uses?.used ? 'used' : uses?.open.some((number) => number !== item.number) ? 'open' : uses && own !== 'shared' ? undefined : own
    return { ...item, ...(lasting && { lasting }) }
}

/** 列表里的没有评论和审查写了什么，也不知道能不能合并，没变的话接着用以前的 */
function merge(state: State, items: PullRequestInfo[]): void {
    for (const item of items) {
        const old = state.items.get(item.key)
        // 同时在读的，先问的可能后到
        if (old && old.readAt > item.readAt) continue
        // 合并了的不会再打开。刚合并完时，GitHub 可能还会回答以前的样子
        if (old?.state === 'merged' && item.state !== 'merged') continue
        if (item.comments === undefined) item.reviews = item.reviews.map((review) => ({ ...old?.reviews.find(({ who, said }) => who === review.who && said === review.said), ...review }))
        // 列表里的不知道分支是不是大家共用的，也不知道能不能合并；检查变了的话，以前问到的能不能合并也不算了
        const isBrief = item.comments === undefined
        const next = { ...item, ...(isBrief && old?.merge && old.head === item.head && old.updatedAt === item.updatedAt && isSame(old.checks, item.checks) && { merge: old.merge }), ...(item.comments === undefined && old?.comments?.length === item.unresolved && { comments: old.comments }), ...(item.state && item.closedBy === undefined && old?.closedBy !== undefined && { closedBy: old.closedBy }) }
        state.items.set(item.key, withLasting(state, next, isBrief ? old?.lasting : (item.lasting ?? (old?.lasting === 'shared' ? undefined : old?.lasting))))
    }
}

/** 比较变没变时不看是什么时候读的，否则每半分钟都要存一次 */
const snapshot = ({ items, listed, more, hidden, folders, listedAt }: State): string => JSON.stringify([[...items.values()].map(({ readAt: _, ...item }) => item), listed, more, [...hidden], [...folders], listedAt])

/** 大家共用的分支上的提交不算：从 dev 合并到 main 的 PR 里什么都有 */
function matchWork(state: State, { folders }: Local, work: BranchWork): { repository: string; pr?: PullRequestInfo } | undefined {
    const folder: Folder = folders.get(work.folder) ?? state.folders.get(work.folder) ?? {}
    const repository = work.opened?.repository ?? folder.repository
    if (repository === undefined || (!work.opened && (SHARED_BRANCHES.has(work.branch) || work.branch === folder.defaultBranch))) return undefined
    return { repository, pr: findPullRequestOf(work, [...state.items.values()].filter((item) => sameRepository(item.repository, repository))) }
}

/** 要问哪几个。已经合并了的不用再问；关掉了的可能又打开，或者重新开了一个；还没有找到 PR 的分支要问，可能刚开 */
function wantedFrom(state: State, local: Local, chat: string | undefined, keys: string[]): Wanted[] {
    const wanted = new Map<string, Wanted>()
    const of = (repository: string): Wanted => {
        const id = repository.toLowerCase()
        const item = wanted.get(id) ?? { repository, numbers: [], branches: [] }
        wanted.set(id, item)
        return item
    }
    const add = <T>(list: T[], value: T): void => void (list.includes(value) || list.push(value))
    // 键来自界面，只认已经知道的
    for (const { repository, number } of keys.flatMap((key) => state.items.get(key) ?? [])) add(of(repository).numbers, number)
    const work = local.sessions.find(({ sessionId }) => sessionId === chat)?.work ?? []
    let asked = 0
    for (const item of [...work].reverse()) {
        const match = matchWork(state, local, item)
        if (!match) continue
        if (match.pr?.state === 'merged') continue
        if (match.pr) add(of(match.repository).numbers, match.pr.number)
        if (item.opened) add(of(match.repository).numbers, item.opened.number)
        else if ((!match.pr || match.pr.state) && !of(match.repository).branches.includes(item.branch) && asked++ < MAX_ASKED) add(of(match.repository).branches, item.branch)
    }
    return [...wanted.values()].filter(({ numbers, branches }) => numbers.length + branches.length > 0)
}

/** 关掉了的，除了会话要用的，都不留 */
function forgetUnused(state: State, local: Local, keys: string[]): void {
    const used = new Set([...state.listed, ...keys, ...matchChats(state, local).map(({ key }) => key)])
    for (const key of state.items.keys()) if (!used.has(key)) state.items.delete(key)
}

function matchChats(state: State, local: Local): ChatPullRequest[] {
    return local.sessions.flatMap(({ sessionId, work }) => {
        const found = new Map<string, ChatPullRequest>()
        for (const item of work) {
            const pr = matchWork(state, local, item)?.pr
            const branch = local.folders.get(item.folder)?.branch
            if (pr) found.set(pr.key, { sessionId, key: pr.key, folder: item.folder, ...(branch !== undefined && { branch }) })
        }
        return [...found.values()]
    })
}

function describe(state: State, local: Local): ProjectPullRequests {
    const { own } = local
    const chats = matchChats(state, local)
    const items = [...state.items.values()]
    const github = repositoriesOf(own)
    const isOwn = (repository: string): boolean => github.some((name) => sameRepository(name, repository))
    const seen = new Set([...github, ...items.filter(({ key }) => chats.some((chat) => chat.key === key)).map(({ repository }) => repository)].map((name) => name.toLowerCase()))
    return {
        items,
        // 项目换了文件夹以后，以前那些仓库的不再列出来
        listed: state.listed.filter((key) => isOwn(state.items.get(key)?.repository ?? '')),
        ...(state.listedAt !== undefined && { listedAt: state.listedAt }),
        more: state.more.filter(({ repository }) => isOwn(repository)),
        hidden: [
            ...own.flatMap(({ root, repository, site }): HiddenRepository[] => (repository === undefined ? [{ repo: path.basename(root), why: 'elsewhere', ...(site !== undefined && { where: site }) }] : [])),
            ...github.flatMap((name) => state.hidden.get(name.toLowerCase()) ?? []),
        ],
        chats,
        onGithub: github.length > 0,
        several: own.length > 1 || seen.size > 1,
        ...(state.problem && { problem: state.problem }),
        ...(state.listProblem && { listProblem: state.listProblem }),
    }
}

type Fields = Record<string, unknown>
type Stored = Omit<State, 'items' | 'hidden' | 'folders' | 'uses' | 'problem' | 'listProblem'> & { items: PullRequestInfo[]; hidden: [string, HiddenRepository][]; folders: [string, Folder][] }

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null
const isText = (value: unknown): value is string => typeof value === 'string'
const isListOf = (value: unknown, isItem: (item: Fields) => boolean): boolean => Array.isArray(value) && value.every((item) => isObject(item) && isItem(item))
const isPairsOf = (value: unknown, isItem: (item: Fields) => boolean): boolean => Array.isArray(value) && value.every((item) => Array.isArray(item) && isText(item[0]) && isObject(item[1]) && isItem(item[1]))
const isOptionalText = (value: unknown): boolean => value === undefined || isText(value)
const isOptionalNumber = (value: unknown): boolean => value === undefined || typeof value === 'number'
const isOneOf = (value: unknown, ...allowed: unknown[]): boolean => allowed.includes(value)

const BLOCKS: MergeBlock[] = ['permission', 'draft', 'conflict', 'computing', 'checks', 'running', 'changes', 'review', 'comments', 'behind', 'queue', 'queued', 'other']

/** 界面要用到的每一项都检查，坏了一处就全部重新读 */
function isStored(data: unknown): data is Stored {
    if (!isObject(data) || data.version !== VERSION) return false
    const { items, listed, listedAt, more, hidden, folders } = data
    return (
        isListOf(items, isStoredItem) &&
        Array.isArray(listed) &&
        listed.every(isText) &&
        (listedAt === undefined || typeof listedAt === 'number') &&
        isListOf(more, (item) => isText(item.repository) && typeof item.count === 'number') &&
        isPairsOf(hidden, ({ repo, why, where }) => isText(repo) && isOneOf(why, 'elsewhere', 'fork', 'denied') && isOptionalText(where)) &&
        isPairsOf(folders, ({ repository, defaultBranch }) => isOptionalText(repository) && isOptionalText(defaultBranch))
    )
}

const isStoredItem = ({ key, repository, number, title, url, branch, into, by, createdAt, updatedAt, readAt, state, closedAt, closedBy, unresolved, checks, reviews, comments, head, lasting, merge }: Fields): boolean =>
    [key, repository, title, url, branch, into].every(isText) &&
    [number, createdAt, updatedAt, readAt, unresolved].every((item) => typeof item === 'number') &&
    [by, closedBy, head].every(isOptionalText) &&
    isOneOf(lasting, undefined, 'used', 'open', 'shared') &&
    (merge === undefined || (isObject(merge) && typeof merge.commits === 'number' && Array.isArray(merge.methods) && merge.methods.every((method) => isOneOf(method, 'merge', 'squash', 'rebase')) && isOneOf(merge.block, undefined, ...BLOCKS) && isOneOf(merge.autoDelete, undefined, true) && isOptionalText(merge.squashTitle) && isOptionalNumber(merge.approvals))) &&
    isOneOf(state, undefined, 'merged', 'closed') &&
    isOptionalNumber(closedAt) &&
    isListOf(checks, (item) => isText(item.name) && isOneOf(item.result, 'failed', 'cancelled', 'running', 'waiting', 'passed', 'skipped') && isOptionalNumber(item.seconds) && isOptionalText(item.url)) &&
    isListOf(reviews, (item) => isText(item.who) && isOneOf(item.said, 'approved', 'changes', 'commented', 'asked') && isOptionalText(item.text)) &&
    (comments === undefined || isListOf(comments, (item) => [item.who, item.path, item.text].every(isText) && isOptionalNumber(item.line) && isOptionalText(item.url)))
