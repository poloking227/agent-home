import type { RunGh } from '../src/githubPullRequests.ts'
import type { PullRequestInfo } from '../src/pullRequests.ts'

/** 假的 GitHub，测试看 PR 的检查和审查用。文件名不带 .test，所以不会被当成测试运行 */

export const YOU = 'ann'
export const ACTIONS = 'https://github.com/acme/web/actions/runs/1/job/'

/** GitHub 回答的一项检查 */
export const checkRun = (name: string, conclusion: string | null, more: object = {}): object => ({
    __typename: 'CheckRun',
    name,
    status: conclusion === null ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion,
    startedAt: '2026-12-24T10:00:00Z',
    completedAt: conclusion === null ? null : '2026-12-24T10:01:30Z',
    detailsUrl: `${ACTIONS}7`,
    checkSuite: { workflowRun: { event: 'pull_request', workflow: { name: 'CI' } } },
    ...more,
})

/** GitHub 回答的一个 PR，没写的都是最普通的样子 */
/** checkCount 比 checks 多的话，就是没有全给出来，rollup 是 GitHub 算好的总的结果 */
export function node(number: number, { checks = [], checkCount = checks.length, rollup = 'SUCCESS', threads = [], ...more }: { checks?: (object | null)[]; checkCount?: number; rollup?: string; threads?: (object | null)[]; [name: string]: unknown } = {}): Record<string, unknown> {
    return {
        number,
        title: `Change ${number}`,
        url: `https://github.com/acme/web/pull/${number}`,
        isDraft: false,
        state: 'OPEN',
        mergeable: 'MERGEABLE',
        reviewDecision: null,
        createdAt: '2026-12-20T10:00:00Z',
        updatedAt: '2026-12-24T10:00:00Z',
        closedAt: null,
        headRefName: `branch-${number}`,
        headRefOid: `head-${number}`,
        baseRefName: 'main',
        isCrossRepository: false,
        author: { login: YOU },
        commits: { nodes: [{ commit: { statusCheckRollup: checks.length > 0 ? { state: rollup, contexts: { totalCount: checkCount, nodes: checks } } : null } }] },
        latestOpinionatedReviews: { nodes: [] },
        latestReviews: { nodes: [] },
        reviewRequests: { nodes: [] },
        reviewThreads: { nodes: threads },
        ...more,
    }
}

/** 能不能合并，只有点开的才问。没写的都是能合并、只允许加合并提交的样子 */
export const rules = ({ repository = {}, base = {}, head = {}, ...more }: { repository?: object; base?: object; head?: object; [name: string]: unknown } = {}): Record<string, unknown> => ({
    mergeStateStatus: 'CLEAN',
    isInMergeQueue: false,
    isMergeQueueEnabled: false,
    viewerCanMergeAsAdmin: false,
    canBeRebased: true,
    squashTitle: 'Louder (#7)',
    writers: { nodes: [] },
    allCommits: { totalCount: 1 },
    baseRepository: { viewerPermission: 'WRITE', viewerDefaultMergeMethod: 'MERGE', deleteBranchOnMerge: false, mergeCommitAllowed: true, squashMergeAllowed: false, rebaseMergeAllowed: false, defaultBranchRef: { name: 'main' }, ...repository },
    baseRef: { refUpdateRule: null, rules: { nodes: [] }, ...base },
    headRef: { refUpdateRule: null, rules: { nodes: [] }, ...head },
    ...more,
})

/** broken 是 GitHub 自己出了错，没有给出结果，但是不是没有权限 */
type Repository = { nodes: Record<string, unknown>[]; total?: number; parent?: string; denied?: boolean; broken?: boolean }
const PAGE = 25

/** 照着 gh 的参数回答。repositories 可以随时改；down 是现在连不上，或者没有登录、没有装 */
export function fakeGithub(repositories: Record<string, Repository>) {
    const state = {
        repositories,
        down: undefined as 'offline' | 'signed-out' | 'no-gh' | undefined,
        asked: [] as string[][],
        /** 叫它合并时怎样。lost 是没连上，landed 是合了但是没有回答，HTTP 开头的是整个请求出错，别的是它不合的原话 */
        merging: 'ok' as 'ok' | 'lost' | 'landed' | (string & {}),
        /** 收到合并以后做的事，比如这时断线 */
        afterMerge: undefined as (() => void) | undefined,
        /** 要它合并过几次 */
        merges: 0,
        /** 删掉了的分支 */
        deleted: [] as string[],
        /** 不让看分支还有谁用着 */
        usesDenied: false,
    }
    const change = (query: string, given: Record<string, string>) => {
        const all = Object.values(state.repositories).flatMap(({ nodes = [] }) => nodes)
        if (query.includes('updateRefs(')) {
            // 分支现在停在哪里，没写的就是 PR 最后的提交
            const found = all.find((item) => `refs/heads/${item.headRefName}` === given.ref)
            if (!found || (found.branchAt ?? found.headRefOid) !== given.head) return reply({ updateRefs: null }, [{ message: 'The ref is not at the expected commit.' }])
            state.deleted.push(String(found.headRefName))
            return reply({ updateRefs: { clientMutationId: null } })
        }
        state.merges++
        const pr = all.find((item) => `id-${item.number}` === given.id)
        const lands = pr?.headRefOid === given.head && (state.merging === 'ok' || state.merging === 'landed')
        if (pr && lands) Object.assign(pr, { state: 'MERGED', closedAt: '2026-12-25T10:00:00Z', method: given.method, timelineItems: { nodes: [{ actor: { login: YOU } }] } })
        const offline = state.merging === 'lost' || state.merging === 'landed'
        state.afterMerge?.()
        if (offline) return { code: 1, stdout: '', stderr: 'error connecting to api.github.com', output: '' }
        if (state.merging === 'HTTP 502') return { code: 1, stdout: '', stderr: 'gh: HTTP 502', output: '' }
        if (state.merging.startsWith('HTTP ')) return { code: 1, stdout: JSON.stringify({ message: 'Resource protected by organization SAML enforcement.' }), stderr: `gh: ${state.merging}`, output: '' }
        return lands ? reply({ mergePullRequest: { pullRequest: { state: 'MERGED', mergedAt: '2026-12-25T10:00:00Z' } } }) : reply({ mergePullRequest: null }, [{ message: state.merging === 'ok' ? 'Head branch was modified. Review and try the merge again.' : state.merging }])
    }
    const reply = (data: object, errors?: { type?: string; message?: string }[]) => ({ code: errors ? 1 : 0, stdout: JSON.stringify({ data, ...(errors && { errors }) }), stderr: '', output: '' })
    const gh: RunGh = async (args) => {
        state.asked.push(args)
        if (state.down === 'no-gh') return undefined
        if (state.down === 'signed-out') return { code: 4, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login', output: '' }
        if (state.down === 'offline') return { code: 1, stdout: '', stderr: 'error connecting to api.github.com', output: '' }
        const given = Object.fromEntries(args.flatMap((arg) => (/^(\w+)=([^]*)$/.exec(arg) ? [/^(\w+)=([^]*)$/.exec(arg)!.slice(1, 3)] : []))) as Record<string, string>
        const query = given.query ?? ''
        const viewer = { login: YOU }
        if (query.startsWith('mutation')) return change(query, given)
        if (given.number !== undefined) {
            const found = state.repositories[`${given.owner}/${given.name}`]?.nodes?.find((item) => item.number === Number(given.number))
            const commit = (oid: unknown) => ({ commit: { oid, messageHeadline: `Subject of ${oid}`, committedDate: '2026-12-24T12:00:00Z', author: { name: 'Li', user: { login: 'li' } } } })
            return reply({ viewer, repository: { id: 'R', pullRequest: found ? { id: `id-${found.number}`, recent: { nodes: ((found.recent as string[] | undefined) ?? [found.headRefOid]).map(commit) } } : null } })
        }
        if (given.owner0 !== undefined && query.includes('u0:')) {
            const names = Object.keys(given).filter((name) => /^owner\d+$/.test(name)).map((name) => name.slice('owner'.length))
            const uses = (index: string) => {
                const { nodes = [], denied } = state.repositories[`${given[`owner${index}`]}/${given[`name${index}`]}`] ?? { denied: true }
                const branch = given[`branch${index}`] ?? ''
                const own = nodes.filter((item) => item.headRefName === branch)
                if (denied || state.usesDenied) return null
                return { into: { totalCount: nodes.filter((item) => item.baseRefName === branch && item.state !== 'CLOSED').length }, from: { nodes: own.filter((item) => item.state === 'OPEN') }, ref: own.length > 0 && !own.some((item) => item.branchGone) && !state.deleted.includes(branch) ? { name: branch } : null }
            }
            const found = names.map((index) => [`u${index}`, uses(index)] as const)
            return reply({ viewer, ...Object.fromEntries(found) }, found.some(([, value]) => value === null) ? [{ type: 'FORBIDDEN' }] : undefined)
        }
        if (given.owner !== undefined) {
            const { nodes = [], total, parent, denied, broken } = state.repositories[`${given.owner}/${given.name}`] ?? { denied: true }
            if (denied || broken) return reply({ viewer, repository: null }, [broken ? {} : { type: 'NOT_FOUND' }])
            const open = nodes.filter((item) => item.state === 'OPEN')
            const start = Number(given.after ?? 0), end = start + PAGE
            return reply({
                viewer,
                repository: { isFork: parent !== undefined, parent: parent === undefined ? null : { nameWithOwner: parent }, pullRequests: { totalCount: total ?? open.length, pageInfo: { hasNextPage: end < open.length, endCursor: String(end) }, nodes: open.slice(start, end) } },
                ...(given.first === 'true' && { mine: { nodes: open.filter((item) => (item.author as { login: string } | null)?.login === YOU).slice(0, 50) } }),
            })
        }
        const answer: Record<string, unknown> = { viewer }
        for (const [, alias = '', owner = '', name = '', fields = ''] of query.matchAll(/(r\d+): repository\(owner: \$(\w+), name: \$(\w+)\) \{ (.*?) \}(?= r\d+:| \}\n)/g)) {
            const nodes = state.repositories[`${given[owner]}/${given[name]}`]?.nodes
            answer[alias] = nodes
                ? Object.fromEntries([
                      ...[...fields.matchAll(/(n\d+): pullRequest\(number: (\d+)\)/g)].map(([, key, number]) => [key, full(nodes.find((item) => item.number === Number(number)))]),
                      ...[...fields.matchAll(/(b\d+): pullRequests\(headRefName: \$(\w+)/g)].map(([, key, branch]) => [key, { nodes: nodes.filter((item) => item.headRefName === given[branch ?? '']) }]),
                  ])
                : null
        }
        return reply(answer)
    }
    return { state, gh }
}

/** 按编号问的，多了是谁合并的，和能不能合并 */
const full = (item: Record<string, unknown> | undefined): object | null => (item ? { ...rules(), timelineItems: { nodes: item.state === 'OPEN' ? [] : [{ actor: { login: 'li' } }] }, ...item } : null)

/** 上次读到的一个 PR，直接给用得到它的函数 */
export const info = (more: Partial<PullRequestInfo> = {}): PullRequestInfo => ({ key: 'acme/web#7', repository: 'acme/web', number: 7, title: 'Louder', url: 'https://github.com/acme/web/pull/7', branch: 'louder', into: 'main', createdAt: 1, updatedAt: 1, checks: [], reviews: [], unresolved: 0, readAt: 1, ...more })
