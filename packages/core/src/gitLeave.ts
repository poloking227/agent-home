import { git, type Repository } from './gitSnapshot.ts'
import { withoutPassword } from './gitPush.ts'
import { writeGit } from './gitWrite.ts'
import type { LeaveResult, PullRequestFolder, PullRequestInfo } from './pullRequests.ts'
import { countCommits, isMerging, readBranch } from './repositoryState.ts'
import type { Finished } from './runCommand.ts'

/** PR 合并以后，这台电脑上停在它的分支上的文件夹：切到目标分支，更新，删掉旧分支。只在用户点了按钮以后才做 */

const READ_LIMIT_MS = 15_000
const FETCH_LIMIT_MS = 5 * 60_000
/** 切换分支后面可能跟着用户自己的 hook，比如重新安装依赖 */
const SWITCH_LIMIT_MS = 5 * 60_000

type Pull = Pick<PullRequestInfo, 'number' | 'branch' | 'into' | 'head'>

const quick = (): { signal: AbortSignal } => ({ signal: AbortSignal.timeout(READ_LIMIT_MS) })
const succeeds = (repository: Repository, ...args: string[]): Promise<boolean> => git(repository.root, args, quick()).then(() => true, () => false)
/** 本地有没有这个提交。squash 以后不能看它在不在目标分支里，只能和 PR 自己最后的提交比 */
const hasCommit = (repository: Repository, commit: string): Promise<boolean> => succeeds(repository, 'cat-file', '-e', `${commit}^{commit}`)
const hasBranch = (repository: Repository, branch: string): Promise<boolean> => succeeds(repository, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`)

/** 停在这个 PR 的分支上时才有。整个仓库都看，不只是项目的那个子文件夹：切换分支会动到全部 */
export async function readPullRequestFolder(repository: Repository, { branch, into, head }: Pull): Promise<PullRequestFolder | undefined> {
    const signal = AbortSignal.timeout(READ_LIMIT_MS)
    if ((await readBranch(repository, signal)).branch !== branch) return undefined
    const [files, merging, elsewhere, own] = await Promise.all([countUncommitted(repository), isMerging(repository), findWorktree(repository, into), countOwn(repository, 'HEAD', head)])
    return { folder: repository.root, files, ...(own !== undefined && { own }), ...(merging && { blocked: 'merging' }), ...(elsewhere !== undefined && { elsewhere }) }
}

/** 停在哪个提交上，有几个提交不在 PR 里。本地没有 PR 最后的提交时说不准，是 undefined */
async function countOwn(repository: Repository, from: string, head: string | undefined): Promise<number | undefined> {
    if (head === undefined || !(await hasCommit(repository, head))) return undefined
    return countCommits(repository, from, [head], AbortSignal.timeout(READ_LIMIT_MS))
}

/** 没提交的有几个，新建的也算，git 忽略的不算。改名的后面跟着原来的名字，不能多算一个 */
async function countUncommitted({ root }: Repository): Promise<number> {
    const fields = (await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], quick())).split('\0').filter(Boolean)
    let count = 0
    for (let i = 0; i < fields.length; i++, count++) if (/^(R|C|.R|.C)/.test(fields[i] ?? '')) i++
    return count
}

/** 这个分支已经在哪个别的 worktree 里打开着 */
async function findWorktree({ root }: Repository, branch: string): Promise<string | undefined> {
    const list = (await git(root, ['worktree', 'list', '--porcelain'], quick())).split(/\r?\n\r?\n/)
    const found = list.find((item) => item.split(/\r?\n/).includes(`branch refs/heads/${branch}`))
    return found === undefined ? undefined : /^worktree (.+)$/m.exec(found)?.[1]
}

/**
 * 切到目标分支、更新、删掉旧分支。上次切过去了但是没更新成的，再叫一次接着做。
 * 旧分支上有不在 PR 里的提交、或者说不准时，留着它，什么都不会丢
 */
export async function leavePullRequestBranch(repository: Repository, pull: Pull, searchPath: string): Promise<LeaveResult> {
    const { branch, into, head, number } = pull
    const write = (args: string[], timeout: number): Promise<Finished> => writeGit(repository, args, { searchPath, timeout })
    let switched = false
    const fail = (problem: 'failed' | 'offline' | 'diverged', output = ''): LeaveResult => {
        const text = withoutPassword(output.trim())
        const more = text === '' ? {} : { output: text }
        return switched ? { ok: false, switched, problem, ...more } : { ok: false, switched, problem: 'failed', ...more }
    }
    try {
        const { branch: current, remote } = await readBranch(repository, AbortSignal.timeout(READ_LIMIT_MS))
        switched = current === into
        if (!switched) {
            // 用户看到以后可能又变了，再看一次
            const now = await readPullRequestFolder(repository, pull)
            if (!now || now.files > 0 || now.blocked || now.elsewhere !== undefined) return { ok: false, switched: false, problem: 'changed' }
        }
        if (!remote) return fail('failed', 'There is no remote to update from.')

        // 先拿新的再切：这台电脑上可能还没有目标分支。拿不到时照样切，只是没更新
        const latest = `refs/remotes/${remote.name}/${into}`
        const fetched = await write(['fetch', '--quiet', remote.name, `+refs/heads/${into}:${latest}`], FETCH_LIMIT_MS).catch((error: unknown) => ({ code: null, output: String(error) }))
        if (!switched) {
            const isNew = !(await hasBranch(repository, into))
            const { output } = await write(isNew ? ['checkout', '--quiet', '-b', into, '--track', latest] : ['checkout', '--quiet', into, '--'], SWITCH_LIMIT_MS)
            // 不看退出码：切换以后运行的 hook 出错时，已经切过去了
            switched = (await readBranch(repository, AbortSignal.timeout(READ_LIMIT_MS))).branch === into
            if (!switched) return fail('failed', output)
        }
        if (fetched.code !== 0) return fail('offline', fetched.output)
        // 只往前走，不会产生合并，也不会盖掉没推送的提交
        const updated = await write(['merge', '--quiet', '--ff-only', latest], SWITCH_LIMIT_MS)
        if (!(await succeeds(repository, 'merge-base', '--is-ancestor', latest, 'HEAD'))) {
            const isAhead = (await countCommits(repository, 'HEAD', [latest], AbortSignal.timeout(READ_LIMIT_MS))) > 0
            return isAhead ? fail('diverged') : fail('failed', updated.output)
        }
        return (await deleteBranch(repository, branch, head, number, remote.name, write)) ? { ok: true } : { ok: true, kept: true }
    } catch (error) {
        console.error('[git] leaving the merged branch failed:', withoutPassword(String(error)))
        return fail('failed', error instanceof Error ? error.message : '')
    }
}

/** 返回旧分支还在不在：删了，或者本来就没有了，是 true。只删里面的提交都在 PR 里的 */
async function deleteBranch(repository: Repository, branch: string, head: string | undefined, number: number, remote: string, write: (args: string[], timeout: number) => Promise<Finished>): Promise<boolean> {
    if (!(await hasBranch(repository, branch))) return true
    if (head === undefined) return false
    // PR 最后的提交可能是在别处推上去的，这里还没有。分支在 GitHub 上已经删了，也能从 PR 那里拿到
    if (!(await hasCommit(repository, head))) await write(['fetch', '--quiet', remote, `refs/pull/${number}/head`], FETCH_LIMIT_MS)
    const tip = (await git(repository.root, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`], quick())).trim()
    if ((await countOwn(repository, tip, head)) !== 0 || (await findWorktree(repository, branch)) !== undefined) return false
    // 写明删的时候要还停在这个提交上，这期间在终端里又提交了的话就不删。git branch -D 不管这个
    const { code } = await write(['update-ref', '-d', `refs/heads/${branch}`, tip], READ_LIMIT_MS)
    if (code !== 0) return false
    // 记着上游是哪个的设定也去掉，和 git branch -D 一样。没有时会失败，不要紧
    await write(['config', '--remove-section', `branch.${branch}`], READ_LIMIT_MS)
    return true
}
