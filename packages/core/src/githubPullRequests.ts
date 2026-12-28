import { isSharedHead, MERGE_FIELDS, toMerge, type MergeNode } from './mergeRules.ts'
import { pullRequestKey, type PullRequestCheck, type PullRequestComment, type PullRequestInfo, type PullRequestReview } from './pullRequests.ts'
import type { Finished } from './runCommand.ts'
import { isNotFound } from './storage.ts'

/**
 * 向 GitHub 问 PR 现在怎么样，用的是用户自己装的 gh。
 *
 * 分两种问法：列表里的不问评论写了什么，点开的才问。评论是套在里面的一层，一起问的话 50 个 PR 要用掉 55 点额度（每小时 5000），
 * 大仓库要等 11 秒，常常超时；不问只要 6 点。单独问一个是 2 点，所以可以每半分钟问一次。
 */

/** 运行 gh。没有装时是 undefined，见 pullRequest.ts 的 gh */
export type RunGh = (args: string[], timeout: number) => Promise<Finished | undefined>

const LIST_LIMIT_MS = 30_000
const ASK_LIMIT_MS = 20_000
/** 一个仓库里开着的 PR 一次读这么多个，最多读几次。GitHub 超过 10 秒就不答了，大仓库一次问 50 个常常超时 */
const PAGE_SIZE = 25
const MAX_PAGES = 4
/** 用户自己开的，和第一页一起问 */
const MINE_SIZE = 50

/** 审查写了什么话只有点开的才问，和评论一样：列表里一次有上百个，太长的话 gh 的输出会被截断 */
const common = (words: string): string => `number title url isDraft state mergeable reviewDecision createdAt updatedAt closedAt headRefName headRefOid baseRefName isCrossRepository
    author { login }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { totalCount nodes {
        __typename
        ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { app { slug } workflowRun { event workflow { name databaseId } } } }
        ... on StatusContext { context state targetUrl createdAt }
    } } } } } }
    latestOpinionatedReviews(first: 20) { nodes { author { login } state ${words} } }
    latestReviews(first: 20) { nodes { author { login } state ${words} } }
    reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { name } } } }`
/** 评论很多时，最近的更可能还没解决 */
const BRIEF = `fragment Brief on PullRequest { ${common('')} reviewThreads(last: 100) { nodes { isResolved } } }`
const FULL = `fragment Full on PullRequest { ${common('bodyText')}
    ${MERGE_FIELDS}
    reviewThreads(last: 100) { nodes { isResolved path line comments(first: 1) { nodes { author { login } bodyText url } } } }
    timelineItems(itemTypes: [CLOSED_EVENT, MERGED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login } } ... on MergedEvent { actor { login } } } }
}`

const LIST = `query($owner: String!, $name: String!, $after: String, $mine: String!, $first: Boolean!) {
    viewer { login }
    repository(owner: $owner, name: $name) {
        isFork
        parent { nameWithOwner }
        pullRequests(states: OPEN, first: ${PAGE_SIZE}, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount pageInfo { hasNextPage endCursor } nodes { ...Brief } }
    }
    mine: search(query: $mine, type: ISSUE, first: ${MINE_SIZE}) @include(if: $first) { nodes { ...Brief } }
}
${BRIEF}`

/** 没有权限看的那几个是 null */
type List<T> = { nodes: (T | null)[] | null }
const nodesOf = <T>(list: List<T> | null | undefined): T[] => (list?.nodes ?? []).filter((item): item is T & {} => item !== null)

type Login = { login?: string; name?: string } | null
type Node = {
    number: number
    title: string
    url: string
    isDraft: boolean
    state: 'OPEN' | 'CLOSED' | 'MERGED'
    mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
    reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
    createdAt: string
    updatedAt: string
    closedAt: string | null
    headRefName: string
    headRefOid: string
    baseRefName: string
    isCrossRepository: boolean
    author: Login
    commits: List<{ commit: { statusCheckRollup: { state: string; contexts: List<CheckNode> & { totalCount: number } } | null } }>
    latestOpinionatedReviews: List<ReviewNode> | null
    latestReviews: List<ReviewNode> | null
    reviewRequests: List<{ requestedReviewer: Login }> | null
    reviewThreads: List<{ isResolved: boolean; path?: string; line?: number | null; comments?: List<{ author: Login; bodyText: string; url: string }> }>
    timelineItems?: List<{ actor?: Login }>
} & Partial<MergeNode>
type ReviewNode = { author: Login; state: string; bodyText?: string }
type CheckNode =
    | { __typename: 'CheckRun'; name: string; status: string; conclusion: string | null; startedAt: string | null; completedAt: string | null; detailsUrl: string | null; checkSuite: { app: { slug: string } | null; workflowRun: { event: string; workflow: { name: string; databaseId: number | null } } | null } | null }
    | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string | null; createdAt: string }

type Connection = List<Partial<Node>>
type ListAnswer = {
    viewer: { login: string }
    repository: { isFork: boolean; parent: { nameWithOwner: string } | null; pullRequests: Connection & { totalCount: number; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null
    mine?: Connection
}

/** 没读到的原因，见 ProjectPullRequests.problem */
export class GithubError extends Error {
    readonly problem: 'no-gh' | 'signed-out' | 'failed'

    constructor(problem: GithubError['problem'], message: string) {
        super(message)
        this.problem = problem
    }
}

/** 一个仓库里还开着的。parent 是这个仓库是 fork 出来的，PR 一般都在那边；denied 是没有这个仓库，或者没有权限 */
export type OpenPullRequests = { items: PullRequestInfo[]; more: number; parent?: string; denied?: true }

/** 用户自己开的一定都有，别人的太多时只有最近有动静的 */
export async function listOpenPullRequests(gh: RunGh, repository: string): Promise<OpenPullRequests> {
    const [owner = '', name = ''] = repository.split('/')
    const found = new Map<number, PullRequestInfo>()
    // 用开始问的时间：问的时候别的地方可能读到了更新的，不能被这次盖掉
    const readAt = Date.now()
    let after: string | null = null
    let total = 0
    for (let page = 0; page < MAX_PAGES; page++) {
        const variables: string[] = ['-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `mine=repo:${repository} is:pr is:open author:@me`, '-F', `first=${page === 0}`, ...(after === null ? [] : ['-f', `after=${after}`])]
        const answer: ListAnswer | undefined = await ask<ListAnswer>(gh, LIST, variables, LIST_LIMIT_MS).catch((error: unknown) => {
            // 后面的没读到，前面读到的照样有用，没读到的算在 more 里
            if (page === 0) throw error
            console.warn(`[pull-requests] could not read all of ${repository}:`, error)
            return undefined
        })
        if (!answer) break
        if (!answer.repository) return { items: [], more: 0, denied: true }
        const { isFork, parent, pullRequests } = answer.repository
        for (const item of toItems(repository, answer.viewer.login, [...nodesOf(answer.mine), ...nodesOf(pullRequests)], readAt)) found.set(item.number, item)
        if (isFork && parent && pullRequests.totalCount === 0) return { items: [], more: 0, parent: parent.nameWithOwner }
        total = pullRequests.totalCount
        after = pullRequests.pageInfo.endCursor
        if (!pullRequests.pageInfo.hasNextPage || after === null) break
    }
    return { items: [...found.values()], more: Math.max(0, total - found.size) }
}

/** 一个仓库里要问哪几个：已经知道编号的，和某个分支上的 */
export type Wanted = { repository: string; numbers: number[]; branches: string[] }

/** 问指定的这几个。按编号问的有评论的内容，按分支找的没有。已经没有了的、没有权限的不在结果里 */
export async function readPullRequests(gh: RunGh, wanted: Wanted[]): Promise<PullRequestInfo[]> {
    const asked = wanted.filter(({ numbers, branches }) => numbers.length + branches.length > 0)
    if (asked.length === 0) return []
    const names: string[] = []
    const variables: string[] = []
    const give = (name: string, value: string): string => {
        names.push(`$${name}: String!`)
        variables.push('-f', `${name}=${value}`)
        return `$${name}`
    }
    const parts = asked.map(({ repository, numbers, branches }, r) => {
        const [owner = '', name = ''] = repository.split('/')
        const fields = [
            ...numbers.map((number) => `n${Math.trunc(number)}: pullRequest(number: ${Math.trunc(number)}) { ...Full }`),
            ...branches.map((branch, b) => `b${b}: pullRequests(headRefName: ${give(`branch${r}_${b}`, branch)}, first: 10, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ...Brief } }`),
        ]
        return `r${r}: repository(owner: ${give(`owner${r}`, owner)}, name: ${give(`name${r}`, name)}) { ${fields.join(' ')} }`
    })
    const usesBranches = asked.some(({ branches }) => branches.length > 0)
    const usesNumbers = asked.some(({ numbers }) => numbers.length > 0)
    // 没有用到的 fragment 会让整个问题不合格
    const query = `query(${names.join(', ')}) { viewer { login } ${parts.join(' ')} }\n${usesNumbers ? FULL : ''}\n${usesBranches ? BRIEF : ''}`
    const readAt = Date.now()
    const answer = await ask<{ viewer: { login: string } } & Record<string, unknown>>(gh, query, variables, ASK_LIMIT_MS)
    return asked.flatMap(({ repository }, r) => {
        const found = new Map<number, PullRequestInfo>()
        const parts = Object.entries((answer[`r${r}`] ?? {}) as Record<string, Partial<Node> | Connection | null>)
        const pick = (prefix: string): (Partial<Node> | null)[] => parts.filter(([alias]) => alias.startsWith(prefix)).flatMap(([, value]) => (value && 'nodes' in value ? nodesOf(value) : [value as Partial<Node> | null]))
        // 两种都有时留下按编号问的，那份更全
        for (const item of toItems(repository, answer.viewer.login, [...pick('b'), ...pick('n')], readAt)) found.set(item.number, item)
        return [...found.values()]
    })
}

/** 别的 PR 怎么用着一个分支 */
export type BranchUses = {
    /** 有 PR 合并到过它，或者正要合并到它，比如 dev */
    used: boolean
    /** 从它来的、还开着的 PR 的编号。一个分支可以同时开到几个分支 */
    open: number[]
    /** GitHub 上还有这个分支 */
    exists: boolean
}

/** 这些分支还有谁用着：删了的话，那些 PR 会被 GitHub 关掉。说不准的（比如没有权限）是 undefined，不能当成没有人用 */
export async function findBranchUses(gh: RunGh, wanted: { repository: string; branch: string }[]): Promise<(BranchUses | undefined)[]> {
    if (wanted.length === 0) return []
    const variables = wanted.flatMap(({ repository, branch }, index) => {
        const [owner = '', name = ''] = repository.split('/')
        return ['-f', `owner${index}=${owner}`, '-f', `name${index}=${name}`, '-f', `branch${index}=${branch}`, '-f', `ref${index}=refs/heads/${branch}`]
    })
    const names = wanted.map((_, index) => ['owner', 'name', 'branch', 'ref'].map((name) => `$${name}${index}: String!`).join(', ')).join(', ')
    const parts = wanted.map((_, index) => `u${index}: repository(owner: $owner${index}, name: $name${index}) {
        into: pullRequests(baseRefName: $branch${index}, states: [OPEN, MERGED], first: 1) { totalCount }
        from: pullRequests(headRefName: $branch${index}, states: OPEN, first: 20) { nodes { number isCrossRepository } }
        ref(qualifiedName: $ref${index}) { name }
    }`)
    type Answer = { into: { totalCount: number }; from: List<{ number: number; isCrossRepository: boolean }>; ref: object | null } | null
    const answer = await ask<Record<string, Answer | undefined>>(gh, `query(${names}) { viewer { login } ${parts.join(' ')} }`, variables, ASK_LIMIT_MS)
    return wanted.map((_, index) => {
        const found = answer[`u${index}`]
        return found ? { used: found.into.totalCount > 0, open: nodesOf(found.from).flatMap(({ number, isCrossRepository }) => (isCrossRepository ? [] : [number])), exists: found.ref !== null } : undefined
    })
}

const KNOWN_ERRORS = new Set(['NOT_FOUND', 'FORBIDDEN', 'INSUFFICIENT_SCOPES'])

/** 一部分问不到时，gh 的退出码是 1，但是问到的都在结果里，比如没有权限的仓库是 null */
export async function ask<T>(gh: RunGh, query: string, variables: string[], timeout: number): Promise<T> {
    let answer: Finished | undefined
    try {
        answer = await gh(['api', 'graphql', '--hostname', 'github.com', '-f', `query=${query}`, ...variables], timeout)
    } catch (error) {
        // 刚卸载掉，或者 GH_PATH 指的地方没有
        throw new GithubError(isNotFound(error) ? 'no-gh' : 'failed', String(error))
    }
    if (!answer) throw new GithubError('no-gh', 'The GitHub CLI could not be found')
    const { code, stdout, stderr } = answer
    // 4 是 gh 说要先登录；token 过期、被收回的是 401
    if (code === 4 || /HTTP 401|Bad credentials|gh auth login/i.test(stderr)) throw new GithubError('signed-out', stderr.trim())
    try {
        const { data, errors = [] } = JSON.parse(stdout) as { data?: (T & { viewer?: { login?: string } }) | null; errors?: { type?: string }[] }
        // 没有权限、没有这个仓库是确定的答案；别的错误（比如 GitHub 超时）可能只是这次没读到，不能当成没有了
        if (data?.viewer?.login && errors.every(({ type }) => type !== undefined && KNOWN_ERRORS.has(type))) return data
    } catch {
        // 没有网络、GitHub 出错时不是 JSON
    }
    throw new GithubError('failed', stderr.trim() || `gh exited with code ${code}`)
}

const time = (text: string): number => Date.parse(text)
const isWebPage = (url: string | null | undefined): url is string => /^https?:\/\//i.test(url ?? '')
const nameOf = (login: Login | undefined): string => login?.login ?? login?.name ?? 'ghost'
/** 太长的话只留前面，界面上只看得到几行 */
const shorten = (text: string): string => (text.length > 600 ? `${text.slice(0, 600)}…` : text)

/** search 的结果里可能有不是 PR 的，那些是空的 */
function toItems(repository: string, viewer: string, nodes: (Partial<Node> | null)[], readAt: number): PullRequestInfo[] {
    return nodes.filter((node): node is Node => node?.number !== undefined).map((node) => toItem(repository, viewer, node, readAt))
}

function toItem(repository: string, viewer: string, node: Node, readAt: number): PullRequestInfo {
    const { number, title, url, headRefName, baseRefName, mergeable, state, author, timelineItems } = node
    const isYou = (login: Login | undefined): boolean => login?.login === viewer
    const threads = nodesOf(node.reviewThreads).filter((thread) => !thread.isResolved)
    const closer = nodesOf(timelineItems)[0]?.actor
    const rollup = nodesOf(node.commits)[0]?.commit.statusCheckRollup
    const latest = latestChecks(nodesOf(rollup?.contexts))
    const conflict = mergeable === 'UNKNOWN' ? undefined : mergeable === 'CONFLICTING'
    const reviews = toReviews(node, viewer)
    // 列表里的没有问能不能合并
    const rules = node.baseRepository === undefined ? undefined : (node as MergeNode)
    const checks = latest.map(({ name, check }) => ({ name, result: check.result }))
    const merge = rules && state === 'OPEN' ? toMerge(rules, { fork: node.isCrossRepository || undefined, draft: node.isDraft || undefined, conflict, unresolved: threads.length, decision: node.reviewDecision, checks, cut: (rollup?.contexts.totalCount ?? 0) > (rollup?.contexts.nodes?.length ?? 0) }) : undefined
    return {
        key: pullRequestKey(repository, number),
        repository,
        number,
        title,
        url,
        branch: headRefName,
        into: baseRefName,
        ...(node.isCrossRepository && { fork: true }),
        ...(!isYou(author) && { by: nameOf(author) }),
        createdAt: time(node.createdAt),
        updatedAt: time(node.updatedAt),
        ...(state !== 'OPEN' && { state: state === 'MERGED' ? 'merged' : 'closed' }),
        ...(node.closedAt !== null && { closedAt: time(node.closedAt) }),
        ...(closer && { closedBy: isYou(closer) ? '' : nameOf(closer) }),
        ...(node.isDraft && { draft: true }),
        head: node.headRefOid,
        ...(rules && !node.isCrossRepository && isSharedHead(rules, headRefName) && { lasting: 'shared' }),
        ...(merge && { merge }),
        ...(conflict !== undefined && { conflict }),
        checks: rollup ? [...nameChecks(latest), ...describeRest(rollup, `${url}/checks`)] : [],
        reviews,
        ...(node.reviewDecision === 'REVIEW_REQUIRED' && { needsReview: true }),
        unresolved: threads.length,
        // 只有点开的才问了评论的内容
        ...(timelineItems && { comments: threads.map(toComment) }),
        readAt,
    }
}

function toComment({ path = '', line, comments }: { path?: string; line?: number | null; comments?: List<{ author: Login; bodyText: string; url: string }> }): PullRequestComment {
    const [first] = nodesOf(comments)
    return { who: nameOf(first?.author), path, ...(line != null && { line }), text: shorten(first?.bodyText ?? ''), ...(isWebPage(first?.url) && { url: first.url }) }
}

/** 一次最多读 100 项。后面的不知道是哪几项，但是不能让人以为都过了，用 GitHub 算好的总的结果 */
function describeRest({ state, contexts }: { state: string; contexts: { totalCount: number; nodes: unknown[] | null } }, url: string): PullRequestCheck[] {
    const rest = contexts.totalCount - (contexts.nodes?.length ?? 0)
    if (rest <= 0) return []
    return [{ name: `${rest} more`, result: state === 'SUCCESS' ? 'passed' : state === 'FAILURE' || state === 'ERROR' ? 'failed' : 'running', url }]
}

type LatestCheck = { name: string; workflow: string; event: string; startedAt: number; check: PullRequestCheck }

/** 同一项重新跑过的话，以前那次也在里面，只留最新的 */
function latestChecks(nodes: CheckNode[]): LatestCheck[] {
    const latest = new Map<string, LatestCheck>()
    for (const node of nodes) {
        const run = node.__typename === 'CheckRun' ? node.checkSuite?.workflowRun : undefined
        const name = node.__typename === 'CheckRun' ? node.name : node.context
        const [workflow, event] = [run?.workflow.name ?? '', run?.event ?? '']
        // 还没开始的没有时间，它一定是新的
        const started = node.__typename === 'CheckRun' ? node.startedAt : node.createdAt
        const startedAt = started ? time(started) : Infinity
        // 名字一样的不一定是同一项：可能是别的服务，或者两个工作流恰好同名
        const id = JSON.stringify([node.__typename, name, run?.workflow.databaseId ?? (node.__typename === 'CheckRun' ? node.checkSuite?.app?.slug : ''), workflow, event])
        const known = latest.get(id)
        if (!known || startedAt >= known.startedAt) latest.set(id, { name, workflow, event, startedAt, check: toCheck(node, name) })
    }
    return [...latest.values()]
}

/** 不同的工作流里可能有同名的，写明是哪个 */
function nameChecks(all: LatestCheck[]): PullRequestCheck[] {
    return all.map((item) => {
        const same = all.filter(({ name }) => name === item.name)
        const inWorkflow = same.length > 1 && item.workflow ? `${item.workflow} / ${item.name}` : item.name
        // 推送和开 PR 各跑了一遍的
        return { ...item.check, name: same.filter(({ workflow }) => workflow === item.workflow).length > 1 && item.event ? `${inWorkflow} (${item.event})` : inWorkflow }
    })
}

function toCheck(node: CheckNode, name: string): PullRequestCheck {
    if (node.__typename === 'StatusContext') {
        const result = node.state === 'SUCCESS' ? 'passed' : node.state === 'FAILURE' || node.state === 'ERROR' ? 'failed' : 'running'
        return { name, result, ...(isWebPage(node.targetUrl) && { url: node.targetUrl }) }
    }
    const seconds = node.startedAt && node.completedAt ? Math.round((time(node.completedAt) - time(node.startedAt)) / 1000) : undefined
    return { name, result: toResult(node.status, node.conclusion), ...(seconds !== undefined && seconds >= 0 && { seconds }), ...(isWebPage(node.detailsUrl) && { url: node.detailsUrl }) }
}

function toResult(status: string, conclusion: string | null): PullRequestCheck['result'] {
    if (status !== 'COMPLETED') return status === 'IN_PROGRESS' ? 'running' : 'waiting'
    switch (conclusion) {
        case 'SUCCESS':
            return 'passed'
        case 'NEUTRAL':
        case 'SKIPPED':
            return 'skipped'
        case 'CANCELLED':
            return 'cancelled'
        // 太久没有结果，GitHub 当作它不会跑完了
        case 'STALE':
            return 'cancelled'
        case 'ACTION_REQUIRED':
            return 'waiting'
        // 不认识的也算没过，不能让人以为过了
        default:
            return 'failed'
    }
}

/** 评论会盖掉同一个人之前的批准，所以先看批准和要求改的。开 PR 的人回复评论也算一次审查，不列 */
function toReviews({ author, latestOpinionatedReviews, latestReviews, reviewRequests }: Node, viewer: string): PullRequestReview[] {
    const found = new Map<string, PullRequestReview>()
    const add = (login: Login | undefined, said: PullRequestReview['said'], text = ''): void => {
        const who = nameOf(login)
        if (who !== nameOf(author) && !found.has(who)) found.set(who, { who, ...(who === viewer && { you: true }), said, ...(text.trim() !== '' && { text: shorten(text.trim()) }) })
    }
    for (const { author: who, state, bodyText } of nodesOf(latestOpinionatedReviews)) {
        if (state === 'APPROVED' || state === 'CHANGES_REQUESTED') add(who, state === 'APPROVED' ? 'approved' : 'changes', bodyText)
    }
    // 已经批准或者要求改过、又请了一次的，仍然写上次的结果：GitHub 也还照那次算
    for (const { requestedReviewer } of nodesOf(reviewRequests)) if (requestedReviewer) add(requestedReviewer, 'asked')
    for (const { author: who, state, bodyText } of nodesOf(latestReviews)) if (state === 'COMMENTED') add(who, 'commented', bodyText)
    return [...found.values()]
}
