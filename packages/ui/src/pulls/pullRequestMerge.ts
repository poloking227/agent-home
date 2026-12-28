import type { LeaveResult, MergeBlock, MergeDraft, MergeMethod, MergeResult, PullRequestFolder, PullRequestInfo } from '@agent-home/core'
import { count, type Tone } from './pullRequestView.ts'

/** 能不能合并、合并以后怎样，用什么话说。规则见设计稿的“合并 PR” */

/** 没合成的原因，和什么时候知道的 */
export type MergeFailure = Extract<MergeResult, { ok: false }> & { at: number }
/** 在这里合并一个 PR 到哪一步了。doing 是正在合并，或者在看上次合了没有；draft 是最近一次要怎么合；kept 是合好了，但是 GitHub 上的分支没有删成 */
export type MergeProgress = { doing?: 'merge' | 'check'; draft?: MergeDraft; failure?: MergeFailure; kept?: true }

/** 选项、按钮上的字，和会怎样 */
export const METHODS: Record<MergeMethod, { option: string; button: string; about: (pr: PullRequestInfo) => string }> = {
    merge: { option: 'Create a merge commit', button: 'Merge', about: ({ merge, into }) => (merge?.commits === 1 ? `Keeps the commit and adds one that joins it to ${into}.` : `Keeps the ${merge?.commits} commits and adds one that joins them to ${into}.`) },
    squash: { option: 'Squash into one commit', button: 'Squash and merge', about: ({ merge, into }) => `${merge?.commits === 1 ? 'Adds one commit' : `Turns the ${merge?.commits} commits into one`} on ${into}${merge?.squashTitle === undefined ? '' : `, called “${merge.squashTitle}”`}.` },
    rebase: { option: 'Rebase', button: 'Rebase and merge', about: ({ merge, into }) => `Adds ${merge?.commits === 1 ? 'the commit' : `the ${merge?.commits} commits one by one`} to the end of ${into}, without a merge commit.` },
}

/** 小标题后面的一句话。more 是还要多说的，写在下面 */
type Said = { text: string; tone: Tone; more?: string }

const shortName = ({ repository }: PullRequestInfo): string => repository.slice(repository.lastIndexOf('/') + 1)

/** 冲突和草稿列表里也会读，可能比 merge 新 */
export const blockOf = (pr: PullRequestInfo): MergeBlock | undefined => (pr.merge?.block === 'permission' ? 'permission' : pr.draft ? 'draft' : pr.conflict ? 'conflict' : pr.merge?.block)

export function describeBlock(block: MergeBlock, pr: PullRequestInfo): Said {
    const { branch, into, merge } = pr
    switch (block) {
        case 'permission':
            return { text: 'You do not have permission', tone: 'ink-3', more: `Only people who can write to ${shortName(pr)} can merge.` }
        case 'draft':
            return { text: 'Still a draft', tone: 'ink-3', more: 'Mark it as ready for review on GitHub first.' }
        case 'conflict':
            return { text: 'Resolve the conflicts first', tone: 'bad' }
        case 'computing':
            return { text: 'GitHub is still checking for conflicts', tone: 'ink-2' }
        case 'checks':
            return { text: 'Required checks failed', tone: 'bad' }
        case 'running':
            return { text: 'Waiting for required checks', tone: 'ink-2' }
        case 'changes':
            return { text: 'The requested changes have to be approved first', tone: 'ink-2' }
        case 'review':
            return { text: `Needs ${count(merge?.approvals ?? 1, 'more approval')}`, tone: 'ink-2' }
        case 'comments':
            return { text: 'Comments have to be resolved first', tone: 'ink-2' }
        case 'behind':
            return { text: `${into} has newer commits`, tone: 'ink-2', more: `This repository wants them in ${branch} first. Update the branch on GitHub, then the checks run again.` }
        case 'queue':
            return { text: `${into} uses a merge queue`, tone: 'ink-2', more: 'Add it to the queue on GitHub.' }
        case 'queued':
            return { text: 'In the merge queue', tone: 'ink-2', more: 'GitHub merges it when its turn comes.' }
        case 'other':
            return { text: 'GitHub does not allow it yet', tone: 'ink-2', more: 'Open it on GitHub to see why.' }
    }
}

/** GitHub 让合，但是合之前要知道的。text 写在窗口里，short 写在按钮左边，最要紧的在前 */
export function findRisks({ checks, reviews, unresolved }: PullRequestInfo): { text: string; short: string; tone: Tone }[] {
    const number = (...results: string[]): number => checks.filter(({ result }) => results.includes(result)).length
    const [failed, cancelled, running] = [number('failed'), number('cancelled'), number('running', 'waiting')]
    const asked = reviews.filter(({ said }) => said === 'changes').map(({ who, you }, index) => (!you ? who : index > 0 ? 'you' : 'You'))
    return [
        ...(failed > 0 ? [{ text: `${count(failed, 'check')} failed.`, short: `${count(failed, 'check')} failed`, tone: 'bad' as const }] : []),
        ...(cancelled > 0 ? [{ text: `${count(cancelled, 'check')} ${cancelled === 1 ? 'was' : 'were'} cancelled.`, short: `${count(cancelled, 'check')} cancelled`, tone: 'bad' as const }] : []),
        ...(running > 0 ? [{ text: `${count(running, 'check')} ${running === 1 ? 'is' : 'are'} still running.`, short: 'Checks are still running', tone: 'ink-2' as const }] : []),
        ...(asked.length > 0 ? [{ text: `${asked.join(' and ')} asked for changes.`, short: 'Changes were requested', tone: 'ink-2' as const }] : []),
        ...(unresolved > 0 ? [{ text: `${count(unresolved, 'comment')} ${unresolved === 1 ? 'is' : 'are'} not resolved.`, short: `${count(unresolved, 'comment')} not resolved`, tone: 'ink-2' as const }] : []),
    ]
}

/** 上次没合成的原因现在还算不算。说不准合了没有的，之后又读到过就知道了；又推了新的提交，也不用再说上次的 */
export function currentFailure({ failure }: MergeProgress, pr: PullRequestInfo): MergeFailure | undefined {
    if (failure?.problem === 'unsure' && pr.readAt > failure.at) return undefined
    if (failure?.problem === 'moved' && pr.head !== failure.head) return undefined
    return failure
}

const FAILED: Record<MergeFailure['problem'], string> = {
    moved: 'Not merged, because new commits were pushed',
    retargeted: 'Not merged, because it goes into another branch now',
    blocked: 'Not merged, because something changed',
    refused: 'GitHub did not merge it',
    offline: 'Not merged, because GitHub could not be reached',
    unsure: 'Not known whether it was merged',
    open: 'It was not merged',
}

/** 按钮左边写什么，能不能点。isReady 是都好了，这时按钮才是黑色的。missing 是这台电脑上还有改动不在 PR 里，还没看完时是 undefined */
export function describeMerge(pr: PullRequestInfo, { old, missing, progress }: { old: boolean; missing: boolean | undefined; progress: MergeProgress }): Said & { canMerge: boolean; isReady: boolean } {
    const no = { canMerge: false, isReady: false }
    if (progress.doing) return { text: progress.doing === 'merge' ? 'Merging' : 'Checking whether it was merged', tone: 'ink-2', ...no }
    if (old) return { text: 'GitHub could not be reached', tone: 'ink-3', ...no }
    const block = blockOf(pr)
    if (block) return { ...describeBlock(block, pr), ...no }
    // 刚点开，还没问到
    if (!pr.merge || pr.head === undefined) return { text: 'Asking GitHub', tone: 'ink-3', ...no }
    if (missing === undefined) return { text: 'Checking this computer', tone: 'ink-3', ...no }
    const failure = currentFailure(progress, pr)
    if (failure) return { text: FAILED[failure.problem], tone: 'bad', canMerge: true, isReady: false }
    const [risk] = findRisks(pr)
    if (risk) return { text: `${risk.short}, but GitHub allows it`, tone: risk.tone, canMerge: true, isReady: false }
    return missing ? { text: 'Ready, but without your latest changes', tone: 'ink-2', canMerge: true, isReady: false } : { text: 'Ready', tone: 'ok', canMerge: true, isReady: true }
}

/** 窗口里写的，没合成的原因。refused 下面是 GitHub 的原话，moved 下面是新的提交 */
export function describeFailure(failure: MergeFailure, pr: PullRequestInfo): string {
    switch (failure.problem) {
        case 'moved':
            return failure.rewritten ? 'The commits on this branch were replaced while the window was open, so nothing was merged. These are the latest ones:' : 'Someone pushed to this branch while the window was open, so nothing was merged. This is new:'
        case 'retargeted':
            return `This pull request goes into ${pr.into} now, so nothing was merged. If that is right, merge again.`
        case 'blocked':
            if (failure.block === 'computing') return 'GitHub was still checking for conflicts, so nothing was merged. Try again in a moment.'
            // 之后又读到过的话，现在的原因可能不一样了，写当时的
            return failure.block ? `Something changed while the window was open, so nothing was merged. ${describeBlock(failure.block, pr).text}.` : 'This way of merging is not allowed any more, so nothing was merged. Choose how to merge again.'
        case 'refused':
            return 'GitHub did not merge it. This is what it said:'
        case 'offline':
            return 'GitHub could not be reached, so nothing was merged. Check your connection, then try again.'
        case 'unsure':
            return 'GitHub did not answer, so it is not known whether this was merged. Check again before you do anything else.'
        case 'open':
            return 'It was not merged. You can merge it now.'
    }
}

/** 合并时带不进去的：没提交的、没推送的，和 bot 正在改的。where 是哪里的文件，比如 changed in this chat；unknown 是没看成这台电脑上的 */
export function describeLeftOut({ files, commits, where, busy, unknown }: { files: number; commits: number; where: string; busy?: string; unknown?: boolean }): string[] {
    return [
        ...(unknown ? ['The folder on this computer could not be checked. Changes that are not pushed are not included.'] : []),
        ...(files > 0 ? [`${count(files, 'file')} ${where} ${files === 1 ? 'is' : 'are'} not committed, so ${files === 1 ? 'it is' : 'they are'} not included.`] : []),
        ...(commits > 0 ? [`${count(commits, 'commit')} made here ${commits === 1 ? 'is' : 'are'} not pushed, so ${commits === 1 ? 'it is' : 'they are'} not included.`] : []),
        ...(busy === undefined ? [] : [`${busy} is still working. What it changes now is not included.`]),
    ]
}

/** 合并以后，这台电脑上的文件夹。row 是下面那一行，isDone 时前面有一个勾；button 没有就没有按钮 */
type Tidy = { text: string; tone: Tone; row: string; rowTone: Tone; isDone?: true; output?: string; button?: { text: string; enabled: boolean } }

/** 还没整理。name 是文件夹的名字，shorten 用来显示完整的路径 */
export function describeFolder({ branch, into }: PullRequestInfo, { files, own, blocked, elsewhere }: PullRequestFolder, name: string, shorten: (path: string) => string): Tidy {
    const why =
        blocked === 'busy' ? 'A bot is still working here. Wait until it finishes.'
        : blocked === 'merging' ? 'This repository is in the middle of a merge. Finish it first, or ask the bot to.'
        : files > 0 ? `${count(files, 'file')} here ${files === 1 ? 'is' : 'are'} not committed. Commit ${files === 1 ? 'it' : 'them'} first, so nothing gets lost.`
        : elsewhere !== undefined ? `${into} is already open in ${shorten(elsewhere)}, so this folder cannot switch to it.`
        : undefined
    const plan =
        own === undefined ? `Updates ${into}, then deletes ${branch} here if everything on it is in this pull request.`
        : own > 0 ? `Updates ${into}. ${branch} stays here, because ${count(own, 'commit')} on it ${own === 1 ? 'is' : 'are'} not in this pull request.`
        : `Updates ${into}, then deletes ${branch} here. Nothing is lost.`
    return { text: `${name} is still on ${branch}`, tone: 'ink-2', row: why ?? plan, rowTone: 'ink-2', button: { text: `Switch to ${into}`, enabled: why === undefined } }
}

/** 点了以后。没切过去、只是和看到的不一样了的，重新读一次就行，不在这里 */
export function describeLeft({ branch, into }: PullRequestInfo, result: Exclude<LeaveResult, { problem: 'changed' }>, name: string): Tidy {
    const now = `${name} is on ${into} now`
    if (result.ok) return { text: now, tone: 'ok', row: `${into} is up to date. ${branch} ${result.kept ? 'is still here' : 'was deleted here'}.`, rowTone: 'ink-2', isDone: true }
    const output = result.problem === 'failed' ? result.output : undefined
    const what = output === undefined ? 'Try again, or run Git in a terminal to see why.' : 'This is what Git said:'
    if (result.problem === 'gone') return { text: `${name} is still on ${branch}`, tone: 'ink-2', row: `${into} is not on GitHub any more, so there is nothing to switch to.`, rowTone: 'ink-2' }
    if (!result.switched) return { text: `${name} is still on ${branch}`, tone: 'ink-2', row: `Git could not switch to ${into}. ${what}`, rowTone: 'bad', output, button: { text: `Switch to ${into}`, enabled: true } }
    if (result.problem === 'diverged') return { text: now, tone: 'ink-2', row: `${into} here has commits that are not on GitHub, so it was not updated. ${branch} is still here. Ask the bot to bring ${into} up to date.`, rowTone: 'bad' }
    const row = result.problem === 'offline' ? `GitHub could not be reached, so ${into} is not up to date yet. ${branch} is still here.` : `${into} could not be updated. ${branch} is still here. ${what}`
    return { text: now, tone: 'ink-2', row, rowTone: 'bad', output, button: { text: 'Try again', enabled: true } }
}
