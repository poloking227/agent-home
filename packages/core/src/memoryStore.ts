import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { formatMemory, parseMemory, toAuthor, toOneLine, type Memory, type MemoryChange, type SaveMemoryResult, type UndoMemoryResult } from './memory.ts'
import type { ProjectStore } from './projectStore.ts'
import { isNotFound, writeText } from './storage.ts'

/** bot 改记忆的结果。before 和 items 是改之前和改之后的全部记忆；error 是告诉 agent 的话 */
export type ChangeMemoryResult = { ok: true; change: MemoryChange; before: Memory[]; items: Memory[] } | { ok: false; error: string }

/** bot 写的一条最多这么长。记忆每次对话都带着，长的要写成文档。用户自己写的不限制 */
const MAX_BOT_MEMORY_LENGTH = 500

/**
 * 记忆的保存和读取。每个项目一个文件：<项目的文件夹>/memory.md，一行一条，格式见 memory.ts。
 * 用户可以直接编辑它，所以每次都重新读，不留缓存。
 */
export class MemoryStore {
    private readonly projects: ProjectStore

    constructor(projects: ProjectStore) {
        this.projects = projects
    }

    /** 项目的全部记忆，顺序和文件里一样。读不出来时抛出错误，不能当成没有：用户再添加一条，原来的就被盖掉了 */
    async read(projectId: string): Promise<Memory[]> {
        // 和保存一起排队：刚保存完就开始新会话的话，读到的一定是新的
        const items = await this.projects.withProject(projectId, readItems)
        if (!items) throw new Error('This project no longer exists.')
        return items
    }

    /**
     * 整个换成 items。写不进去时抛出错误。
     * @param previous 用户改之前看到的。和文件里现在的不一样，说明文件在别处被改过，这时不保存，免得盖掉那边的改动
     */
    async save(projectId: string, items: Memory[], previous: Memory[]): Promise<SaveMemoryResult> {
        const saved = await this.projects.withProject(projectId, async (folder): Promise<SaveMemoryResult> => {
            if (formatMemory(await readItems(folder)) !== formatMemory(previous)) return { ok: false, changed: true, error: 'memory.md was changed outside Agent Home.' }
            const text = formatMemory(items)
            await writeText(path.join(folder, FILE), text === '' ? '' : `${text}\n`)
            return { ok: true, items: parseMemory(text) }
        })
        return saved ?? { ok: false, error: 'This project no longer exists.' }
    }

    /** bot 加一条，放在最后。by 是它的名字。写不进去时抛出错误，下面几个也一样 */
    add(projectId: string, text: string, by: string): Promise<ChangeMemoryResult> {
        return this.change(projectId, (items) => {
            const problem = findProblem(items, text)
            return problem ?? { after: newMemory(text, by), at: items.length }
        })
    }

    /** bot 改一条，只能改 bot 写的。old 是这一条现在的文字，整行照抄（带着时间和名字）也可以 */
    edit(projectId: string, old: string, text: string, by: string): Promise<ChangeMemoryResult> {
        return this.change(projectId, (items) => {
            const at = findBotMemory(items, old)
            if (typeof at === 'string') return at
            const problem = findProblem(items, text)
            return problem ?? { before: items[at], after: newMemory(text, by), at }
        })
    }

    /** bot 删一条，只能删 bot 写的。old 和 edit 的一样 */
    remove(projectId: string, old: string): Promise<ChangeMemoryResult> {
        return this.change(projectId, (items) => {
            const at = findBotMemory(items, old)
            return typeof at === 'string' ? at : { before: items[at], at }
        })
    }

    /** 撤销 bot 的一次修改，包括原来的时间和作者。这一条后来又变过的话就不动 */
    async undo(projectId: string, { before, after, at }: MemoryChange): Promise<UndoMemoryResult> {
        const undone = await this.change(projectId, (items) => {
            // 按写进文件的样子比：时间只精确到分钟
            const now = after ? items.findIndex((item) => isSame(item, after)) : at
            // 删掉的那条，后来又有了一样的，就不用再放回去
            if (now < 0 || (!after && before && items.some(({ text }) => text === before.text))) return 'This memory has changed since then.'
            return { before: after, after: before, at: now }
        })
        return undone.ok ? { ok: true } : { ok: false, error: undone.error, changed: true }
    }

    /** 改其中一条。plan 看过现在的全部记忆以后决定怎么改，返回文字的话就是不能改的原因 */
    private async change(projectId: string, plan: (items: Memory[]) => MemoryChange | string): Promise<ChangeMemoryResult> {
        const changed = await this.projects.withProject(projectId, async (folder): Promise<ChangeMemoryResult> => {
            const before = await readItems(folder)
            const change = plan(before)
            if (typeof change === 'string') return { ok: false, error: change }
            // at 可能比总数大：撤销删除时，别的也被删掉了。这时放在最后
            const text = formatMemory([...before.slice(0, change.at), ...(change.after ? [change.after] : []), ...before.slice(change.before ? change.at + 1 : change.at)])
            await writeText(path.join(folder, FILE), text === '' ? '' : `${text}\n`)
            return { ok: true, change, before, items: parseMemory(text) }
        })
        return changed ?? { ok: false, error: 'This project no longer exists.' }
    }
}

const isSame = (a: Memory, b: Memory): boolean => formatMemory([a]) === formatMemory([b])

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

/** 找到 bot 写的那一条，返回是第几条，找不到时返回原因。文字相同的有几条时，用户写的那条不算 */
function findBotMemory(items: Memory[], text: string): number | string {
    const wanted = new Set([toOneLine(text), ...parseMemory(text).map((item) => item.text)])
    const at = items.findIndex((item) => item.by !== undefined && wanted.has(item.text))
    if (at >= 0) return at
    if (items.some((item) => wanted.has(item.text))) return 'The user wrote this memory, so you cannot change or delete it.'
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
