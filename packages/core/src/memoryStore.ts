import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { formatMemory, parseMemory, type Memory, type SaveMemoryResult } from './memory.ts'
import type { ProjectStore } from './projectStore.ts'
import { isNotFound, writeText } from './storage.ts'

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
