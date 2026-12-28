import { access, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { git, gitEnv, splitList, takeSnapshot, type Repository, type Snapshot } from './gitSnapshot.ts'
import { readConfig, resolveHost } from './gitWrite.ts'
import { parseRemote, siteName, siteWord, type Remote } from './remote.ts'
import type { RepositoryState, UncommittedFile } from './repository.ts'
import { TEMPORARY } from './turnChanges.ts'

/** 仓库现在的样子：在哪个分支、哪些文件没提交、有几个提交没推送。只读，不联网，不改用户的仓库 */

/** 大家共用的分支常用的名字。远程仓库的默认分支另外算 */
const SHARED_BRANCHES = new Set(['main', 'master', 'trunk', 'dev', 'develop', 'development'])

/** 这些文件里常常写着密钥。.env.example 这样的是给别人看的样子，不算 */
const SECRET = /^(\.env(\..+)?|.+\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|\.npmrc|\.netrc|\.pgpass)$/i
const NOT_SECRET = /\.(example|sample|template|dist|defaults?)$/i

export const mayHoldSecrets = (file: string): boolean => SECRET.test(path.posix.basename(file)) && !NOT_SECRET.test(file)

const MAX_PATHS_LENGTH = 20_000

/** 分支和远程仓库的关系 */
export type BranchInfo = {
    /** 不在分支上时没有 */
    branch?: string
    /** 现在的提交，还没有提交过时没有 */
    head?: string
    remote?: Remote
    /** 推送到远程仓库的哪个分支，一般同名 */
    target?: string
    /** 远程仓库里那个分支上次看到时在哪个提交，还没有这个分支时没有 */
    tracking?: string
    /** 本地记着的上游就是 target，推送时不用再记一次 */
    tracked: boolean
    /** 远程仓库的默认分支，不知道时没有 */
    defaultBranch?: string
    shared: boolean
}

export async function readBranch(repository: Repository, signal: AbortSignal): Promise<BranchInfo> {
    const { root } = repository
    // 没有的时候 git 用失败来表示
    const ask = async (...args: string[]): Promise<string | undefined> => (await git(root, args, { signal }).catch((error: unknown) => (signal.aborted ? Promise.reject(error) : ''))).trim() || undefined
    const [branch, head, remotes] = await Promise.all([ask('symbolic-ref', '--quiet', '--short', 'HEAD'), ask('rev-parse', '--verify', '--quiet', 'HEAD^{commit}'), ask('remote')])
    const [upstreamRemote, upstreamRef, pushRemote, pushDefault] = await Promise.all([
        ...(branch === undefined ? [undefined, undefined, undefined] : ['remote', 'merge', 'pushRemote'].map((item) => readConfig(repository, `branch.${branch}.${item}`))),
        readConfig(repository, 'remote.pushDefault'),
    ])
    const names = remotes?.split(/\r?\n/) ?? []
    // 上游可能是本地的另一个分支，这时写的是一个点
    const name = [pushRemote, pushDefault, upstreamRemote, 'origin', names.length === 1 ? names[0] : undefined].find((item) => item !== undefined && names.includes(item))
    if (name === undefined) return { branch, head, tracked: false, shared: false }

    const [url, defaultRef] = await Promise.all([ask('remote', 'get-url', '--push', name), ask('symbolic-ref', '--quiet', '--short', `refs/remotes/${name}/HEAD`)])
    const parsed = parseRemote(name, url ?? '')
    const host = parsed.host === undefined ? undefined : await resolveHost(parsed.host)
    const remote = host === parsed.host ? parsed : parseRemote(name, `ssh://${host}/${parsed.path}`)
    const defaultBranch = defaultRef?.slice(name.length + 1)
    const isShared = (item: string): boolean => item === defaultBranch || SHARED_BRANCHES.has(item)
    if (branch === undefined) return { head, remote, defaultBranch, tracked: false, shared: false }

    // 从 origin/main 拉出来的新分支，git 记的上游是 main。照着推的话会直接推到 main 上，所以这时推到同名的
    const upstream = upstreamRemote === name ? upstreamRef?.replace(/^refs\/heads\//, '') : undefined
    const target = upstream !== undefined && (upstream === branch || !isShared(upstream)) ? upstream : branch
    const tracking = await ask('rev-parse', '--verify', '--quiet', `refs/remotes/${name}/${target}^{commit}`)
    return { branch, head, remote, target, tracking, tracked: upstream === target, defaultBranch, shared: isShared(branch) }
}

/** 几个提交在 from 里，不在 not 里 */
export async function countCommits(repository: Repository, from: string, not: string[], signal: AbortSignal): Promise<number> {
    return Number(await git(repository.root, ['rev-list', '--count', from, '--not', ...not], { signal }))
}

/** @param link 推送时网站给的地址，用来认出是不是 GitLab */
export async function readRepository(repository: Repository, signal: AbortSignal, link?: string): Promise<RepositoryState> {
    const [info, files, merging] = await Promise.all([readBranch(repository, signal), listUncommitted(repository, signal), isMerging(repository)])
    const { branch, head, remote, tracking, defaultBranch, shared } = info
    const state: RepositoryState = { files, ahead: 0, word: 'PR', ...(branch !== undefined && { branch }), ...(shared && { shared }), ...(merging && { blocked: 'merging' }) }
    if (head === undefined) return state
    if (!remote) return state
    // 还没有推送过的分支，只数远程仓库里哪个分支都没有的
    const ahead = await countCommits(repository, 'HEAD', [tracking ?? `--remotes=${remote.name}`], signal)
    const isNew = tracking !== undefined && (defaultBranch === undefined || (await countCommits(repository, 'HEAD', [`refs/remotes/${remote.name}/${defaultBranch}`], signal)) > 0)
    return { ...state, ahead, ...(isNew && { pushed: true }), site: siteName(remote), word: siteWord(remote, link) }
}

/** 合并、rebase 这些做到一半 */
export async function isMerging({ gitFolder }: Repository): Promise<boolean> {
    const found = await Promise.all(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].map((name) => access(path.join(gitFolder, name)).then(() => true, () => false)))
    return found.includes(true)
}

/** 没提交的文件，和上一次提交比。借用每一轮记改动的办法，所以行数、改名这些和卡片上的一样 */
export async function listUncommitted(repository: Repository, signal: AbortSignal): Promise<UncommittedFile[]> {
    return withSnapshot(repository, signal, async (snapshot, base) => {
        const compare = (format: string): Promise<string> => git(repository.root, ['diff-tree', '-r', '-z', '-M', format, base, snapshot.tree, ...onlyArgs(repository)], { env: envOf(snapshot), signal })
        const [raw, counts] = await Promise.all([compare('--raw'), compare('--numstat')])
        const lines = readNumstat(counts)
        const found = new Map<string, UncommittedFile>()
        const fields = splitList(raw)
        // 每一项是 ":旧的类型 新的类型 旧的编号 新的编号 状态"，后面是路径，改名的有两个路径
        for (let i = 0; i < fields.length; ) {
            const [oldMode = '', newMode = '', , , status = ''] = (fields[i++] ?? '').slice(1).split(' ')
            const first = fields[i++] ?? ''
            const second = status.startsWith('R') ? fields[i++] : undefined
            // 仓库里套着的别的仓库不看
            if (oldMode === '160000' || newMode === '160000') continue
            const file = second ?? first
            found.set(file, {
                path: file,
                ...(second !== undefined && { from: first }),
                ...(status === 'A' && { kind: 'new' as const }),
                ...(status === 'D' && { kind: 'deleted' as const }),
                ...(lines.get(file) ?? { look: 'binary' as const }),
            })
        }
        // 太大的、用 Git LFS 存的没有读内容，在上面看起来像是删掉了
        for (const file of snapshot.skipped.keys()) {
            const isKnown = found.get(file)?.kind === 'deleted'
            found.set(file, { path: file, look: 'large', ...(!isKnown && { kind: 'new' }) })
        }
        return [...found.values()].map((file) => (mayHoldSecrets(file.path) ? { ...file, secret: true as const } : file)).sort((a, b) => (a.path < b.path ? -1 : 1))
    })
}

/** 选的这些文件具体改了什么，给 agent 写提交信息用。可能写着密钥的只写名字 */
export async function describeUncommitted(repository: Repository, files: UncommittedFile[], signal: AbortSignal): Promise<string> {
    const shown: string[] = []
    let length = 0
    for (const { path: file, from = file, secret, look } of files) {
        length += file.length + from.length
        // 命令不能太长，Windows 上最多三万多个字符。反正也不会全给 agent
        if (length > MAX_PATHS_LENGTH) break
        if (!secret && !look) shown.push(file, from)
    }
    if (shown.length === 0) return ''
    return withSnapshot(repository, signal, (snapshot, base) => git(repository.root, ['diff-tree', '-r', '-p', '-M', '--no-ext-diff', '--no-textconv', base, snapshot.tree, '--', ...new Set(shown)], { env: envOf(snapshot), signal }))
}

/** 最近的提交信息和分支，agent 照它们的写法来写 */
export async function describeRecent(repository: Repository, signal: AbortSignal): Promise<{ recent: string; branches: string }> {
    // 还没有提交过的仓库里会失败
    const ask = (...args: string[]): Promise<string> => git(repository.root, args, { signal }).catch(() => '')
    const [recent, branches] = await Promise.all([
        ask('log', '--max-count=12', '--no-merges', '--format=- %B'),
        ask('for-each-ref', '--sort=-committerdate', '--count=15', '--format=%(refname:lstrip=2)', 'refs/heads'),
    ])
    return { recent, branches }
}

const envOf = ({ repository, index, objects }: Snapshot): Record<string, string> => gitEnv(repository, index, objects)
const onlyArgs = ({ only }: Repository): string[] => (only.length > 0 ? ['--', ...only] : [])

/** 记下现在的样子，base 是上一次提交的，还没有提交过时是空的。用完就删掉 */
async function withSnapshot<T>(repository: Repository, signal: AbortSignal, work: (snapshot: Snapshot, base: string) => Promise<T>): Promise<T> {
    const folder = await realpath(await mkdtemp(path.join(tmpdir(), TEMPORARY)))
    try {
        const snapshot = await takeSnapshot(repository, folder, signal)
        const head = await git(repository.root, ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}'], { signal }).catch(() => '')
        return await work(snapshot, head.trim() || (await git(repository.root, ['mktree'], { env: envOf(snapshot), signal })).trim())
    } finally {
        await rm(folder, { recursive: true, force: true }).catch((error: unknown) => console.warn('[git] could not remove the temporary files:', error))
    }
}

/** 每个文件加减了几行，不是文字的没有。改名的那项路径是空的，后面跟着旧的和新的 */
function readNumstat(text: string): Map<string, Pick<UncommittedFile, 'lines'>> {
    const found = new Map<string, Pick<UncommittedFile, 'lines'>>()
    const fields = splitList(text)
    for (let i = 0; i < fields.length; i++) {
        const [added, removed, file] = (fields[i] ?? '').split('\t')
        const name = file || fields[(i += 2)]
        if (name !== undefined && added !== '-') found.set(name, { lines: { added: Number(added), removed: Number(removed) } })
    }
    return found
}
