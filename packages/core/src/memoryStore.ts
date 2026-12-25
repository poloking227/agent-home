import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isSameFolder } from './folders.ts'
import { gitUserName } from './gitUser.ts'
import { formatMemory, formatTime, parseMemory, toAuthor, toOneLine, type Memory, type MemoryChange, type MoveMemoryResult, type ProjectMemory, type SaveMemoryResult, type UndoMemoryResult } from './memory.ts'
import { isShared, type ProjectStore, type StoredProject } from './projectStore.ts'
import { isNotFound, writeText } from './storage.ts'
import { byFile, isSameItem, TeamMemory, type TeamItem } from './teamMemory.ts'

/** bot 改记忆的结果。before 和 items 是改之前和改之后的全部记忆，sharing 是那时有没有和团队共享；error 是告诉 agent 的话 */
export type ChangeMemoryResult = { ok: true; change: MemoryChange; before: Memory[]; items: Memory[]; sharing: boolean } | { ok: false; error: string }

/** 发给 agent 用的。text 见 formatForAgent；sharedFailed 是团队的读不出来，text 里只有自己的 */
export type AgentMemory = { text: string; sharing: boolean; sharedFailed?: true }

/** bot 写的一条最多这么长。记忆每次对话都带着，长的要写成文档。用户自己写的不限制 */
const MAX_BOT_MEMORY_LENGTH = 500

/** 轮到这次读写时，项目的记忆是什么样子 */
type Opened = {
    /** 项目存数据的文件夹 */
    folder: string
    project: StoredProject
    sharing: boolean
    /** 自己的，顺序和文件里一样 */
    own: Memory[]
    /** 团队的。没有共享，或者读不出来时没有 */
    team?: { store: TeamMemory; items: TeamItem[] }
}

/**
 * 记忆的保存和读取。自己的都在一个文件里：<项目的文件夹>/memory.md，一行一条，格式见 memory.ts；
 * 和团队共享的在主文件夹里，见 teamMemory.ts。项目没有共享时，完全不碰主文件夹。
 * 用户可以直接编辑它们，所以每次都重新读，不留缓存。
 *
 * 两边都要改时，先写团队的，再写自己的，最后才删团队的：中途失败的话，最坏是两边各有一份，不会两边都没有。
 */
export class MemoryStore {
    private readonly projects: ProjectStore
    private readonly nameOf: (folder: string) => Promise<string | undefined>

    /** @param nameOf 用户在主文件夹里的 git 名字，只在用到团队的记忆时才问。测试时换成假的 */
    constructor(projects: ProjectStore, nameOf = gitUserName) {
        this.projects = projects
        this.nameOf = nameOf
    }

    /** 项目的全部记忆，自己的在前。自己的读不出来时抛出错误，不能当成没有：用户再添加一条，原来的就被盖掉了 */
    async read(projectId: string): Promise<ProjectMemory> {
        // 和保存一起排队：刚保存完就开始新会话的话，读到的一定是新的
        const memory = await this.open(projectId, async ({ own, team, sharing }): Promise<ProjectMemory> => {
            return { items: [...own, ...(team?.items ?? [])], sharing, ...(sharing && !team && { sharedFailed: true }) }
        })
        if (!memory) throw new Error('This project no longer exists.')
        return memory
    }

    /** 发给 agent 用的全部记忆。自己的读不出来时抛出错误，和 read 一样 */
    async forAgent(projectId: string): Promise<AgentMemory> {
        const { items, ...rest } = await this.read(projectId)
        return { text: formatForAgent(items, rest.sharing), ...rest }
    }

    /**
     * 整个换成 items，两边的都在里面，规则见 AgentHomeApi.saveMemory。写不进去时抛出错误。
     * @param previous 用户改之前看到的。和文件里现在的不一样，说明文件在别处被改过，这时不保存，免得盖掉那边的改动
     */
    async save(projectId: string, items: Memory[], previous: Memory[]): Promise<SaveMemoryResult> {
        const saved = await this.open(projectId, async (opened): Promise<SaveMemoryResult> => {
            const { own, team, sharing } = opened
            const wanted = items.filter((item) => item.shared)
            const seen = previous.filter((item) => item.shared)
            if (formatMemory(own) !== formatMemory(previous.filter((item) => !item.shared))) return { ok: false, changed: true, error: 'memory.md was changed outside Agent Home.' }
            if (!team && wanted.length + seen.length > 0) return { ok: false, changed: true, error: sharing ? 'The shared memory cannot be read any more.' : 'This project is not shared with a team.' }
            if (team && !isSameList(team.items, seen)) return { ok: false, changed: true, error: 'The shared memory was changed outside Agent Home.' }

            // 同一个文件有两条：要放回来的那条，文件在别处又有了。照着存的话，旧的会占回原来的文件
            const files = wanted.flatMap(({ file }) => file ?? [])
            if (new Set(files).size !== files.length) return { ok: false, changed: true, error: 'A shared memory that is put back is there again.' }

            const newItems = items.filter((item) => !item.shared)
            if (sharing && !newItems.every(fitsOwn)) return { ok: false, error: DOES_NOT_FIT }
            const plan = planTeam(team?.items ?? [], wanted)
            if (!plan) return { ok: false, error: 'A shared memory that has a problem cannot be changed.' }
            const kept = plan.kept
            for (const item of plan.replaced) kept.push(await (await this.teamToWrite(opened)).replace(item))
            for (const item of plan.added) kept.push(await (await this.teamToWrite(opened)).create(item))
            const newOwn = await writeOwn(opened, newItems)
            for (const { file } of plan.removed) await (await this.teamToWrite(opened)).remove(file)
            return { ok: true, items: [...newOwn, ...kept.sort(byFile)] }
        })
        return saved ?? { ok: false, error: 'This project no longer exists.' }
    }

    /**
     * bot 加一条，放在最后。by 是它的名字。写不进去时抛出错误，下面几个也一样。
     * @param place 放在自己的那边，还是团队的那边，team 是会话的主文件夹。项目没有共享时都放自己的；
     *   项目换了主文件夹以后，以前的会话还在旧的里面工作，它知道的是旧的那个仓库的事，不能写进新的，也放自己的
     */
    add(projectId: string, text: string, by: string, place: 'me' | { team: string } = 'me'): Promise<ChangeMemoryResult> {
        return this.change(projectId, async (opened) => {
            const { own, team, sharing, project } = opened
            const isForTeam = sharing && place !== 'me' && (await isSameFolder(place.team, project.folders[0] ?? ''))
            if (isForTeam && !team) return 'The memory shared with the team could not be read, so nothing was saved. Tell the user.'
            return findProblem(usable(opened), text) ?? { after: { ...newMemory(text, by), ...(isForTeam && { shared: true }) }, at: own.length }
        })
    }

    /**
     * bot 改一条，只能改 bot 写的，改完留在原来那一边。old 是这一条现在的文字，整行照抄（带着时间和名字）也可以。
     * @param onlyForUser 这次改动只和用户自己有关，这时团队的不能动，否则用户个人的事就写进了代码仓库
     */
    edit(projectId: string, old: string, text: string, by: string, onlyForUser = false): Promise<ChangeMemoryResult> {
        return this.change(projectId, (opened) => {
            const before = findBotMemory(usable(opened), old)
            if (typeof before === 'string') return before
            if (before.shared && onlyForUser) return FOR_TEAM
            const after: Memory = { ...newMemory(text, by), ...(before.shared && { shared: true, file: before.file }) }
            return findProblem(usable(opened), text) ?? { before, after, at: placeOf(opened, before) }
        })
    }

    /** bot 删一条，只能删 bot 写的。old 和 onlyForUser 同 edit */
    remove(projectId: string, old: string, onlyForUser = false): Promise<ChangeMemoryResult> {
        return this.change(projectId, (opened) => {
            const before = findBotMemory(usable(opened), old)
            if (typeof before === 'string') return before
            return before.shared && onlyForUser ? FOR_TEAM : { before, at: placeOf(opened, before) }
        })
    }

    /** 撤销 bot 的一次修改，包括原来的时间和作者。这一条后来又变过的话就不动。项目现在不共享了，团队的那些照样能撤销 */
    async undo(projectId: string, { before, after, at }: MemoryChange): Promise<UndoMemoryResult> {
        const undone = await this.change(
            projectId,
            (opened) => {
                const now = after && findSame(opened, after)
                if (after && !now) return CHANGED
                // 删掉的那条，后来又有了一样的，就不用再放回去
                if (!after && before && usable(opened).some(({ text }) => text === before.text)) return CHANGED
                // 要放回去的文件又有了，比如用 git 找回来了
                if (before?.file !== undefined && before.file !== after?.file && opened.team?.items.some(({ file }) => file === before.file)) return CHANGED
                return { before: now, after: before, at }
            },
            Boolean(before?.shared || after?.shared),
        )
        return undone.ok ? { ok: true } : { ok: false, error: undone.error, changed: true }
    }

    /** 把 bot 存的一条挪到另一边，时间和是哪个 bot 写的不变。这一条后来又变过的话就不动 */
    async move(projectId: string, { before, after, at }: MemoryChange): Promise<MoveMemoryResult> {
        if (!after) return { ok: false, error: 'A deleted memory cannot be moved.' }
        const moved = await this.change(
            projectId,
            (opened) => {
                if (!after.shared && !opened.sharing) return NOT_SHARING
                const now = findSame(opened, after)
                if (!now) return CHANGED
                if (now.shared) {
                    const { text, updatedAt, by } = now
                    const own: Memory = { text, ...(updatedAt !== undefined && { updatedAt }), ...(by !== undefined && { by }) }
                    return fitsOwn(own) ? { before: now, after: own, at: Math.min(at, opened.own.length) } : DOES_NOT_FIT
                }
                // 从团队的挪出来过的话，用回原来的文件名，git 里就只是改了这个文件
                return { before: now, after: { ...now, shared: true, file: before?.file }, at: opened.own.indexOf(now) }
            },
            Boolean(after.shared),
        )
        if (!moved.ok) return { ok: false, error: moved.error, ...(moved.error === NOT_SHARING && { notSharing: true }), ...(moved.error === CHANGED && { changed: true }) }
        return { ok: true, change: { ...(before && { before }), after: moved.change.after, at: moved.change.at } }
    }

    /**
     * 改其中一条。plan 看过现在的全部记忆以后决定怎么改，返回文字的话就是不能改的原因。
     * plan 给的 before 要是 opened 里的那一条，它和 after 可以不在同一边
     */
    private async change(projectId: string, plan: (opened: Opened) => MemoryChange | string | Promise<MemoryChange | string>, needsTeam = false): Promise<ChangeMemoryResult> {
        const changed = await this.open(
            projectId,
            async (opened): Promise<ChangeMemoryResult> => {
                const { sharing } = opened
                const change = await plan(opened)
                if (typeof change === 'string') return { ok: false, error: change }
                const { before, at } = change
                let { after } = change
                let { own } = opened
                const team = [...(opened.team?.items ?? [])]
                if (after?.shared) {
                    const store = await this.teamToWrite(opened)
                    after = before && isTeamItem(before) && before.file === after.file ? await store.replace({ ...after, shared: true, file: before.file }) : await store.create(after)
                }
                if ((before && !before.shared) || (after && !after.shared)) {
                    const isOwn = before && !before.shared
                    // at 可能比总数大：撤销删除时，别的也被删掉了。这时放在最后
                    const index = isOwn ? own.indexOf(before) : at
                    own = await writeOwn(opened, [...own.slice(0, index), ...(after && !after.shared ? [after] : []), ...own.slice(isOwn ? index + 1 : index)])
                }
                if (before?.file !== undefined && before.file !== after?.file) await (await this.teamToWrite(opened)).remove(before.file)

                const items = team.filter(({ file }) => file !== before?.file)
                if (after && isTeamItem(after)) items.push(after)
                return { ok: true, change: { ...(before && { before }), ...(after && { after }), at }, before: [...opened.own, ...team], items: [...own, ...items.sort(byFile)], sharing }
            },
            needsTeam,
        )
        return changed ?? { ok: false, error: 'This project no longer exists.' }
    }

    /**
     * 要写团队的那份时用，读不出来的不能写。项目没有选过要不要共享，是因为队友共享了才自动用上的话，先记下来是共享的：
     * 不记的话，删掉或者挪走最后一条就变成没有共享了，再也放不回来
     */
    private async teamToWrite({ project, sharing, team }: Opened): Promise<TeamMemory> {
        if (!team) throw new Error('The shared memory could not be read.')
        if (sharing && project.shared === undefined) {
            await this.projects.keepSharing(project)
            project.shared = true
        }
        return team.store
    }

    /**
     * 读出现在的记忆，再做一次读写，和这个项目的其他读写一起排队。项目不存在时返回 undefined。
     * @param needsTeam 一定要用到团队的那份：没有共享也读，读不出来就抛出错误
     */
    private open<T>(projectId: string, work: (opened: Opened) => Promise<T>, needsTeam = false): Promise<T | undefined> {
        return this.projects.withProject(projectId, async (folder, project) => {
            const own = await readItems(folder)
            const sharing = await isShared(project)
            if (!sharing && !needsTeam) return work({ folder, project, sharing, own })
            const main = project.folders[0] ?? ''
            const store = new TeamMemory(main, await this.nameOf(main))
            const items = await store.read().catch((error: unknown) => {
                if (needsTeam) throw error
                console.warn('[memory-store] the shared memory could not be read:', error)
                return undefined
            })
            return work({ folder, project, sharing, own, team: items && { store, items } })
        })
    }
}

/** 告诉 agent 的话 */
const FOR_TEAM = 'This line is for the whole team, so it was left as it is. If what you want to save is only about the user, add a new line for them with add_memory instead.'
const DOES_NOT_FIT = 'This memory cannot be written to memory.md as it is.'
const CHANGED = 'This memory has changed since then.'
const NOT_SHARING = 'This project is not shared with a team any more.'

/**
 * 把全部记忆写成发给 agent 的文字。没有共享时和 memory.md 里一样。
 * 有共享时两份合在一起，按时间排，时间相同的按文字排，和在哪一边没有关系：用户把一条挪到另一边时文字不变，就不用再告诉 agent。
 */
export function formatForAgent(items: Memory[], sharing: boolean): string {
    if (!sharing) return formatMemory(items)
    // 比较写出来的时间，不比较毫秒：夏令时结束的那一小时，自己的那份读不出是前一次还是后一次
    const timeOf = ({ updatedAt }: Memory): string => (updatedAt === undefined ? '' : formatTime(updatedAt))
    const sorted = items.filter((item) => !item.problem).sort((a, b) => compare(timeOf(a), timeOf(b)) || compare(a.text, b.text) || compare(a.by ?? '', b.by ?? ''))
    return formatMemory(sorted)
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const isTeamItem = (item: Memory): item is TeamItem => item.shared === true && item.file !== undefined

/** 两边能用的都在一起 */
const usable = ({ own, team }: Opened): Memory[] => [...own, ...(team?.items.filter((item) => !item.problem) ?? [])]

/** 是自己的里的第几条。团队的不看它，算在自己的后面，以后挪过来时就放在那里 */
const placeOf = ({ own }: Opened, item: Memory): number => (item.shared ? own.length : own.indexOf(item))

/** 找到和 item 一样的那条。按写进文件的样子比：时间只精确到分钟。有问题的文件不算，它们不能动 */
function findSame({ own, team }: Opened, item: Memory): Memory | undefined {
    return item.shared ? team?.items.find((other) => !other.problem && isSameItem(other, item)) : own.find((other) => formatMemory([other]) === formatMemory([item]))
}

/**
 * 写进 memory.md 再读出来还是不是原来的。没有时间的有的不行：只有一个 - 的会消失，开头像时间的会被当成时间，是哪个 bot 写的也写不下。
 * 自己的都是从那里读出来的，所以只有从团队的挪过来时才会遇到
 */
function fitsOwn(item: Memory): boolean {
    const [read, ...more] = parseMemory(formatMemory([item]))
    const timeOf = ({ updatedAt }: Memory): string => (updatedAt === undefined ? '' : formatTime(updatedAt))
    return toOneLine(item.text) === '' || (read !== undefined && more.length === 0 && read.text === toOneLine(item.text) && read.by === item.by && timeOf(read) === timeOf(item))
}

/** 用户看到的团队的那些，是不是就是现在的，不管顺序 */
function isSameList(items: TeamItem[], seen: Memory[]): boolean {
    return items.length === seen.length && items.every((item) => seen.some((other) => isSameItem(item, other)))
}

/** 团队的要改成 wanted，看每个文件要怎么动。没有变的一定不能写，否则 git 里全是多余的改动。要改有问题的文件时返回 undefined */
function planTeam(items: TeamItem[], wanted: Memory[]): Record<'kept' | 'replaced' | 'removed', TeamItem[]> & { added: Memory[] } | undefined {
    const left = new Map(items.map((item) => [item.file, item]))
    const plan = { kept: [] as TeamItem[], replaced: [] as TeamItem[], removed: [] as TeamItem[], added: [] as Memory[] }
    for (const item of wanted) {
        const now = left.get(item.file ?? '')
        if (now && isSameItem(now, item)) plan.kept.push(now)
        else if (now?.problem || item.problem) return undefined
        // 清空了文字的就是要删掉
        else if (toOneLine(item.text) === '') continue
        // 改过的就是用户写的了
        else if (now) plan.replaced.push({ ...item, shared: true, file: now.file, person: undefined })
        // 有 file 的是放回来的，见 TeamMemory.create
        else plan.added.push(item)
        if (now) left.delete(now.file)
    }
    // 有问题的不管界面有没有带回来都留着
    for (const item of left.values()) (item.problem ? plan.kept : plan.removed).push(item)
    return plan
}

/** 时间去掉秒，和写进文件再读出来的一样 */
function newMemory(text: string, by: string): Memory {
    return { text: toOneLine(text), updatedAt: Math.floor(Date.now() / 60_000) * 60_000, by: toAuthor(by) }
}

/** bot 要写的这一条有什么问题 */
function findProblem(items: Memory[], text: string): string | undefined {
    const line = toOneLine(text)
    if (line === '') return 'The memory is empty.'
    if (line.length > MAX_BOT_MEMORY_LENGTH) return `Keep a memory within ${MAX_BOT_MEMORY_LENGTH} characters. Longer things belong in a doc.`
    if (items.some((item) => item.text === line)) return 'The project memory already says this.'
    return undefined
}

/** 找到 bot 写的那一条，找不到时返回原因。文字相同的有几条时，先找整行（带着时间和名字）都一样的，用户写的那条不算 */
function findBotMemory(items: Memory[], text: string): Memory | string {
    const exact = items.find((item) => item.by !== undefined && formatMemory([item]) === toOneLine(text))
    if (exact) return exact
    const wanted = new Set([toOneLine(text), ...parseMemory(text).map((item) => item.text)])
    const found = items.filter((item) => wanted.has(item.text))
    const byBot = found.find((item) => item.by !== undefined)
    if (byBot) return byBot
    if (found[0]) return `${found[0].person === undefined ? 'The user' : 'A teammate of the user'} wrote this memory, so you cannot change or delete it.`
    return 'There is no memory with this text. Copy the whole line from the project memory.'
}

const FILE = 'memory.md'

async function readItems(folder: string): Promise<Memory[]> {
    const data = await readFile(path.join(folder, FILE)).catch((error: unknown) => {
        // 不存在是正常的：还没有写过记忆
        if (isNotFound(error)) return undefined
        throw error
    })
    // fatal：不是 UTF-8 的文件要报错。照样读出来的话是一堆乱码，一保存，原来的文字就没了
    return data ? parseMemory(new TextDecoder('utf-8', { fatal: true }).decode(data)) : []
}

/** 把自己的整个换成 items，返回写好以后读出来的样子。共享着、而且没有变的话不写：只改了团队的，不用因为它写不进去而失败 */
async function writeOwn({ folder, own, sharing }: Opened, items: Memory[]): Promise<Memory[]> {
    const text = formatMemory(items)
    if (sharing && text === formatMemory(own)) return own
    await writeText(path.join(folder, FILE), text === '' ? '' : `${text}\n`)
    return parseMemory(text)
}
