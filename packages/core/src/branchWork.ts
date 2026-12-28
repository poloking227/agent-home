import path from 'node:path'
import type { BranchesWorkedEvent } from './event.ts'
import { git, type Repository } from './gitSnapshot.ts'
import type { PullRequestInfo } from './pullRequests.ts'
import type { HistoryEntry } from './savedSession.ts'

/**
 * 一个会话往哪些分支上提交过，用来找出它的 PR。
 *
 * bot 自己用命令提交和开 PR 时不会告诉我们，所以一轮前后各看一次有哪些分支、停在哪个提交，比较出来。
 * 只看现在的分支不够：它提交完常常又切回原来的分支。
 */

/** 每个分支停在哪个提交 */
export type Tips = {
    /** elsewhere 是别的 worktree 正用着它，那边的事和这个会话没有关系 */
    local: Map<string, { commit: string; committedAt: number; elsewhere: boolean }>
    /** 上次看到时，远程仓库里的分支停在哪里。键是去掉远程仓库名字以后的，几个远程仓库里都有的只留一个 */
    remote: Map<string, Set<string>>
    /** 什么时候看的，秒。git 记的提交时间只到秒 */
    at: number
}

export async function readTips({ root }: Repository, signal: AbortSignal): Promise<Tips> {
    const at = Math.floor(Date.now() / 1000)
    const list = async (refs: string, ...fields: string[]): Promise<string[][]> =>
        (await git(root, ['for-each-ref', `--format=${['refname', ...fields].map((field) => `%(${field})`).join('%00')}`, refs], { signal })).split(/\r?\n/).filter(Boolean).map((line) => line.split('\0'))
    // 远程的可能有上万个，不问提交时间：那要一个个读出来，要好几秒
    const [local, remote] = await Promise.all([list('refs/heads', 'objectname', 'committerdate:unix', 'HEAD', 'worktreepath'), list('refs/remotes', 'objectname')])
    const tips: Tips = { local: new Map(), remote: new Map(), at }
    for (const [name = '', commit = '', committedAt, here, worktree = ''] of local) tips.local.set(name.slice('refs/heads/'.length), { commit, committedAt: Number(committedAt), elsewhere: worktree !== '' && here !== '*' })
    for (const [name = '', commit = ''] of remote) {
        const branch = /^refs\/remotes\/[^/]+\/(.+)$/.exec(name)?.[1]
        if (branch !== undefined) tips.remote.set(branch, (tips.remote.get(branch) ?? new Set()).add(commit))
    }
    return tips
}

/**
 * 这期间提交过、或者推送过的分支。
 * 只是切换分支、拉下来别人的提交不算：拉下来的那些提交是以前做的，时间在这之前
 */
export function findWorked(before: Tips, after: Tips): string[] {
    // 从刚提交好的分支上再新开一个，时间对得上，但是什么都没有提交
    const known = new Set([...[...before.local.values()].map(({ commit }) => commit), ...[...before.remote.values()].flatMap((commits) => [...commits])])
    return [...after.local].flatMap(([branch, { commit, committedAt, elsewhere }]) => {
        if (elsewhere) return []
        const isCommitted = !known.has(commit) && committedAt >= before.at
        // 远程仓库的分支变得和本地的一样，就是推送过了
        const isPushed = after.remote.get(branch)?.has(commit) === true && !before.remote.get(branch)?.has(commit)
        return isCommitted || (isPushed && before.local.get(branch)?.commit === commit) ? [branch] : []
    })
}

/**
 * 有几个仓库时，bot 是在哪个里面开的 PR。命令里写了名字的（比如 cd shop-api && gh pr create）就是那个，都没写的是主文件夹，命令默认在那里运行。
 * commands 是这一轮里开 PR 的命令
 */
export function openedIn(roots: string[], commands: string[]): Set<string> {
    if (commands.length === 0) return new Set()
    if (roots.length === 1) return new Set(roots)
    return new Set(commands.flatMap((command) => {
        const named = roots.filter((root) => command.includes(path.basename(root)))
        return named.length > 0 ? named : roots.slice(0, 1)
    }))
}

/** 一轮结束以后，从一个仓库里找。opened 是 bot 这一轮在这里用命令开过 PR，那就算上现在的分支。没有的是 undefined */
export async function describeWork(repository: Repository, before: Tips, opened: boolean, signal: AbortSignal): Promise<BranchesWorkedEvent | undefined> {
    const branches = new Set(findWorked(before, await readTips(repository, signal)))
    const current = opened ? (await git(repository.root, ['symbolic-ref', '--quiet', 'HEAD'], { signal }).catch(() => '')).trim() : ''
    if (current.startsWith('refs/heads/')) branches.add(current.slice('refs/heads/'.length))
    // 用开始的时间：这一轮里可能已经合并了，用结束的时间就找不到那个 PR 了
    return branches.size > 0 ? { type: 'branches_worked', folder: repository.root, branches: [...branches], at: before.at * 1000 } : undefined
}

/** bot 用命令开了 PR。分支可能早就推送好了，这时上面的办法看不出来，要看它运行了什么 */
export const opensPullRequest = (command: string): boolean => /\bgh(\.exe)?\s+pr\s+create\b/.test(command)

/** 会话做过的一件事。opened 是在 App 里开的 PR，已经知道是哪个仓库的第几个：文件夹的远程仓库以后可能会换 */
export type BranchWork = { folder: string; branch: string; at?: number; opened?: { repository: string; number: number } }

/** 从聊天记录里的一条找出来，不相干的是空的 */
export function toBranchWork(entry: HistoryEntry): BranchWork[] {
    if (entry.type === 'branches_worked') return entry.branches.map((branch) => ({ folder: entry.folder, branch, at: entry.at }))
    // 合并和离开旧分支不是往分支上提交。算进去的话，会认成合并以后在同一个分支上开的下一个 PR
    if (entry.type !== 'git_done' || entry.did === 'merged' || entry.did === 'switched') return []
    const [, repository, number] = (entry.did === 'pull_request' && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(entry.url)) || []
    return [{ folder: entry.folder, branch: entry.branch, ...(entry.at !== undefined && { at: entry.at }), ...(repository !== undefined && { opened: { repository, number: Number(number) } }) }]
}

/**
 * 这件事在哪个 PR 里。known 是这个仓库的 PR。
 * 同一个分支可能先后开过几个：那时还开着的，或者之后开的第一个，里面才有它。没合并就关掉、又重新开了一个的，算后来那个。
 * 不知道是什么时候的，用最新的
 */
export function findPullRequestOf({ branch, at, opened }: BranchWork, known: PullRequestInfo[]): PullRequestInfo | undefined {
    if (opened) return known.find((item) => item.number === opened.number)
    const own = known.filter((item) => !item.fork && item.branch === branch).sort((a, b) => a.createdAt - b.createdAt)
    if (at === undefined) return own.at(-1)
    const later = own.filter((item) => item.closedAt === undefined || item.closedAt >= at)
    return later.find(({ state }) => state !== 'closed') ?? later.at(-1)
}
