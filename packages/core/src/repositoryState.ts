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
export const SHARED_BRANCHES: ReadonlySet<string> = new Set(['main', 'master', 'trunk', 'dev', 'develop', 'development'])

/** 这些文件里常常写着密钥。.env.example 这样的是给别人看的样子，不算 */
const SECRET = /^(\.env(\..+)?|.+\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|\.npmrc|\.netrc|\.pgpass)$/i
const NOT_SECRET = /\.(example|sample|template|dist|defaults?)$/i

export const mayHoldSecrets = (file: string): boolean => SECRET.test(path.posix.basename(file)) && !NOT_SECRET.test(file)

/** 写在命令里的路径一共最多这么长 */
export const MAX_PATHS_LENGTH = 20_000

/** 分支和远程仓库的关系 */
export type BranchInfo = {
    /** 不在分支上时没有 */
    branch?: string
    /** 现在的提交，还没有提交过时没有 */
    head?: string
    remote?: Remote
    /** 新开的分支会推送到另一个远程仓库时才有 */
    newBranchRemote?: Remote
    /** 推送到远程仓库的哪个分支，一般同名 */
    target?: string
    /** 远程仓库里那个分支上次看到时在哪个提交，还没有这个分支时没有 */
    tracking?: string
    /** 本地记着的上游就是 target，推送时不用再记一次 */
    tracked: boolean
    /** 有几个远程仓库，要写明是哪一个 */
    several: boolean
    /** 远程仓库的默认分支，不知道时没有 */
    defaultBranch?: string
    shared: boolean
}

export async function readBranch(repository: Repository, signal: AbortSignal): Promise<BranchInfo> {
    const { root } = repository
    // 没有的时候 git 用失败来表示
    const ask = async (...args: string[]): Promise<string | undefined> => (await git(root, args, { signal }).catch((error: unknown) => (signal.aborted ? Promise.reject(error) : ''))).trim() || undefined
    // 不用 --short：有同名的标签时，它给的是 heads/x
    const readRef = async (name: string, prefix: string): Promise<string | undefined> => {
        const ref = await ask('symbolic-ref', '--quiet', name)
        return ref?.startsWith(prefix) ? ref.slice(prefix.length) : undefined
    }
    const [branch, head, remotes] = await Promise.all([readRef('HEAD', 'refs/heads/'), ask('rev-parse', '--verify', '--quiet', 'HEAD^{commit}'), ask('remote')])
    const [upstreamRemote, upstreamRef, pushRemote, pushDefault] = await Promise.all([
        ...(branch === undefined ? [undefined, undefined, undefined] : ['remote', 'merge', 'pushRemote'].map((item) => readConfig(repository, `branch.${branch}.${item}`))),
        readConfig(repository, 'remote.pushDefault'),
    ])
    const names = remotes?.split(/\r?\n/) ?? []
    const several = names.length > 1
    const pick = (...wanted: (string | undefined)[]): string | undefined => wanted.find((item) => item !== undefined && names.includes(item))
    // 新开的分支没有自己的设定，可能推送到另一个远程仓库
    const newBranchName = pick(pushDefault, 'origin', names.length === 1 ? names[0] : undefined)
    // 上游可能是本地的另一个分支，这时写的是一个点
    const name = pick(pushRemote, pushDefault, upstreamRemote) ?? newBranchName
    if (name === undefined) return { branch, head, tracked: false, several: false, shared: false }

    const readRemote = async (remoteName: string): Promise<Remote> => {
        const parsed = parseRemote(remoteName, (await ask('remote', 'get-url', '--push', remoteName)) ?? '')
        const host = parsed.ssh && parsed.host !== undefined ? await resolveHost(parsed.host) : parsed.host
        return host === parsed.host ? parsed : parseRemote(remoteName, `ssh://${host}/${parsed.path}`)
    }
    const [remote, defaultBranch, newBranchRemote] = await Promise.all([readRemote(name), readRef(`refs/remotes/${name}/HEAD`, `refs/remotes/${name}/`), newBranchName === undefined || newBranchName === name ? undefined : readRemote(newBranchName)])
    const isShared = (item: string): boolean => item === defaultBranch || SHARED_BRANCHES.has(item)
    if (branch === undefined) return { head, remote, newBranchRemote, defaultBranch, tracked: false, several, shared: false }

    // 只推到同名的分支，不管 git 记的上游是哪个：从 origin/main 拉出来的，上游是 main，照着推会直接推到 main 上。
    // 名字不一样的话，用户在界面上看不出来推到了哪里
    const target = branch
    const isTracked = upstreamRemote === name && upstreamRef === `refs/heads/${branch}`
    const tracking = await ask('rev-parse', '--verify', '--quiet', `refs/remotes/${name}/${target}^{commit}`)
    return { branch, head, remote, newBranchRemote, target, tracking, tracked: isTracked, defaultBranch, several, shared: isShared(branch) }
}

/** 几个提交在 from 里，不在 not 里 */
export async function countCommits(repository: Repository, from: string, not: string[], signal: AbortSignal): Promise<number> {
    return Number(await git(repository.root, ['rev-list', '--count', from, '--not', ...not], { signal }))
}

/** @param findLink 找出推送时网站给过的地址，用来认出是不是 GitLab */
export async function readRepository(repository: Repository, signal: AbortSignal, findLink: (info: BranchInfo) => string | undefined = () => undefined): Promise<RepositoryState> {
    const merging = await isMerging(repository)
    // 合并到一半时可能读不出来，这时也不能提交
    const [info, files] = await Promise.all([readBranch(repository, signal), listUncommitted(repository, signal).catch((error: unknown) => (merging && !signal.aborted ? [] : Promise.reject(error)))])
    const { branch, head, remote, newBranchRemote, tracking, defaultBranch, shared } = info
    const state: RepositoryState = {
        files,
        ahead: 0,
        word: remote ? siteWord(remote, findLink(info)) : 'PR',
        ...(branch !== undefined && { branch }),
        ...(shared && { shared }),
        ...(remote && { site: siteName(remote, info.several) }),
        ...(newBranchRemote && { newBranchSite: siteName(newBranchRemote, info.several) }),
        ...(merging && { blocked: 'merging' }),
    }
    if (head === undefined || !remote) return state
    // 还没有推送过的分支，只数远程仓库里哪个分支都没有的
    const ahead = await countCommits(repository, 'HEAD', [tracking ?? `--remotes=${remote.name}`], signal)
    return { ...state, ahead, ...(tracking !== undefined && (await isNewer(repository, tracking, remote.name, defaultBranch, signal)) && { pushed: true }) }
}

/** 远程仓库里的这个分支，有没有默认分支没有的提交。不知道默认分支是哪个、或者它已经不在了的话，当作有 */
async function isNewer(repository: Repository, tracking: string, remote: string, defaultBranch: string | undefined, signal: AbortSignal): Promise<boolean> {
    if (defaultBranch === undefined) return true
    return countCommits(repository, tracking, [`refs/remotes/${remote}/${defaultBranch}`], signal).then((count) => count > 0, (error: unknown) => (signal.aborted ? Promise.reject(error) : true))
}

/** 合并、rebase 这些做到一半，或者 stash pop 以后冲突还没解决 */
export async function isMerging({ root, gitFolder }: Repository): Promise<boolean> {
    if ((await git(root, ['ls-files', '--unmerged', '-z'], { signal: AbortSignal.timeout(10_000) })) !== '') return true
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
        // 从 .env 改名来的也算：内容可能还是原来的
        return [...found.values()].map((file) => (mayHoldSecrets(file.path) || mayHoldSecrets(file.from ?? '') ? { ...file, secret: true as const } : file)).sort((a, b) => (a.path < b.path ? -1 : 1))
    })
}

/** 选的这些文件具体改了什么，给 agent 写提交信息用。可能写着密钥的只写名字。all 是全部没提交的文件 */
export async function describeUncommitted(repository: Repository, all: UncommittedFile[], chosen: string[], signal: AbortSignal): Promise<string> {
    const files = all.filter((file) => chosen.includes(file.path))
    const shown: string[] = []
    let length = 0
    for (const { path: file, from = file, secret, look } of files) {
        length += file.length + from.length
        // 命令不能太长，Windows 上最多三万多个字符。反正也不会全给 agent
        if (length > MAX_PATHS_LENGTH) break
        // 文件变成了同名的文件夹的不写：git 会把文件夹里没选的也写出来
        if (!secret && !look && !all.some((other) => other.path.startsWith(`${file}/`))) shown.push(file, from)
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
        // 文件名里也可能有制表符，只切前面两个
        const [, added, removed, file] = /^([^\t]*)\t([^\t]*)\t([^]*)$/.exec(fields[i] ?? '') ?? []
        const name = file || fields[(i += 2)]
        if (name !== undefined && added !== '-') found.set(name, { lines: { added: Number(added), removed: Number(removed) } })
    }
    return found
}
