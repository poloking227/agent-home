import { execFile } from 'node:child_process'
import { access, constants, copyFile, lstat, mkdir, realpath, stat, utimes } from 'node:fs/promises'
import path from 'node:path'
import { isNotFound } from './storage.ts'

/**
 * 记下一个 git 仓库里的文件某一刻的样子，再比较两次有什么不同。
 *
 * 只借用 git 来比较，不改用户的仓库：用的是 index 的一份复制品，新的内容写进自己的文件夹，原来的内容从用户的仓库里读。
 * 所以不会多出提交、分支和暂存的文件，也不会占用户的 .git 的地方。
 * 5 万个文件的仓库，记一次约 0.15 秒：没变过的文件，index 里记着修改时间，不用再读一遍。
 */

/** 一个仓库，和要看它里面的哪些文件夹 */
export type Repository = {
    /** 仓库的文件夹，真实路径 */
    root: string
    /** 只看这些文件夹里的，从 root 算起，用 / 分隔。没有就是整个仓库 */
    only: string[]
    indexFile: string
    objects: string
    /** 仓库自己的 .git，worktree 的在别的地方 */
    gitFolder: string
}

/** 某一刻的样子 */
export type Snapshot = {
    repository: Repository
    /** 自己的那份 index */
    index: string
    /** 自己写进去的内容放在哪里，前后两次共用 */
    objects: string
    /** 全部文件的内容，在 git 里的编号 */
    tree: string
    /** 不读内容的文件，见 MAX_FILE_BYTES。值是大小和修改时间，用来看它变没变 */
    skipped: Map<string, string>
    /** 这次读过内容的文件，也就是没提交过、或者改过还没提交的。记着当时的大小和权限 */
    read: Map<string, FileInfo>
    /** 开始记的时间，毫秒 */
    startedAt: number
}

type FileInfo = { size: number; permissions: number }

/** git 记的文件类型。exec 是能直接运行的，link 是符号链接 */
export type FileMode = 'file' | 'exec' | 'link'

/** 比较出来的一个文件。before 是 undefined 就是新建的，after 是 undefined 就是删掉的 */
export type SnapshotChange = {
    /** 从仓库的文件夹算起，用 / 分隔 */
    path: string
    /** 改名之前的路径 */
    from?: string
    before?: FileMode
    after?: FileMode
    /** before 的内容在 git 里的编号 */
    beforeObject?: string
    /** 没读过内容，不知道前后是什么，只知道变了 */
    skipped?: true
}

/** 超过这么大的文件不读内容，只看变没变。没提交过的文件每次都要读一遍，太大的话很慢 */
export const MAX_FILE_BYTES = 5 * 1024 * 1024
/** 没提交过的文件一次最多读这么多，先读小的 */
const MAX_TOTAL_BYTES = 100 * 1024 * 1024

/** 用户的仓库里可能有这些设定，要关掉：会运行别的程序，或者会往用户的 .git 里写东西 */
const SETTINGS = [
    'core.fsmonitor=false',
    'core.splitIndex=false',
    'core.untrackedCache=false',
    'core.safecrlf=false',
    // 自己的内容很快就删，不用等它真的写进磁盘
    'core.fsync=none',
    // 只在 Windows 上有用
    'core.longpaths=true',
    // Git LFS 会把内容存进用户的 .git/lfs。用了它的文件反正不看内容，见 findFiltered
    'filter.lfs.clean=',
    'filter.lfs.smudge=',
    'filter.lfs.process=',
    'filter.lfs.required=false',
].flatMap((setting) => ['-c', setting])

/** 从 git 的钩子里启动 App 的话，环境变量里会有这些，指着别的仓库 */
export const OTHER_REPOSITORY = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']

type GitOptions = { env?: Record<string, string>; input?: string; signal: AbortSignal }

/** 运行 git 来读东西，返回它输出的内容，失败时抛出错误。不会改用户的仓库；要改的（提交、推送）在 gitWrite.ts */
export function git(folder: string, args: string[], { env, input, signal }: GitOptions): Promise<string> {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !OTHER_REPOSITORY.includes(name)))
    return new Promise((resolve, reject) => {
        const child = execFile(
            'git',
            // 用 -C，不用 cwd：Windows 会先在 cwd 里找程序，仓库里放一个 git.exe 就会被运行。
            // hooksPath 指到一个没有的地方：改 index 时 git 会运行仓库里的钩子
            ['-C', folder, ...SETTINGS, '-c', `core.hooksPath=${path.join(process.execPath, 'no-hooks')}`, ...args],
            {
                cwd: path.dirname(process.execPath),
                env: { ...inherited, GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', ...env },
                maxBuffer: Infinity,
                windowsHide: true,
                signal,
            },
            (error, stdout) => (error ? reject(error) : resolve(stdout)),
        )
        // git 没读完就退出时，写不进去是正常的，原因在上面的 error 里
        child.stdin?.on('error', () => {})
        child.stdin?.end(input ?? '')
    })
}

/** git 用 -z 时，每一项后面有一个 \0 */
export const splitList = (text: string): string[] => text.split('\0').filter((item) => item !== '')
const joinList = (items: string[]): string => items.map((item) => `${item}\0`).join('')

/**
 * 这几个文件夹在哪些 git 仓库里。几个文件夹在同一个仓库里的，算一个仓库；不在仓库里的没有。
 * 文件夹里面套着的别的仓库不算
 */
export async function findRepositories(folders: string[], signal: AbortSignal): Promise<Repository[]> {
    const found = new Map<string, Repository>()
    for (const folder of await Promise.all(folders.map((folder) => findRepository(folder, signal)))) {
        if (!folder) continue
        const existing = found.get(folder.root)
        // only 是空的就是整个仓库，已经包括了别的
        if (!existing || folder.only.length === 0) found.set(folder.root, folder)
        else if (existing.only.length > 0) existing.only.push(...folder.only)
    }
    return [...found.values()]
}

async function findRepository(folder: string, signal: AbortSignal): Promise<Repository | undefined> {
    const real = await realpath(folder).catch(() => undefined)
    if (real === undefined || !(await hasGitFolder(real)) || !(await hasGit())) return undefined
    try {
        // 仓库可能是一个 worktree，index 和 objects 不在同一个地方，要问 git
        const answer = await git(real, ['rev-parse', '--show-toplevel', '--git-path', 'index', '--git-path', 'objects', '--absolute-git-dir'], { signal })
        const [top, indexFile, objects, gitFolder] = answer.split(/\r?\n/)
        if (!top || !indexFile || !objects || !gitFolder) return undefined
        const root = await realpath(top)
        const inside = path.relative(root, real).split(path.sep).join('/')
        return { root, only: inside === '' ? [] : [inside], indexFile: path.resolve(real, indexFile), objects: path.resolve(real, objects), gitFolder: path.resolve(gitFolder) }
    } catch (error) {
        // 时间到了不能当成没有仓库
        if (signal.aborted) throw error
        // 没有装 git、仓库坏了，或者属于别的用户，git 不肯读。和不是仓库一样，不显示改动
        console.warn(`[git] ${real} could not be read as a repository:`, error)
        return undefined
    }
}

async function hasGitFolder(folder: string): Promise<boolean> {
    for (let current = folder; ; current = path.dirname(current)) {
        const exists = await stat(path.join(current, '.git')).then(() => true, () => false)
        if (exists) return true
        if (path.dirname(current) === current) return false
    }
}

/**
 * 没装开发工具的 Mac 上，/usr/bin/git 是一个空壳，运行它会弹出一个窗口让用户安装，每发一条消息弹一次。
 * 先问一下装了没有，这样问不会弹窗口。别的系统上没有 git 只是运行失败，不用先问
 */
async function hasGit(): Promise<boolean> {
    if (process.platform !== 'darwin') return true
    const folders = (process.env.PATH ?? '').split(path.delimiter).filter((folder) => folder !== '')
    for (const folder of folders) {
        if (!(await access(path.join(folder, 'git'), constants.X_OK).then(() => true, () => false))) continue
        return folder !== '/usr/bin' || new Promise((resolve) => execFile('/usr/bin/xcode-select', ['-p'], (error) => resolve(!error)))
    }
    return false
}

/**
 * 记下仓库现在的样子。
 * @param folder 放 index 和内容的地方，要已经存在。用完由调用方删掉
 * @param previous 上一次的，folder 要一样。给了的话只看那以后变了的，快得多
 */
export async function takeSnapshot(repository: Repository, folder: string, signal: AbortSignal, previous?: Snapshot): Promise<Snapshot> {
    const startedAt = Date.now()
    const objects = path.join(folder, 'objects')
    const index = path.join(folder, previous ? 'after' : 'before')
    await mkdir(objects, { recursive: true })
    await copyIndex(previous?.index ?? repository.indexFile, index)
    const options = { env: gitEnv(repository, index, objects), signal }

    const listed = await git(repository.root, ['ls-files', '-z', '-m', '-o', '-d', '--exclude-standard', ...(repository.only.length > 0 ? ['--', ...repository.only] : [])], options)
    // 里面套着的别的仓库只列成 api/ 这样一项
    const paths = new Set([...splitList(listed).filter((item) => !item.endsWith('/')), ...(previous?.skipped.keys() ?? [])])
    const { read, gone, skipped } = await sortOut(repository.root, [...paths], options, previous?.skipped)

    // 先去掉再加：原来是文件、现在变成了文件夹的话，反过来会失败。不读内容的也去掉，前后两次都靠 skipped 来比
    const removed = [...gone, ...skipped.keys()]
    if (removed.length > 0) await git(repository.root, ['update-index', '-z', '--force-remove', '--stdin'], { ...options, input: joinList(removed) })
    if (read.size > 0) await git(repository.root, ['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], { ...options, input: joinList([...read.keys()]) })
    const tree = (await git(repository.root, ['write-tree'], options)).trim()
    return { repository, index, objects, tree, skipped, read: new Map([...(previous?.read ?? []), ...read]), startedAt }
}

/** 用自己的 index；新的内容写到自己的文件夹里，用户仓库里的只读 */
export function gitEnv(repository: Repository, index: string, objects: string): Record<string, string> {
    // 几个文件夹之间在 Windows 上用分号隔开，别的系统上用冒号，文件夹的名字里也可能有，所以要加引号
    const quoted = `"${repository.objects.replaceAll(path.sep, '/').replace(/["\\]/g, '\\$&')}"`
    return { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: quoted }
}

/** 复制一份 index，没有的话什么也不做。修改时间也要一样：git 靠它判断一个文件是不是刚写完 index 就又改了，要不要重新读一遍内容 */
export async function copyIndex(from: string, to: string): Promise<void> {
    try {
        const { atimeMs, mtimeMs } = await stat(from)
        await copyFile(from, to)
        // 保存时会差一点点，宁可早一点：早了只是多读几个文件，晚了会漏掉
        await utimes(to, atimeMs / 1000, (mtimeMs - 1) / 1000)
    } catch (error) {
        // 还没有提交过、也没有暂存过的仓库没有 index
        if (!isNotFound(error)) throw error
    }
}

/** 把变过的文件分成三种：要读内容的、已经没有了的、不读内容的 */
async function sortOut(root: string, paths: string[], options: GitOptions, before: Map<string, string> = new Map()): Promise<{ read: Map<string, FileInfo>; gone: string[]; skipped: Map<string, string> }> {
    const gone: string[] = []
    const found: { file: string; info: FileInfo; mark: string; readable: boolean }[] = []
    await inBatches(paths, async (file) => {
        const full = path.join(root, file)
        const info = await lstat(full).catch(() => undefined)
        // 变成了文件夹的话，里面的文件会各自列出来。管道这样的不是文件，git 也不记
        if (!info || !(info.isFile() || info.isSymbolicLink())) return void gone.push(file)
        const readable = info.isSymbolicLink() || (await access(full, constants.R_OK).then(() => true, () => false))
        found.push({ file, info: { size: info.size, permissions: info.mode & 0o777 }, mark: `${info.size}:${info.mtimeMs}`, readable })
    })
    const filtered = await findFiltered(root, found.map(({ file }) => file), options)
    const read = new Map<string, FileInfo>()
    const skipped = new Map<string, string>()
    let total = 0
    for (const { file, info, mark, readable } of found.sort((a, b) => a.info.size - b.info.size)) {
        total += info.size
        // 上次没读、现在也没变的，这次也不读：读了的话，前后两次对不上，会以为它变了
        if (!readable || info.size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES || filtered.has(file) || before.get(file) === mark) skipped.set(file, mark)
        else read.set(file, info)
    }
    return { read, gone, skipped }
}

/**
 * 哪些文件存进 git 之前要先经过别的程序，比如 Git LFS 和 git-crypt。
 * git 里存的不是文件本来的内容，不能拿来看，更不能写回去
 * @param cached 照 index 里的 .gitattributes 看，不照现在的
 */
async function findFiltered(root: string, files: string[], options: GitOptions, cached = false): Promise<Set<string>> {
    if (files.length === 0) return new Set()
    const fields = (await git(root, ['check-attr', ...(cached ? ['--cached'] : []), '-z', '--stdin', 'filter'], { ...options, input: joinList(files) })).split('\0')
    const filtered = new Set<string>()
    // 每个文件三项：路径、filter、值
    for (let i = 0; i + 2 < fields.length; i += 3) {
        const [file, , value] = fields.slice(i, i + 3)
        if (file !== undefined && value !== 'unspecified' && value !== 'unset') filtered.add(file)
    }
    return filtered
}

/** 前后两次有什么不同，按路径排。after 要是接着 before 记的 */
export async function compareSnapshots(before: Snapshot, after: Snapshot, signal: AbortSignal): Promise<SnapshotChange[]> {
    const { root } = before.repository
    const options = { env: gitEnv(before.repository, after.index, after.objects), signal }
    const changes = new Map<string, SnapshotChange>()
    const fields = splitList(await git(root, ['diff-tree', '-r', '-z', '--raw', '-M', before.tree, after.tree], options))
    // 每一项是 ":旧的类型 新的类型 旧的编号 新的编号 状态"，后面是路径，改名的有两个路径
    for (let i = 0; i < fields.length; ) {
        const [oldMode = '', newMode = '', beforeObject, , status = ''] = (fields[i++] ?? '').slice(1).split(' ')
        const first = fields[i++] ?? ''
        const second = status.startsWith('R') ? fields[i++] : undefined
        const change: SnapshotChange = { path: second ?? first, before: toMode(oldMode), after: toMode(newMode), beforeObject }
        if (second !== undefined) change.from = first
        // 仓库里套着的别的仓库，只知道换了一个提交，不看
        if (oldMode === SUBMODULE || newMode === SUBMODULE) continue
        // 改名的一头没读过内容的话，配不成一对，当成删掉一个、新建一个
        const isSplit = second !== undefined && [first, second].some((file) => before.skipped.has(file) || after.skipped.has(file))
        if (!isSplit) changes.set(change.path, change)
        else {
            changes.set(first, { path: first, before: change.before, beforeObject })
            changes.set(change.path, { path: change.path, after: change.after })
        }
    }

    for (const file of new Set([...before.skipped.keys(), ...after.skipped.keys()])) {
        const [was, now] = [before.skipped.get(file), after.skipped.get(file)]
        if (was === now) continue
        const { before: read, after: readNow } = changes.get(file) ?? {}
        changes.set(file, { path: file, before: read ?? (was === undefined ? undefined : 'file'), after: readNow ?? (now === undefined ? undefined : 'file'), skipped: true })
    }

    const touched = await dropOld(before, [...changes.values()], signal)
    const files = touched.flatMap((change) => [change.path, change.from ?? change.path])
    // 这一轮里改了 .gitattributes 的话，原来的内容要照原来的设定看
    const [filteredNow, filteredBefore] = await Promise.all([findFiltered(root, files, options), findFiltered(root, files, { ...options, env: gitEnv(before.repository, before.index, before.objects) }, true)])
    const isFiltered = (file: string): boolean => filteredNow.has(file) || filteredBefore.has(file)
    return touched
        .map((change) => (isFiltered(change.path) || isFiltered(change.from ?? change.path) ? { ...change, skipped: true as const } : change))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

const SUBMODULE = '160000'

const toMode = (mode: string): FileMode | undefined => (mode === '000000' ? undefined : mode === '120000' ? 'link' : mode === '100755' ? 'exec' : 'file')

/**
 * 去掉看起来是新的、其实早就有了的文件：原来被 git 忽略，这一轮改了 .gitignore 才看得到。
 * 一定要去掉，否则撤销时会把用户的 .env 这样的文件当成新建的删掉
 */
async function dropOld(before: Snapshot, changes: SnapshotChange[], signal: AbortSignal): Promise<SnapshotChange[]> {
    const old = new Set<SnapshotChange>()
    const added = changes.filter((change) => change.before === undefined || change.from !== undefined)
    // 照原来的 .gitignore 要忽略的，分不清是早就有还是这一轮才有的，都不算
    const isRulesChanged = changes.some((change) => [change.path, change.from].some((file) => file !== undefined && path.posix.basename(file) === '.gitignore'))
    const ignored = isRulesChanged && added.length > 0 ? await findIgnored(before, added.map((change) => change.path), signal) : new Set()
    await inBatches(added, async (change) => {
        // 仓库以外也能写要忽略什么，那里改了的话只能看时间。看 ctime，不看修改时间：从别处复制、移动过来的文件，修改时间也是旧的
        const info = await lstat(path.join(before.repository.root, change.path)).catch(() => undefined)
        if (ignored.has(change.path) || (info && info.ctimeMs < before.startedAt)) old.add(change)
    })
    return changes.flatMap((change) => {
        if (!old.has(change)) return [change]
        // 内容碰巧和删掉的一个文件一样，被当成了改名
        return change.from === undefined ? [] : [{ path: change.from, before: change.before, beforeObject: change.beforeObject }]
    })
}

/** 照 before 那时的 .gitignore，这些文件里哪些是要忽略的 */
async function findIgnored(before: Snapshot, files: string[], signal: AbortSignal): Promise<Set<string>> {
    const { root, gitFolder } = before.repository
    const env = gitEnv(before.repository, before.index, before.objects)
    const rules = splitList(await git(root, ['ls-files', '-z'], { env, signal })).filter((file) => path.posix.basename(file) === '.gitignore')
    // 把那时的 .gitignore 都写到一个空的文件夹里，让 git 当成仓库来看
    const folder = path.join(path.dirname(before.index), 'rules')
    await mkdir(folder, { recursive: true })
    await git(root, ['checkout-index', '-z', '--stdin', '-f', `--prefix=${folder.replaceAll(path.sep, '/')}/`], { env, input: joinList(rules), signal })
    try {
        // 这个命令不支持 GIT_LITERAL_PATHSPECS，前面加上 ./，名字用冒号开头的才不会被当成特殊的写法
        const options = { env: { ...env, GIT_DIR: gitFolder, GIT_WORK_TREE: folder, GIT_LITERAL_PATHSPECS: '0' }, input: joinList(files.map((file) => `./${file}`)), signal }
        return new Set(splitList(await git(folder, ['check-ignore', '--no-index', '-z', '--stdin'], options)).map((file) => file.slice(2)))
    } catch (error) {
        // 一个都没有时，git 用退出码 1 来表示
        if (error instanceof Error && 'code' in error && error.code === 1) return new Set()
        throw error
    }
}

/**
 * 把这些文件原来的样子写到 folder 里，路径和在仓库里一样。换行会照仓库的设定转换，和用户当时看到的一样。
 * 返回写出来了哪些，太大的没有
 */
export async function writeOldFiles(before: Snapshot, changes: SnapshotChange[], folder: string, signal: AbortSignal): Promise<Set<string>> {
    const { root } = before.repository
    const options = { env: gitEnv(before.repository, before.index, before.objects), signal }
    const wanted = changes.flatMap((change) => (change.before !== undefined && change.beforeObject !== undefined && !change.skipped ? [{ file: change.from ?? change.path, object: change.beforeObject }] : []))
    if (wanted.length === 0) return new Set()
    const sizes = (await git(root, ['cat-file', '--batch-check=%(objectsize)'], { ...options, input: wanted.map(({ object }) => `${object}\n`).join('') })).split('\n')
    const written: string[] = []
    let total = 0
    // 读不出大小的，也就是内容已经不在了的，排在最后，也不要
    for (const { file, size } of wanted.map(({ file }, index) => ({ file, size: /^\d+$/.test(sizes[index] ?? '') ? Number(sizes[index]) : Infinity })).sort((a, b) => a.size - b.size)) {
        total += size
        if (size <= MAX_FILE_BYTES && total <= MAX_TOTAL_BYTES) written.push(file)
    }
    if (written.length > 0) {
        await mkdir(folder, { recursive: true })
        await git(root, ['checkout-index', '-z', '--stdin', '-f', `--prefix=${folder.replaceAll(path.sep, '/')}/`], { ...options, input: joinList(written) })
    }
    return new Set(written)
}

/** 一批一批地做，免得几千个文件同时打开。有一个失败时，等同一批的都停下来再抛出错误：调用方接着会删掉它们正在读的文件 */
export async function inBatches<T>(items: T[], work: (item: T) => Promise<unknown>): Promise<void> {
    for (let i = 0; i < items.length; i += 64) {
        const results = await Promise.allSettled(items.slice(i, i + 64).map(work))
        for (const result of results) if (result.status === 'rejected') throw result.reason
    }
}
