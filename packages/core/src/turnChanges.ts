import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyChanges, describeFile, diffFile, keepContent, openChangesFolder, readChanges, readState, saveChanges, type FileState, type StoredFile } from './changeFiles.ts'
import type { ChangedFile, UndoChangesResult } from './changes.ts'
import type { DiffLine } from './doc.ts'
import { describeWork, openedIn, readTips, type Tips } from './branchWork.ts'
import type { BranchesWorkedEvent, ChangesNotRecordedEvent, FilesChangedEvent } from './event.ts'
import { compareSnapshots, findRepositories, inBatches, MAX_FILE_BYTES, takeSnapshot, writeOldFiles, type Repository, type Snapshot, type SnapshotChange } from './gitSnapshot.ts'
import type { HistoryEntry } from './savedSession.ts'

/**
 * 每一轮改了哪些文件：一轮开始和结束时，各记一次项目的文件夹里那些 git 仓库的样子，比较出来。
 * 不看 agent 报告的，那样会漏掉命令改的。反过来，这期间别人改的也会算进来，分不开，所以界面上不说是谁改的。
 */

/** 记一次最多等这么久，超过了就不记这一轮。开始时用户在等消息发出去，结束时在等这一轮结束，都不能卡住 */
const BEGIN_LIMIT_MS = 5_000
const FINISH_LIMIT_MS = 10_000
/** 一轮改了比这还多的文件，就不记了 */
const MAX_FILES = 2_000

/** 临时文件夹的名字都用它开头，见 removeOldSnapshots */
export const TEMPORARY = 'agent-home-turn-'

/** 正在进行的一轮。界面以外的地方只管拿着它，交给 finish 或者 cancel */
export type RunningTurn = {
    /** 涉及哪些仓库。还没找完时没有，这时当作哪个都可能 */
    roots?: Set<string>
    /** 这些仓库里，这期间别的会话也有一轮在进行 */
    shared: Set<string>
    /** 每个仓库开始时的样子，没记下来的是 undefined。键是仓库的文件夹 */
    snapshots: Map<string, Snapshot | undefined>
    /** 每个仓库开始时有哪些分支。没读出来的没有 */
    tips: Map<Repository, Tips>
    /** 连有哪些仓库都没找出来 */
    failed?: true
    /** 放临时文件的地方 */
    folder?: string
}

export class TurnChanges {
    private readonly running = new Set<RunningTurn>()
    /** 正在撤销的。撤销到一半时不能开始记 */
    private applying: Promise<unknown> = Promise.resolve()
    /** 有几次撤销在做，或者在等着做 */
    private undoing = 0
    /** 正在提交的仓库，值在提交完以后兑现 */
    private readonly writing = new Map<string, Promise<unknown>>()
    private readonly limits: { begin: number; finish: number }

    constructor(limits = { begin: BEGIN_LIMIT_MS, finish: FINISH_LIMIT_MS }) {
        this.limits = limits
    }

    /** 一轮开始之前调用，记下现在的样子。不会失败，没记下来的话 finish 时会说明。之后一定要交给 finish 或者 cancel */
    async begin(folders: string[]): Promise<RunningTurn> {
        const turn: RunningTurn = { shared: new Set(), snapshots: new Map(), tips: new Map() }
        this.running.add(turn)
        try {
            await this.applying
            const repositories = await findRepositories(folders, AbortSignal.timeout(this.limits.begin))
            turn.roots = new Set(repositories.map(({ root }) => root))
            // 只等这几个仓库里的提交，别的仓库在提交不影响。提交前的检查可能要好几分钟，等的时间不算在时限里
            await Promise.all(repositories.map(({ root }) => this.writing.get(root)))
            const signal = AbortSignal.timeout(this.limits.begin)
            this.markShared(turn)
            if (repositories.length === 0) return turn
            const folder = (turn.folder = await realpath(await mkdtemp(path.join(tmpdir(), TEMPORARY))))
            await Promise.all(
                repositories.map(async (repository, index) => {
                    // 先占一个位置：没记下来的也要留着，结束时才知道要说明；几个仓库的顺序也和项目里的一样
                    turn.snapshots.set(repository.root, undefined)
                    const [snapshot, tips] = await Promise.allSettled([takeSnapshot(repository, path.join(folder, String(index)), signal), readTips(repository, signal)])
                    if (snapshot.status === 'fulfilled') turn.snapshots.set(repository.root, snapshot.value)
                    else console.warn(`[changes] could not record ${repository.root} before the turn:`, snapshot.reason)
                    if (tips.status === 'fulfilled') turn.tips.set(repository, tips.value)
                    else console.warn(`[changes] could not read the branches of ${repository.root}:`, tips.reason)
                }),
            )
        } catch (error) {
            console.warn('[changes] could not record the folders before the turn:', error)
            turn.failed = true
        }
        return turn
    }

    /**
     * 一轮结束以后调用，返回要告诉界面的事件，一个仓库一个，没有变化的仓库没有。不会失败。
     * @param folder 会话放改动的文件夹，见 SessionStore.changesFolder。会话没有保存下来的没有，这时也没有地方放改动
     */
    async finish(turn: RunningTurn, folder: string | undefined): Promise<(FilesChangedEvent | ChangesNotRecordedEvent)[]> {
        try {
            if (turn.failed) return [{ type: 'changes_not_recorded' }]
            const signal = AbortSignal.timeout(this.limits.finish)
            const events = await Promise.all(
                [...turn.snapshots].map(async ([root, before]): Promise<(FilesChangedEvent | ChangesNotRecordedEvent)[]> => {
                    // 只有一个仓库时不用写是哪个
                    const repo = turn.snapshots.size > 1 ? { repo: path.basename(root) } : {}
                    try {
                        if (!before || folder === undefined) return [{ type: 'changes_not_recorded', ...repo }]
                        const { id, files } = await record(before, [...turn.snapshots.keys()], folder, signal)
                        if (files.length === 0) return []
                        return [{ type: 'files_changed', changeId: id, folder: root, ...repo, files, ...(turn.shared.has(root) && { others: true }) }]
                    } catch (error) {
                        console.warn(`[changes] could not record what changed in ${root}:`, error)
                        return [{ type: 'changes_not_recorded', ...repo }]
                    }
                }),
            )
            return events.flat()
        } finally {
            await this.cancel(turn)
        }
    }

    /** 这一轮往哪些分支上提交过，一个仓库一个，和 finish 一起调用。openCommands 是 bot 这一轮用来开 PR 的命令。不会失败，没读出来就当作没有 */
    async findWork(turn: RunningTurn, openCommands: string[]): Promise<BranchesWorkedEvent[]> {
        const signal = AbortSignal.timeout(this.limits.finish)
        const opened = openedIn([...turn.snapshots.keys()], openCommands)
        const found = await Promise.all(
            [...turn.tips].map(([repository, before]) =>
                describeWork(repository, before, opened.has(repository.root), signal).catch((error: unknown) => {
                    console.warn(`[changes] could not read the branches of ${repository.root}:`, error)
                    return undefined
                }),
            ),
        )
        return found.filter((event) => event !== undefined)
    }

    /** 这一轮不用记了，比如消息没有发出去，或者会话关掉了 */
    async cancel(turn: RunningTurn): Promise<void> {
        this.running.delete(turn)
        if (turn.folder !== undefined) await rm(turn.folder, { recursive: true, force: true }).catch((error: unknown) => console.warn('[changes] could not remove the temporary files:', error))
    }

    /** 改动里第 file 个文件具体改了什么，读不出来时抛出错误 */
    async diff(folder: string, changeId: string, file: number): Promise<DiffLine[]> {
        const stored = (await readChanges(folder, changeId)).files[file]
        if (!stored) throw new Error('There is no such file in these changes')
        return diffFile(folder, stored)
    }

    /** 撤销一轮里一个仓库的改动，redo 是再改回来。过多久都可以。成功的话还返回动了哪些文件，完整路径 */
    async apply(folder: string, changeId: string, redo: boolean): Promise<{ result: UndoChangesResult; files: string[] }> {
        this.undoing++
        const work = this.applying.then(async (): Promise<{ result: UndoChangesResult; files: string[] }> => {
            try {
                const changes = await readChanges(folder, changeId)
                while (this.writing.has(changes.root)) await this.writing.get(changes.root)
                if (this.isBusy(changes.root)) return { result: { ok: false, problem: 'busy' }, files: [] }
                return { result: await applyChanges(folder, changes, redo), files: changes.files.flatMap(({ path: file, from }) => [from, file].filter((item) => item !== undefined).map((item) => path.join(changes.root, item))) }
            } catch (error) {
                console.error('[changes] could not read the changes:', error)
                return { result: { ok: false, problem: 'failed' }, files: [] }
            } finally {
                this.undoing--
            }
        })
        this.applying = work
        return work
    }

    /** 有 bot 正在这个仓库里干活。还不知道它在哪些仓库里的也算 */
    isBusy(root: string): boolean {
        return [...this.running].some(({ roots }) => !roots || roots.has(root))
    }

    /** 这个仓库里没有 bot 干活时才做，比如提交。有的话不等，返回 undefined。做的时候，这个仓库里新的一轮和撤销要等它做完 */
    async whileIdle<T>(root: string, work: () => Promise<T>): Promise<T | undefined> {
        // 等完以后要再看一次：几件事可能都在等同一个提交，它一做完就一起往下走
        while (this.undoing > 0 || this.writing.has(root)) await Promise.all([this.applying, this.writing.get(root)])
        // 从这里到登记之间不能再等别的，否则中间可能又开始了一轮
        if (this.isBusy(root)) return undefined
        const done = work()
        const settled = done.then(() => {}, () => {}).finally(() => this.writing.delete(root))
        this.writing.set(root, settled)
        return done
    }

    /** 同一个仓库里有别的一轮在进行，两边都记下来 */
    private markShared(turn: RunningTurn): void {
        for (const other of this.running) {
            if (other === turn) continue
            for (const root of turn.roots ?? []) {
                if (!other.roots?.has(root)) continue
                turn.shared.add(root)
                other.shared.add(root)
            }
        }
    }
}

/** 上次突然退出时留下来的临时文件，里面有用户的代码，启动 App 时清理掉。一天以内的不动：可能有另一个 App 正在用 */
export async function removeOldSnapshots(folder = tmpdir()): Promise<void> {
    const names = await readdir(folder).catch(() => [])
    for (const name of names.filter((item) => item.startsWith(TEMPORARY))) {
        const full = path.join(folder, name)
        const info = await stat(full).catch(() => undefined)
        if (info && Date.now() - info.mtimeMs > 24 * 60 * 60 * 1000) await rm(full, { recursive: true, force: true }).catch(() => {})
    }
}

/** 比较出改了什么，把前后的内容存下来 */
async function record(before: Snapshot, roots: string[], folder: string, signal: AbortSignal): Promise<{ id: string; files: ChangedFile[] }> {
    const { repository } = before
    const work = path.dirname(before.index)
    const after = await takeSnapshot(repository, work, signal, before)
    const id = randomUUID()
    if (after.tree === before.tree && before.skipped.size === 0 && after.skipped.size === 0) return { id, files: [] }
    const changes = await compareSnapshots(before, after, signal)
    if (changes.length === 0) return { id, files: [] }
    if (changes.length > MAX_FILES) throw new Error(`Too many files changed: ${changes.length}`)

    const oldFolder = path.join(work, 'old')
    const written = await writeOldFiles(before, changes, oldFolder, signal)
    await openChangesFolder(folder)
    const recorded = new Map<SnapshotChange, { shown: ChangedFile; stored: StoredFile }>()
    await inBatches(changes, async (change) => {
        signal.throwIfAborted()
        const { path: file, from, skipped } = change
        const oldPath = from ?? file
        const known = before.read.get(oldPath)
        const exported = change.before && written.has(oldPath) ? (await readState(path.join(oldFolder, oldPath)))?.data : undefined
        // 从 git 里拿出来的，换行可能和原来的不完全一样，比如一个文件里混着两种换行。大小对不上就是不一样，不能拿来写回去
        const old = known && exported?.length !== known.size ? undefined : exported
        const current = change.after && !skipped ? await readNew(path.join(repository.root, file)) : undefined
        const now = current?.data
        // 有一边的内容没有的话，既看不了也撤销不了，另一边也不用存
        const isKept = (!change.before || old !== undefined) && (!change.after || now !== undefined)
        const keep = async (mode: SnapshotChange['before'], data: Buffer | undefined, permissions: number | undefined): Promise<FileState | undefined> =>
            mode && { mode, ...(isKept && data && { hash: await keepContent(folder, data) }), ...(permissions !== undefined && { permissions }) }
        signal.throwIfAborted()
        const shown: ChangedFile = {
            path: file,
            ...(from !== undefined && { from }),
            ...(!change.before && { kind: 'new' as const }),
            ...(!change.after && { kind: 'deleted' as const }),
            ...(isKept ? describeFile(old, now) : { look: 'large' as const }),
        }
        recorded.set(change, { shown, stored: { path: file, from, before: await keep(change.before, old, known?.permissions), after: await keep(change.after, now, current?.permissions) } })
    })
    const all = changes.flatMap((change) => recorded.get(change) ?? [])
    signal.throwIfAborted()
    const only = repository.only.map((item) => path.join(repository.root, item))
    await saveChanges(folder, id, { root: repository.root, keep: [...roots, ...only], files: all.map(({ stored }) => stored) })
    return { id, files: all.map(({ shown }) => shown) }
}

async function readNew(file: string): ReturnType<typeof readState> {
    const info = await lstat(file).catch(() => undefined)
    // 刚记完又变大了，很少见
    if (info && info.size > MAX_FILE_BYTES) return undefined
    return readState(file)
}

/** 一次还没告诉 agent 的撤销，或者再改回来。files 是完整路径 */
export type Reverted = { files: string[]; undone: boolean }

/** 聊天记录里还没告诉 agent 的撤销，恢复会话时用。键是改动的 id，先发生的在前 */
export function findReverted(entries: HistoryEntry[]): Map<string, Reverted> {
    const known = new Map<string, string[]>()
    const reverted = new Map<string, Reverted>()
    for (const entry of entries) {
        if (entry.type === 'undo_told') for (const id of entry.changeIds) reverted.delete(id)
        if (entry.type === 'files_changed') known.set(entry.changeId, entry.files.flatMap(({ path: file, from }) => [from, file].filter((item) => item !== undefined).map((item) => path.join(entry.folder, item))))
        if (entry.type === 'changes_undone' || entry.type === 'changes_redone') addReverted(reverted, entry.changeId, { files: known.get(entry.changeId) ?? [], undone: entry.type === 'changes_undone' })
    }
    return reverted
}

/**
 * 记下一次撤销或者再改回来，排在最后：同一个文件在几轮里都有的话，以最后一次为准。
 * 撤销了又改回来的也要说，不能当作抵消了：前一次可能已经跟着消息发出去了，也可能还有别的一轮动过同一个文件
 */
export function addReverted(reverted: Map<string, Reverted>, changeId: string, next: Reverted): void {
    reverted.delete(changeId)
    reverted.set(changeId, next)
}
