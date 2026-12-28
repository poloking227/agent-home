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

/** broken 是 GitHub 自己出了错，没有给出结果，但是不是没有权限 */
type Repository = { nodes: Record<string, unknown>[]; total?: number; parent?: string; denied?: boolean; broken?: boolean }
const PAGE = 25

/** 照着 gh 的参数回答。repositories 可以随时改；down 是现在连不上，或者没有登录、没有装 */
export function fakeGithub(repositories: Record<string, Repository>) {
    const state = { repositories, down: undefined as 'offline' | 'signed-out' | 'no-gh' | undefined, asked: [] as string[][] }
    const reply = (data: object, errors?: { type?: string }[]) => ({ code: errors ? 1 : 0, stdout: JSON.stringify({ data, ...(errors && { errors }) }), stderr: '', output: '' })
    const gh: RunGh = async (args) => {
        state.asked.push(args)
        if (state.down === 'no-gh') return undefined
        if (state.down === 'signed-out') return { code: 4, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login', output: '' }
        if (state.down === 'offline') return { code: 1, stdout: '', stderr: 'error connecting to api.github.com', output: '' }
        const given = Object.fromEntries(args.flatMap((arg) => (/^(\w+)=([^]*)$/.exec(arg) ? [/^(\w+)=([^]*)$/.exec(arg)!.slice(1, 3)] : []))) as Record<string, string>
        const query = given.query ?? ''
        const viewer = { login: YOU }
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

/** 按编号问的，多了是谁合并的 */
const full = (item: Record<string, unknown> | undefined): object | null => (item ? { timelineItems: { nodes: item.state === 'OPEN' ? [] : [{ actor: { login: 'li' } }] }, ...item } : null)

/** 上次读到的一个 PR，直接给用得到它的函数 */
export const info = (more: Partial<PullRequestInfo> = {}): PullRequestInfo => ({ key: 'acme/web#7', repository: 'acme/web', number: 7, title: 'Louder', url: 'https://github.com/acme/web/pull/7', branch: 'louder', into: 'main', createdAt: 1, updatedAt: 1, checks: [], reviews: [], unresolved: 0, readAt: 1, ...more })
