import type { ProjectPullRequests, PullRequestCheck, PullRequestFix, PullRequestInfo, PullRequestReview } from '@agent-home/core'
import type { ChatItem } from '../chat/chatState.ts'

/** PR 的检查和审查怎么说、用什么颜色。文字和颜色的规则见设计稿的“看 PR 的检查和审查” */

/** bad 是有问题，warn 是等用户处理，ok 是好了，别的是灰的 */
export type Tone = 'bad' | 'warn' | 'ok' | 'ink-2' | 'ink-3'
export type Status = { text: string; tone: Tone; icon?: 'x' | 'check' | 'spinner' }

export const count = (number: number, one: string): string => `${number} ${one}${number === 1 ? '' : 's'}`
const countChecks = ({ checks }: Pick<PullRequestInfo, 'checks'>, ...results: PullRequestCheck['result'][]): number => checks.filter(({ result }) => results.includes(result)).length
const has = ({ reviews }: PullRequestInfo, said: PullRequestReview['said']): boolean => reviews.some((review) => review.said === said)

export const failedChecks = (pr: PullRequestInfo): number => countChecks(pr, 'failed')
/** 还有检查没跑完 */
export const isChecking = (pr: PullRequestInfo): boolean => !pr.state && countChecks(pr, 'running', 'waiting') > 0

/** 检查用一句话说。一项都没有时是 undefined。取消的不算过 */
export function describeChecks(pr: PullRequestInfo): Status | undefined {
    if (countChecks(pr, 'failed') > 0) return { text: 'Checks failed', tone: 'bad', icon: 'x' }
    if (countChecks(pr, 'running', 'waiting') > 0) return { text: 'Checks running', tone: 'ink-2', icon: 'spinner' }
    if (countChecks(pr, 'cancelled') > 0) return { text: 'Checks cancelled', tone: 'bad', icon: 'x' }
    return countChecks(pr, 'passed') > 0 ? { text: 'Checks passed', tone: 'ok', icon: 'check' } : undefined
}

/** 审查用一句话说。没有请人审，也没有人审过时是 undefined。别人的 PR 要改，不用你处理，所以不用橙色 */
export function describeReviews(pr: PullRequestInfo): Status | undefined {
    // 别人的 PR 上，请你审的最要紧，就算已经有人要求改了
    if (pr.reviews.some(({ you, said }) => you && said === 'asked')) return { text: 'Your review requested', tone: 'warn' }
    if (has(pr, 'changes')) return { text: 'Changes requested', tone: pr.by === undefined ? 'warn' : 'ink-2' }
    if (pr.needsReview) return { text: 'Waiting for review', tone: 'ink-2' }
    if (has(pr, 'approved')) return { text: 'Approved', tone: 'ok', icon: 'check' }
    return has(pr, 'asked') ? { text: 'Waiting for review', tone: 'ink-2' } : undefined
}

/** 只能写一句时写最要紧的：先是要处理的，再是在等的，最后是好了的 */
export function describeStatus(pr: PullRequestInfo): Status {
    if (pr.state) return pr.state === 'merged' ? { text: 'Merged', tone: 'ok' } : { text: 'Closed', tone: 'ink-2' }
    const [checks, reviews] = [describeChecks(pr), describeReviews(pr)]
    if (pr.conflict) return { text: 'Conflicts', tone: 'bad' }
    if (checks?.tone === 'bad') return { text: checks.text, tone: 'bad' }
    if (has(pr, 'changes') && reviews) return { text: reviews.text, tone: reviews.tone }
    if (checks?.icon === 'spinner') return { text: checks.text, tone: checks.tone }
    if (pr.unresolved > 0) return { text: count(pr.unresolved, 'comment'), tone: 'ink-2' }
    if (pr.draft) return { text: 'Draft', tone: 'ink-3' }
    const { text, tone } = reviews ?? checks ?? { text: 'Open', tone: 'ink-2' }
    return { text, tone }
}

/** 有几个时写哪一个的状态 */
const URGENCY: Tone[] = ['bad', 'warn', 'ink-2', 'ink-3', 'ok']
export function mostUrgent(prs: PullRequestInfo[]): PullRequestInfo | undefined {
    return [...prs].sort((a, b) => URGENCY.indexOf(describeStatus(a).tone) - URGENCY.indexOf(describeStatus(b).tone))[0]
}

/** 侧栏上的数：你自己开的里面，检查没过、有冲突，或者有人要求改的。草稿还没写完，不算；检查被取消了的也不算，没有什么可以修的，重新跑就行 */
export function countToFix({ items, listed }: Pick<ProjectPullRequests, 'items' | 'listed'>): number {
    return items.filter((pr) => listed.includes(pr.key) && pr.by === undefined && !pr.state && !pr.draft && (pr.conflict === true || failedChecks(pr) > 0 || has(pr, 'changes'))).length
}

/** 列表里的，自己开的和别人开的分开，最近有动静的在前。读列表以后又合并了的不列 */
export function listOpen({ items, listed }: Pick<ProjectPullRequests, 'items' | 'listed'>): { mine: PullRequestInfo[]; others: PullRequestInfo[] } {
    const open = items.filter((pr) => listed.includes(pr.key) && !pr.state).sort((a, b) => b.updatedAt - a.updatedAt || b.number - a.number)
    return { mine: open.filter(({ by }) => by === undefined), others: open.filter(({ by }) => by !== undefined) }
}

/** 一个会话的 PR。place 是它在哪个文件夹里做的 */
export type ChatPull = { pr: PullRequestInfo; place: ProjectPullRequests['chats'][number] }
/** 还开着的在前，后开的在前。kept 是刚在这里合并的，右边那一栏关掉之前留在原来的位置，不然它会突然跑到最后面 */
export function pullsOfChat({ items, chats }: Pick<ProjectPullRequests, 'items' | 'chats'>, sessionId: string | undefined, kept: ReadonlySet<string> = new Set()): ChatPull[] {
    const found = chats.flatMap((place) => {
        const pr = place.sessionId === sessionId ? items.find(({ key }) => key === place.key) : undefined
        return pr ? [{ pr, place }] : []
    })
    const isDone = ({ pr }: ChatPull): number => Number(pr.state !== undefined && !(pr.state === 'merged' && kept.has(pr.key)))
    return found.sort((a, b) => isDone(a) - isDone(b) || b.pr.createdAt - a.pr.createdAt)
}

/** 编号前面要不要写仓库。两个仓库同名时写全 */
export function nameOf({ repository, number }: PullRequestInfo, { several, items }: Pick<ProjectPullRequests, 'several' | 'items'>): string {
    if (!several) return `#${number}`
    const short = (full: string): string => full.slice(full.lastIndexOf('/') + 1)
    const isTaken = items.some((item) => item.repository.toLowerCase() !== repository.toLowerCase() && short(item.repository).toLowerCase() === short(repository).toLowerCase())
    return `${isTaken ? repository : short(repository)} #${number}`
}

/** 没过的在最前面，过了的在最后 */
const ORDER: PullRequestCheck['result'][] = ['failed', 'cancelled', 'running', 'waiting', 'passed', 'skipped']
/** 都过了的超过这么多个就收成一行 */
const PASSED_SHOWN = 5
export function groupChecks({ checks }: Pick<PullRequestInfo, 'checks'>): { shown: PullRequestCheck[]; folded: PullRequestCheck[]; summary: Status } {
    const total = checks.length
    const sorted = [...checks].sort((a, b) => ORDER.indexOf(a.result) - ORDER.indexOf(b.result))
    const done = sorted.filter(({ result }) => result === 'passed' || result === 'skipped')
    const [failed, unfinished, cancelled, skipped] = [countChecks({ checks }, 'failed'), countChecks({ checks }, 'running', 'waiting'), countChecks({ checks }, 'cancelled'), countChecks({ checks }, 'skipped')]
    const summary: Status =
        total === 0 ? { text: 'No checks have run', tone: 'ink-3' }
        : failed > 0 ? { text: total === 1 ? 'Failed' : `${failed} of ${total} failed`, tone: 'bad' }
        : unfinished > 0 ? { text: `${total - unfinished} of ${total} finished`, tone: 'ink-2' }
        : cancelled > 0 ? { text: total === 1 ? 'Cancelled' : `${cancelled} of ${total} cancelled`, tone: 'bad' }
        : skipped === total ? { text: total === 1 ? 'Skipped' : `All ${total} skipped`, tone: 'ink-3' }
        : skipped > 0 ? { text: `${total - skipped} passed, ${skipped} skipped`, tone: 'ok' }
        : { text: total === 1 ? 'Passed' : `All ${total} passed`, tone: 'ok' }
    // 还有没过的或者正在跑的，过了的就收起来，免得把下面的审查和评论挤出去
    const isFolded = done.length > (done.length < total ? 1 : PASSED_SHOWN)
    return { shown: isFolded ? sorted.filter((check) => !done.includes(check)) : sorted, folded: isFolded ? done : [], summary }
}

const RESULT: Record<PullRequestCheck['result'], string> = { failed: 'Failed', cancelled: 'Cancelled', running: 'Running', waiting: 'Waiting to start', passed: 'Passed', skipped: 'Skipped' }
export function describeCheck({ result, seconds }: PullRequestCheck): string {
    if (seconds === undefined || (result !== 'failed' && result !== 'passed')) return RESULT[result]
    const minutes = Math.round(seconds / 60)
    const took = seconds < 60 ? `${seconds} sec` : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
    return `${RESULT[result]} ${result === 'failed' ? 'after' : 'in'} ${took}`
}

/** 点了按钮以后，以用户的名字发的话 */
export function fixMessage({ number, branch, into }: PullRequestInfo, what: PullRequestFix['what']): string {
    switch (what) {
        case 'checks':
            return `Fix the failing checks on pull request #${number}.`
        case 'comments':
            return `Address the review comments on pull request #${number}.`
        case 'conflicts':
            return `Resolve the conflicts between ${branch} and ${into}.`
    }
}

/** 那句话下面的一行小字：一起带了什么 */
export function describeSent({ what, count: number }: Pick<Extract<ChatItem, { kind: 'fix-sent' }>, 'what' | 'count'>): string {
    if (what === 'checks') return number === 0 ? 'Sent without the output of the failed checks, which could not be read' : `Sent with the output of ${count(number, 'failed check')}`
    return number === 0 ? 'Sent without the comments, which could not be read' : `Sent with ${count(number, 'comment')}`
}

/** 有没有可以让 bot 去修的 */
export const hasTrouble = (pr: PullRequestInfo): boolean => !pr.state && (pr.conflict === true || failedChecks(pr) > 0 || pr.unresolved > 0 || has(pr, 'changes'))

/** 今天的只写几点，以前的连日期一起写 */
export function formatReadAt(ms: number, now = Date.now()): string {
    const time = new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    return new Date(ms).toDateString() === new Date(now).toDateString() ? time : `${new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`
}

/** 看不到 PR 的仓库，写在列表下面 */
export function describeHidden({ repo, why, where }: ProjectPullRequests['hidden'][number]): string {
    if (why === 'fork') return `${repo} is a fork. Its pull requests are in ${where}, which is not shown here.`
    if (why === 'denied') return `${repo} could not be read. It may have been deleted, or your GitHub account cannot open it.`
    return where === undefined ? `${repo} is not on GitHub, so it has no pull requests here.` : `${repo} is on ${where}. Only pull requests on GitHub are shown here.`
}
