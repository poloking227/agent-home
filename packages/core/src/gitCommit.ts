import { lstat, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { copyIndex, git, type Repository } from './gitSnapshot.ts'
import { toPathspecs, writeGit } from './gitWrite.ts'
import { isMerging, listUncommitted, readBranch } from './repositoryState.ts'
import type { CommitDraft, CommitResult } from './repository.ts'
import type { Finished } from './runCommand.ts'

/** 提交用户选的文件。没做成的话，分支和暂存区都变回原来的样子 */

/** 提交前的检查可能要跑好几分钟的测试 */
const COMMIT_LIMIT_MS = 15 * 60_000
const READ_LIMIT_MS = 15_000
/** 会让提交停下来的 hooks */
const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg']

/** 做成以后，告诉 agent 时要用的 */
export type Committed = { branch?: string; commit: string }

/** @param signal 用户点了取消 */
export async function commitFiles(repository: Repository, draft: CommitDraft, searchPath: string, signal: AbortSignal): Promise<{ result: CommitResult; done?: Committed }> {
    const fail = (problem: Extract<CommitResult, { ok: false }>['problem'], output?: string): { result: CommitResult } => ({ result: { ok: false, problem, ...(output?.trim() && { output: output.trim() }) } })
    const { root } = repository
    const reading = AbortSignal.any([signal, AbortSignal.timeout(READ_LIMIT_MS)])
    /** git 是被强行停下来的，可能没来得及删掉自己的锁 */
    let killed = false
    const write = (args: string[], input?: string): Promise<Finished> =>
        writeGit(repository, args, { searchPath, input, signal, timeout: COMMIT_LIMIT_MS }).catch((error: unknown) => {
            killed = true
            throw error
        })
    try {
        // 合并到一半时，下面的可能读不出来
        if (await isMerging(repository)) return fail('merging')
        const [before, uncommitted] = await Promise.all([readBranch(repository, reading), listUncommitted(repository, reading)])
        // 窗口开着的时候文件或者分支可能又变了，不能提交用户没看到的
        const known = new Map(uncommitted.map((file) => [file.path, file]))
        const chosen = draft.files.map((file) => known.get(file)).filter((file) => file !== undefined)
        if (chosen.length === 0 || chosen.length !== draft.files.length || before.branch !== draft.onBranch) return fail('changed')
        if (draft.newBranch !== undefined) {
            const problem = await checkNewBranch(repository, draft.newBranch, reading)
            if (problem) return fail(problem)
        }

        const files = [...new Set(chosen.flatMap(({ path: file, from }) => [file, from ?? file]))]
        const { present, gone } = await sortFiles(repository, files)
        // 文件变成了同名的文件夹：git 会把文件夹里没选的也算进去，下面用 --only 时躲不开
        const replaced = gone.find((file) => uncommitted.some((other) => other.path.startsWith(`${file}/`) && !files.includes(other.path)))
        const lock = `${repository.indexFile}.lock`
        // 别的程序正在用。现在就停，后面才分得清锁是不是自己留下的
        if (await exists(lock)) return fail('failed', 'Another program is using this Git repository. Try again in a moment.')
        const folder = await mkdtemp(path.join(tmpdir(), 'agent-home-commit-'))
        const backup = path.join(folder, 'index')
        await copyIndex(repository.indexFile, backup)
        /** 变回原来的样子 */
        const restore = async (): Promise<void> => {
            if (killed) await rm(lock, { force: true })
            if (draft.newBranch !== undefined) await leaveBranch(repository, draft.newBranch, before)
            if (await exists(backup)) {
                // 先放到旁边再改名，不会留下半截的。要用 copyIndex：修改时间变新的话，git 会以为同一秒里改过的别的文件没有变
                await copyIndex(backup, `${repository.indexFile}.agent-home`)
                await rename(`${repository.indexFile}.agent-home`, repository.indexFile)
            } else await rm(repository.indexFile, { force: true })
        }
        let done = false
        try {
            if (draft.newBranch !== undefined) {
                const { code, output } = await write(['checkout', '--quiet', '-b', draft.newBranch])
                if (code !== 0 && (await currentBranch(repository)) !== draft.newBranch) return fail('failed', output)
            }
            // 用户自己暂存了没选的文件时，只提交选的，那些留在暂存区。平时不用 --only：它和一些提交前的检查合不来，比如 lint-staged
            const staged = (await git(root, ['diff', '--cached', '--name-only', '--no-renames', '-z', ...(before.head === undefined ? [] : ['HEAD'])], { signal: AbortSignal.timeout(READ_LIMIT_MS) })).split('\0').filter(Boolean)
            const isPartial = staged.some((file) => !files.includes(file))
            if (isPartial && replaced !== undefined) return fail('failed', `${replaced} is a folder now. Commit it together with the files in it.`)
            // 不用 git add：已经用 git mv、git rm 动过的，它会说找不到；文件变成了文件夹的，它会把里面没选的也加进去。
            // 先去掉再加，原来是文件夹、现在是文件的才加得进去
            for (const [option, list] of [['--force-remove', gone], ['--add', present]] as const) {
                if (list.length === 0) continue
                const { code, output } = await write(['update-index', option, ...(option === '--add' ? ['--replace'] : []), '-z', '--stdin'], list.map((file) => `${file}\0`).join(''))
                if (code !== 0) return fail('failed', output)
            }

            const message = path.join(folder, 'message')
            await writeFile(message, `${draft.message.trim()}\n`)
            const args = ['commit', '--quiet', '--file', message, ...(isPartial ? ['--only', '--pathspec-from-file=-', '--pathspec-file-nul'] : [])]
            // 看有没有多出提交，不看退出码，也不管是不是被停下来的：运行提交以后的 hook 时出错或者取消，提交已经在了
            const finished = await write(args, isPartial ? toPathspecs(files) : undefined).catch((error: unknown) => ({ error }))
            const commit = await headOf(repository)
            if (commit !== undefined && commit !== before.head) {
                done = true
                const branch = draft.newBranch ?? before.branch
                return { result: { ok: true, ...(branch !== undefined && { branch }) }, done: { branch, commit } }
            }
            if ('error' in finished) throw finished.error
            return fail(await findReason(repository, finished.code, finished.output, searchPath), finished.output)
        } finally {
            if (!done) await restore().catch((error: unknown) => console.error('[git] could not restore the repository after a failed commit:', error))
            await rm(folder, { recursive: true, force: true }).catch(() => {})
        }
    } catch (error) {
        if (signal.aborted) return fail('stopped')
        console.error('[git] committing failed:', error)
        return fail('failed', error instanceof Error ? error.message : undefined)
    }
}

/** 哪些现在还是文件，哪些已经没有了。变成了文件夹的也算没有 */
async function sortFiles({ root }: Repository, files: string[]): Promise<{ present: string[]; gone: string[] }> {
    const sorted = { present: [] as string[], gone: [] as string[] }
    for (const file of files) {
        const info = await lstat(path.join(root, file)).catch(() => undefined)
        sorted[info && !info.isDirectory() ? 'present' : 'gone'].push(file)
    }
    return sorted
}

async function checkNewBranch(repository: Repository, name: string, signal: AbortSignal): Promise<'taken' | 'badName' | undefined> {
    if (name.startsWith('-') || !(await succeeds(repository, ['check-ref-format', '--branch', name], signal))) return 'badName'
    const branches = await listBranches(repository, signal)
    // 分支是用文件夹存的，有了 feat 就不能有 feat/a，反过来也一样。macOS 和 Windows 上还不分大小写
    const lower = name.toLowerCase()
    return branches.some((item) => lower === item || lower.startsWith(`${item}/`) || item.startsWith(`${lower}/`)) ? 'taken' : undefined
}

/** 本地和远程仓库里的全部分支，小写的，不带远程仓库的名字 */
async function listBranches(repository: Repository, signal: AbortSignal): Promise<string[]> {
    const names = await git(repository.root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], { signal })
    return names.split(/\r?\n/).filter(Boolean).map((name) => name.replace(/^refs\/(heads|remotes\/[^/]+)\//, '').toLowerCase())
}

/** 给新分支找一个还没有用过的名字：照 agent 起的，重复了就在后面加数字 */
export async function toFreeBranchName(repository: Repository, suggested: string, signal: AbortSignal): Promise<string> {
    const clean = suggested.toLowerCase().replace(/[^a-z0-9/._-]+/g, '-').split('/').map((part) => part.replace(/^[-.]+|[-.]+$/g, '').replace(/\.{2,}/g, '.').replace(/\.lock$/, '')).filter(Boolean).join('/').slice(0, 60).replace(/[-./]+$/, '')
    const base = clean || 'changes'
    for (let n = 1; n < 100; n++) {
        const name = n === 1 ? base : `${base}-${n}`
        if ((await checkNewBranch(repository, name, signal)) === undefined) return name
    }
    return `changes-${Date.now()}`
}

/** 离开刚建的分支，回到原来的地方，再删掉它。两边是同一个提交，文件不会变 */
async function leaveBranch(repository: Repository, name: string, before: { branch?: string; head?: string }): Promise<void> {
    if ((await currentBranch(repository)) !== name) return
    const quick = { signal: AbortSignal.timeout(READ_LIMIT_MS) }
    if (before.branch !== undefined) await git(repository.root, ['symbolic-ref', 'HEAD', `refs/heads/${before.branch}`], quick)
    else if (before.head !== undefined) await git(repository.root, ['update-ref', '--no-deref', 'HEAD', before.head], quick)
    // 还没有提交过的仓库里，新分支也还不存在
    if (before.head !== undefined) await git(repository.root, ['update-ref', '-d', `refs/heads/${name}`, before.head], quick)
}

async function findReason(repository: Repository, code: number | null, output: string, searchPath: string): Promise<'hook' | 'name' | 'failed'> {
    if (/tell me who you are|identity unknown|empty ident name|unable to auto-detect email/i.test(output)) return 'name'
    if (code === 0 || /failed to sign|failed to write commit object|nothing to commit|no changes added/i.test(output)) return 'failed'
    // 不能用只读的那个 git 来问：它把 hooks 换到了别的地方
    const { stdout } = await writeGit(repository, ['rev-parse', '--git-path', 'hooks'], { searchPath, timeout: READ_LIMIT_MS })
    const names = await readdir(path.resolve(repository.root, stdout.trim())).catch(() => [])
    return names.some((name) => COMMIT_HOOKS.includes(name)) ? 'hook' : 'failed'
}

const headOf = async (repository: Repository): Promise<string | undefined> =>
    (await git(repository.root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { signal: AbortSignal.timeout(READ_LIMIT_MS) }).catch(() => '')).trim() || undefined

const currentBranch = async (repository: Repository): Promise<string> => (await git(repository.root, ['symbolic-ref', '--quiet', 'HEAD'], { signal: AbortSignal.timeout(READ_LIMIT_MS) }).catch(() => '')).trim().replace(/^refs\/heads\//, '')

const succeeds = (repository: Repository, args: string[], signal: AbortSignal): Promise<boolean> =>
    git(repository.root, args, { signal }).then(() => true, (error: unknown) => (signal.aborted ? Promise.reject(error) : false))

const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false)
