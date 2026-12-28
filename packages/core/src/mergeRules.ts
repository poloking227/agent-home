import type { MergeMethod, PullRequestCheck, PullRequestInfo, PullRequestMerge } from './pullRequests.ts'
import { SHARED_BRANCHES } from './repositoryState.ts'

/** 从 GitHub 的回答看一个 PR 能不能合并。原因散在好几处：仓库的设定、目标分支旧的保护规则，和新的 rulesets */

const RULES = `refUpdateRule { requiredApprovingReviewCount requiredStatusCheckContexts requiresConversationResolution requiresLinearHistory }
    rules(first: 100) { nodes { type parameters {
        ... on PullRequestParameters { allowedMergeMethods requiredApprovingReviewCount requiredReviewThreadResolution }
        ... on RequiredStatusChecksParameters { requiredStatusChecks { context } }
    } } }`

/** 只有点开的才问，和评论一样 */
export const MERGE_FIELDS = `mergeStateStatus isInMergeQueue isMergeQueueEnabled viewerCanMergeAsAdmin canBeRebased
    squashTitle: viewerMergeHeadlineText(mergeType: SQUASH)
    writers: latestOpinionatedReviews(first: 100, writersOnly: true) { nodes { state } }
    allCommits: commits { totalCount }
    baseRepository { viewerPermission viewerDefaultMergeMethod deleteBranchOnMerge mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed defaultBranchRef { name } }
    baseRef { ${RULES} }
    headRef { refUpdateRule { allowsDeletions } rules(first: 100) { nodes { type } } }`

type GithubMethod = 'MERGE' | 'SQUASH' | 'REBASE'
type Rule = {
    type: string
    parameters?: { allowedMergeMethods?: GithubMethod[] | null; requiredApprovingReviewCount?: number; requiredReviewThreadResolution?: boolean; requiredStatusChecks?: { context: string }[] } | null
}
type Rules = { nodes: (Rule | null)[] | null } | null

export type MergeNode = {
    mergeStateStatus: 'BEHIND' | 'BLOCKED' | 'CLEAN' | 'DIRTY' | 'DRAFT' | 'HAS_HOOKS' | 'UNKNOWN' | 'UNSTABLE'
    isInMergeQueue: boolean
    isMergeQueueEnabled: boolean
    /** 能绕过规则直接合 */
    viewerCanMergeAsAdmin: boolean
    /** 没有冲突的，一个个接到后面也可能不行 */
    canBeRebased: boolean
    squashTitle: string | null
    /** 有写的权限的人，只有他们的批准算数 */
    writers: { nodes: ({ state: string } | null)[] | null } | null
    allCommits: { totalCount: number }
    baseRepository: {
        viewerPermission: 'ADMIN' | 'MAINTAIN' | 'WRITE' | 'TRIAGE' | 'READ' | null
        viewerDefaultMergeMethod: GithubMethod
        deleteBranchOnMerge: boolean
        mergeCommitAllowed: boolean
        squashMergeAllowed: boolean
        rebaseMergeAllowed: boolean
        defaultBranchRef: { name: string } | null
    } | null
    /** 分支已经没有了时是 null */
    baseRef: { refUpdateRule: { requiredApprovingReviewCount: number | null; requiredStatusCheckContexts: (string | null)[] | null; requiresConversationResolution: boolean; requiresLinearHistory: boolean } | null; rules: Rules } | null
    headRef: { refUpdateRule: { allowsDeletions: boolean } | null; rules: Rules } | null
}

/** 别处已经读出来的 */
type Known = Pick<PullRequestInfo, 'fork' | 'draft' | 'conflict' | 'unresolved'> & {
    decision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
    /** 每项检查最新的一次，名字是 GitHub 上的，没有加上工作流 */
    checks: { name: string; result: PullRequestCheck['result'] }[]
    /** 检查太多，没有全读到 */
    cut: boolean
}

const rulesOf = (ref: { rules: Rules } | null): Rule[] => (ref?.rules?.nodes ?? []).filter((rule) => rule !== null)
const isKeptByRules = ({ headRef }: MergeNode): boolean => headRef?.refUpdateRule?.allowsDeletions === false || rulesOf(headRef).some(({ type }) => type === 'DELETION')

/** 大家共用的，或者规则不让删的。别的 PR 用着它的要另外问，见 findBranchUses */
export const isSharedHead = (node: MergeNode, branch: string): boolean => SHARED_BRANCHES.has(branch) || branch === node.baseRepository?.defaultBranchRef?.name || isKeptByRules(node)

export function toMerge(node: MergeNode, known: Known): PullRequestMerge | undefined {
    const { baseRepository: repository, baseRef } = node
    if (!repository) return undefined
    const rules = rulesOf(baseRef)
    const linear = baseRef?.refUpdateRule?.requiresLinearHistory ?? false
    const methods = findMethods(repository, rules, linear).filter((method) => method !== 'rebase' || node.canBeRebased)
    const approvals = Math.max(baseRef?.refUpdateRule?.requiredApprovingReviewCount ?? 0, ...rules.map(({ parameters }) => parameters?.requiredApprovingReviewCount ?? 0))
    const block = findBlock(node, known, rules, approvals > 0) ?? (methods.length === 0 ? 'other' : undefined)
    return {
        commits: node.allCommits.totalCount,
        methods,
        ...(block && { block }),
        // GitHub 说还不够的话，至少差一个：还可能要指定的人批准
        ...(block === 'review' && { approvals: Math.max(1, approvals - (node.writers?.nodes ?? []).filter((review) => review?.state === 'APPROVED').length) }),
        ...(methods.includes('squash') && node.squashTitle && { squashTitle: node.squashTitle }),
        // 分支在别人的仓库里，或者规则不让删的，GitHub 也不会删
        ...(repository.deleteBranchOnMerge && !known.fork && !isKeptByRules(node) && { autoDelete: true }),
    }
}

function findMethods(repository: NonNullable<MergeNode['baseRepository']>, rules: Rule[], linear: boolean): MergeMethod[] {
    const allowed: [GithubMethod, MergeMethod, boolean][] = [
        ['MERGE', 'merge', repository.mergeCommitAllowed && !linear && !rules.some(({ type }) => type === 'REQUIRED_LINEAR_HISTORY')],
        ['SQUASH', 'squash', repository.squashMergeAllowed],
        ['REBASE', 'rebase', repository.rebaseMergeAllowed],
    ]
    return allowed
        .filter(([name, , isAllowed]) => isAllowed && rules.every(({ parameters }) => parameters?.allowedMergeMethods?.includes(name) ?? true))
        .sort(([a], [b]) => Number(b === repository.viewerDefaultMergeMethod) - Number(a === repository.viewerDefaultMergeMethod))
        .map(([, method]) => method)
}

/** @param needsApproval 规则要求有人批准 */
function findBlock(node: MergeNode, known: Known, rules: Rule[], needsApproval: boolean): PullRequestMerge['block'] {
    const { mergeStateStatus: status, baseRepository, baseRef } = node
    if (!['ADMIN', 'MAINTAIN', 'WRITE'].includes(baseRepository?.viewerPermission ?? '')) return 'permission'
    if (known.draft) return 'draft'
    if (known.conflict || status === 'DIRTY') return 'conflict'
    if (node.isInMergeQueue) return 'queued'
    if (node.isMergeQueueEnabled) return 'queue'
    if (known.conflict === undefined || status === 'UNKNOWN') return 'computing'
    if (status === 'BEHIND') return 'behind'
    const isAllowed = ['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(status)
    // 不认识的也当作不让合，不能让人以为可以
    if (!isAllowed && status !== 'BLOCKED') return 'other'
    // 能绕过规则的人，GitHub 可能直接说可以。规则没满足的话，不在 App 里替他绕
    if (isAllowed && !node.viewerCanMergeAsAdmin) return undefined

    const old = baseRef?.refUpdateRule
    const required = new Set([...(old?.requiredStatusCheckContexts ?? []).filter((name) => name !== null), ...rules.flatMap(({ parameters }) => parameters?.requiredStatusChecks?.map(({ context }) => context) ?? [])])
    const results = known.checks.filter(({ name }) => required.has(name)).map(({ result }) => result)
    if (results.some((result) => result === 'failed' || result === 'cancelled')) return 'checks'
    // 还没有出现的也算：刚推上去，或者要等别的先跑完。没有全读到的话，可能只是没读到
    if (results.some((result) => result === 'running' || result === 'waiting') || (!known.cut && [...required].some((name) => !known.checks.some((check) => check.name === name)))) return 'running'
    // 不要求批准的仓库里，有人要求改也只是提醒
    if ((!isAllowed || needsApproval) && known.decision === 'CHANGES_REQUESTED') return 'changes'
    if (known.decision === 'REVIEW_REQUIRED') return 'review'
    if (known.unresolved > 0 && (old?.requiresConversationResolution || rules.some(({ parameters }) => parameters?.requiredReviewThreadResolution))) return 'comments'
    return isAllowed ? undefined : 'other'
}
