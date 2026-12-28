import { git, type Repository } from './gitSnapshot.ts'
import { withoutPassword } from './gitPush.ts'
import { resolveHost, writeGit } from './gitWrite.ts'
import type { LeaveResult, PullRequestFolder, PullRequestInfo } from './pullRequests.ts'
import { parseRemote } from './remote.ts'
import { countCommits, isMerging, readBranch } from './repositoryState.ts'
import type { Finished } from './runCommand.ts'

/** PR 合并以后，这台电脑上停在它的分支上的文件夹：切到目标分支，更新，删掉旧分支。只在用户点了按钮以后才做 */

const READ_LIMIT_MS = 15_000
const FETCH_LIMIT_MS = 5 * 60_000
/** 切换分支后面可能跟着用户自己的 hook，比如重新安装依赖 */
const SWITCH_LIMIT_MS = 5 * 60_000

type Pull = Pick<PullRequestInfo, 'number' | 'branch' | 'into' | 'head'>
type LeaveOptions = {
    searchPath: string
    /** 从哪个远程仓库更新，见 findFetchRemote */
    remote: string
}

const quick = (): { signal: AbortSignal } => ({ signal: AbortSignal.timeout(READ_LIMIT_MS) })
/** 本地有没有这个提交。squash 以后不能看它在不在目标分支里，只能和 PR 自己最后的提交比 */
const hasCommit = (repository: Repository, commit: string): Promise<boolean> => git(repository.root, ['cat-file', '-e', `${commit}^{commit}`], quick()).then(() => true, () => false)
const isAncestor = (repository: Repository, older: string, newer: string): Promise<boolean> => git(repository.root, ['merge-base', '--is-ancestor', older, newer], quick()).then(() => true, () => false)

/** 一个引用停在哪个提交，没有时是 undefined。读不出来时抛出错误：不能当成没有了 */
async function readTip(repository: Repository, ref: string): Promise<string | undefined> {
    const lines = (await git(repository.root, ['for-each-ref', '--format=%(refname) %(objectname)', ref], quick())).split(/\r?\n/)
    return lines.find((line) => line.startsWith(`${ref} `))?.slice(ref.length + 1)
}

/** 从哪个远程仓库能拿到 name 的更新，比如 acme/web。推送和拉取的地址可能是两个仓库，从 fork 更新的话就错了 */
export async function findFetchRemote(repository: Repository, name: string): Promise<string | undefined> {
    const remotes = (await git(repository.root, ['remote'], quick())).split(/\r?\n/).filter(Boolean)
    // 一般就是 origin，先看它
    for (const remote of remotes.sort((a, b) => Number(b === 'origin') - Number(a === 'origin'))) {
        const url = (await git(repository.root, ['remote', 'get-url', remote], quick()).catch(() => '')).trim()
        const { ssh, host, path } = parseRemote(remote, url)
        if (path?.toLowerCase() === name.toLowerCase() && host !== undefined && (ssh ? await resolveHost(host) : host) === 'github.com') return remote
    }
    return undefined
}

/**
 * 停在这个 PR 的分支上的文件夹，或者只是有这个分支的。整个仓库都看，不只是项目的那个子文件夹：切换分支会动到全部。
 * 没有这个分支时是 undefined
 */
export async function readPullRequestFolder(repository: Repository, { branch, into, head }: Pull, searchPath: string): Promise<PullRequestFolder | undefined> {
    const current = await readBranch(repository, AbortSignal.timeout(READ_LIMIT_MS))
    const tip = await readTip(repository, `refs/heads/${branch}`)
    if (tip === undefined) return undefined
    const known = current.remote && (await readTip(repository, `refs/remotes/${current.remote.name}/${branch}`))
    const [own, ahead] = await Promise.all([countOwn(repository, tip, head), countCommits(repository, tip, [known ?? '--remotes'], AbortSignal.timeout(READ_LIMIT_MS))])
    const commits = { folder: repository.root, ...(own !== undefined && { own }), ahead }
    if (current.branch !== branch) return { ...commits, away: true, files: 0 }
    const [files, merging, elsewhere] = await Promise.all([countUncommitted(repository, searchPath), isMerging(repository), findWorktree(repository, into)])
    return { ...commits, files, ...(merging && { blocked: 'merging' }), ...(elsewhere !== undefined && { elsewhere }) }
}

/** 停在哪个提交上，有几个提交不在 PR 里。本地没有 PR 最后的提交时说不准，是 undefined */
async function countOwn(repository: Repository, from: string, head: string | undefined): Promise<number | undefined> {
    if (head === undefined || !(await hasCommit(repository, head))) return undefined
    return countCommits(repository, from, [head], AbortSignal.timeout(READ_LIMIT_MS))
}

/**
 * 没提交的有几个，新建的也算，git 忽略的不算。改名的后面跟着原来的名字，不能多算一个。
 * 要用用户自己的设定来看：不用 Git LFS 的话，它的文件看起来都像改过
 */
async function countUncommitted(repository: Repository, searchPath: string): Promise<number> {
    const { code, stdout, output } = await writeGit(repository, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { searchPath, timeout: READ_LIMIT_MS })
    if (code !== 0) throw new Error(withoutPassword(output))
    const fields = stdout.split('\0').filter(Boolean)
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

/** 连不上。没有登录、没有权限的不算，那要看 git 的原话 */
const OFFLINE = /could not resolve host|connection (timed out|refused|reset)|network is unreachable|no route to host|operation timed out|failed to connect|did not finish within/i

/**
 * 切到目标分支、更新、删掉旧分支。上次切过去了但是没更新成的，再叫一次接着做。
 * 不会丢东西：有没提交的、会盖掉被忽略的文件的都不切；旧分支上有不在 PR 里的提交，或者说不准时，留着它
 */
export async function leavePullRequestBranch(repository: Repository, pull: Pull, { searchPath, remote }: LeaveOptions): Promise<LeaveResult> {
    const { branch, into } = pull
    const [local, latest] = [`refs/heads/${into}`, `refs/remotes/${remote}/${into}`]
    // 做没做成看仓库变成了什么样，不看退出码：切换以后运行的 hook 出错、超时的，已经切过去了
    const write = (args: string[], timeout: number): Promise<Pick<Finished, 'code' | 'output'>> => writeGit(repository, args, { searchPath, timeout }).catch((error: unknown) => ({ code: null, output: error instanceof Error ? error.message : String(error) }))
    const isOn = async (name: string): Promise<boolean> => (await readBranch(repository, AbortSignal.timeout(READ_LIMIT_MS))).branch === name
    /** 能不能切：用户看到以后可能又变了，更新可能要几分钟，所以前后各看一次 */
    const isReady = async (): Promise<boolean> => {
        const now = await readPullRequestFolder(repository, pull, searchPath)
        return now !== undefined && !now.away && now.files === 0 && !now.blocked && now.elsewhere === undefined
    }
    let switched = false
    const fail = (problem: 'failed' | 'offline' | 'diverged', output = ''): LeaveResult => {
        const text = withoutPassword(output.trim())
        const more = text === '' ? {} : { output: text }
        return switched ? { ok: false, switched, problem, ...more } : { ok: false, switched, problem: 'failed', ...more }
    }
    try {
        const isAgain = await isOn(into)
        switched = isAgain
        if (!isAgain && !(await isReady())) return { ok: false, switched: false, problem: 'changed' }

        const fetched = await write(['fetch', '--quiet', remote, `+${local}:${latest}`], FETCH_LIMIT_MS)
        if (/couldn't find remote ref/i.test(fetched.output)) return switched ? fail('failed', fetched.output) : { ok: false, switched: false, problem: 'gone' }
        // 等的时候用户可能在终端里又换了分支，不能在他没看到的分支上动
        if (isAgain ? !(await isOn(into)) : !(await isReady())) return { ok: false, switched: false, problem: 'changed' }
        if (!isAgain) {
            const old = await readTip(repository, local)
            // 先把目标分支往前挪好再切，不经过旧的样子：旧的里面可能还跟踪着现在被忽略了的文件，经过它就会盖掉用户的那一份。
            // 别的 worktree 正在 rebase 它的话，git 不让挪
            if (old !== undefined && fetched.code === 0 && (await isAncestor(repository, old, latest))) await write(['branch', '--quiet', '--force', '--no-track', into, latest], READ_LIMIT_MS)
            const keep = ['checkout', '--quiet', '--no-overwrite-ignore']
            let result = await write(old !== undefined ? [...keep, into, '--'] : [...keep, '-b', into, '--track', latest], SWITCH_LIMIT_MS)
            // 只克隆了一个分支的，git 不让把别的分支记成上游
            if (old === undefined && !(await isOn(into))) result = await write([...keep, '-b', into, '--no-track', latest], SWITCH_LIMIT_MS)
            switched = await isOn(into)
            if (!switched) return fail('failed', result.output)
        }
        if (fetched.code !== 0) return fail(OFFLINE.test(fetched.output) ? 'offline' : 'failed', fetched.output)
        if (!(await isAncestor(repository, latest, 'HEAD'))) {
            if (!(await isAncestor(repository, 'HEAD', latest))) return fail('diverged')
            // 只往前走，不会产生合并
            const { output } = await write(['merge', '--quiet', '--ff-only', '--no-overwrite-ignore', latest], SWITCH_LIMIT_MS)
            if (!(await isAncestor(repository, latest, 'HEAD'))) return fail('failed', output)
        }
        // 已经更新好了，旧分支没删成也不能说成没更新
        const isDeleted = await deleteBranch(repository, pull, remote, write).catch((error: unknown) => {
            console.warn(`[git] could not delete ${branch}, so it stays:`, withoutPassword(String(error)))
            return false
        })
        return isDeleted ? { ok: true } : { ok: true, kept: true }
    } catch (error) {
        console.error('[git] leaving the merged branch failed:', withoutPassword(String(error)))
        return fail('failed', error instanceof Error ? error.message : '')
    }
}

/** 返回旧分支是不是没有了。只删里面的提交都在 PR 里的 */
async function deleteBranch(repository: Repository, { branch, head, number }: Pull, remote: string, write: (args: string[], timeout: number) => Promise<unknown>): Promise<boolean> {
    const ref = `refs/heads/${branch}`
    const tip = await readTip(repository, ref)
    if (tip === undefined) return true
    if (head === undefined) return false
    // PR 最后的提交可能是在别处推上去的，这里还没有。分支在 GitHub 上已经删了，也能从 PR 那里拿到
    if (!(await hasCommit(repository, head))) await write(['fetch', '--quiet', remote, `refs/pull/${number}/head`], FETCH_LIMIT_MS)
    if ((await countOwn(repository, tip, head)) !== 0) return false
    // 等的时候在终端里又提交了的，不删
    if ((await readTip(repository, ref)) !== tip) return false
    // 已经看过里面的提交都合进去了，所以用 -D：压成一个提交合并的，-d 会说没有合并。别的 worktree 正用着它、正在 rebase 它的，git 自己会拦
    await write(['branch', '--quiet', '-D', branch, '--'], READ_LIMIT_MS)
    return (await readTip(repository, ref)) === undefined
}
