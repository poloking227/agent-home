import type { PullRequestState, PushResult, RepositoryState, UncommittedFile } from '@agent-home/core'
import type { ChatItem } from './chatState.ts'

/** 卡片上的一个仓库现在的样子，以及刚才对它做的事有没有做成。没读出来之前是空的，这时卡片上不多什么 */
export type RepositoryView = {
    state?: RepositoryState
    /** 现在的分支有没有 PR，怎么开。还没问到的时候没有，这时不出现开 PR 的按钮，免得开了两个 */
    pr?: PullRequestState
    /** 刚才点了 Commit，但是现在不能提交的原因。unreadable 是仓库读不出来 */
    blocked?: NonNullable<RepositoryState['blocked']> | 'unreadable'
    pushing?: true
    /** 刚才没推上去的原因 */
    problem?: Extract<PushResult, { ok: false }>
    /** 刚做成了什么。推送到了大家共用的分支，或者没有远程仓库时，做完就没有下一步了，但是要让用户知道做成了 */
    done?: { did: 'Committed' | 'Pushed' | 'Switched'; branch: string }
}

/** 这个会话改过这个仓库里的哪些文件，改名的两个名字都算。撤销了的不算 */
export function changedInChat(items: ChatItem[], folder: string): Set<string> {
    return new Set(items.flatMap((item) => (item.kind === 'changes' && item.change.folder === folder && !item.undone ? item.change.files.flatMap(({ path, from }) => (from === undefined ? [path] : [path, from])) : [])))
}

export const isChangedInChat = ({ path, from }: UncommittedFile, changed: ReadonlySet<string>): boolean => changed.has(path) || (from !== undefined && changed.has(from))

/** 要不要有 Commit 按钮：只看这个会话改过的。别的没提交的文件一直都在的话，不能一直催着提交 */
export const canCommit = ({ state }: RepositoryView, changed: ReadonlySet<string>): boolean => Boolean(state?.files.some((file) => isChangedInChat(file, changed)))

/** 刚打开提交的窗口时勾着哪些：这个会话改过的，但是可能写着密钥的不勾 */
export const defaultPicks = ({ files }: RepositoryState, changed: ReadonlySet<string>): string[] => files.filter((file) => !file.secret && isChangedInChat(file, changed)).map(({ path }) => path)

/** 要不要问有没有 PR：要有能开 PR 的分支 */
export const needsPullRequest = ({ branch, shared, site, ahead, pushed }: RepositoryState): boolean => branch !== undefined && !shared && site !== undefined && (ahead > 0 || Boolean(pushed))

/** 卡片最后一行：提交到哪一步了，右边是下一步能做什么 */
export type Progress = { text: string; actions: ('push' | 'create' | 'open')[] }

export const countCommits = (count: number): string => (count === 1 ? '1 commit' : `${count} commits`)

/** 没有要说的时是 undefined */
export function describeProgress({ state, pr, pushing, done }: RepositoryView): Progress | undefined {
    // 停在某个提交上、不在分支上时没有下一步
    if (state?.branch === undefined) return undefined
    const { branch, shared, ahead, pushed, site } = state
    if (pushing) return { text: `Pushing ${branch}`, actions: [] }
    const found = !shared && pr?.how === 'app' ? pr.pr : undefined
    const canCreate = !shared && pr !== undefined && pr.how !== 'none'
    if (found?.merged) return { text: `Pull request #${found.number} was merged into ${found.into}`, actions: ['open'] }
    if (found) return ahead > 0 ? { text: `${countCommits(ahead)} not in pull request #${found.number} yet`, actions: ['push', 'open'] } : { text: `Pull request #${found.number} into ${found.into}`, actions: ['open'] }
    // 在浏览器里开的，推送了才有：那边还没有这个分支时开不了
    if (ahead > 0) return { text: `${countCommits(ahead)} on ${branch}, not pushed yet`, actions: ['push', ...(!shared && pr?.how === 'app' ? (['create'] as const) : [])] }
    if (pushed && !shared) return { text: `${branch} is on ${site}`, actions: canCreate ? ['create'] : [] }
    return done?.branch === branch ? { text: `${done.did} to ${branch}`, actions: [] } : undefined
}

/**
 * 重新读过以后，之前的哪些还算。换了分支、换了远程仓库、又提交了的话，原来的 PR 不算，要重新问：
 * 比如已经合并了的分支上又提交了新的。用户在终端里解决了的，没推上去的原因也要去掉
 */
export function readAgain(before: RepositoryView | undefined, state: RepositoryState): RepositoryView {
    if (!before || before.state?.branch !== state.branch || before.state?.site !== state.site) return { state, ...(before?.pushing && { pushing: true }) }
    const isSame = before.state?.ahead === state.ahead
    return { ...before, state, pr: isSame ? before.pr : undefined, problem: isSame ? before.problem : undefined, blocked: before.blocked && state.blocked }
}

/** 没推上去的说明，提交都还在。反引号里的是命令 */
export function describePushProblem({ problem, output }: NonNullable<RepositoryView['problem']>, { branch, site }: RepositoryState): string {
    switch (problem) {
        case 'behind':
            return `${site} has newer commits on ${branch}, so nothing was pushed. Ask the bot to bring them in, then push again.`
        case 'login':
            return `Git could not sign in to ${site}. Run \`git push\` once in a terminal and sign in there, then push again.`
        case 'refused':
            return `${site} does not accept pushes to ${branch}. Ask the bot to move the commit to a new branch.`
        case 'declined':
            return `${site} did not accept the commits, so nothing was pushed. This is what it said:`
        case 'moved':
            return 'This folder is on another branch now, so nothing was pushed. Check the branch, then push again.'
        case 'failed':
            return output === undefined ? 'The commit is safe on this computer, but it could not be pushed. Check your connection, then push again.' : 'The commit is safe on this computer, but it could not be pushed. This is what Git said:'
    }
}

export const BLOCKED: Record<NonNullable<RepositoryView['blocked']>, string> = {
    busy: 'A bot is still working here. Wait until it finishes, then try again.',
    merging: 'This repository is in the middle of a merge. Finish it first, or ask the bot to.',
    unreadable: 'This repository could not be read. Check that you can open its folder, then try again.',
}
