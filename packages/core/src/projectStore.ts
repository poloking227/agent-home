import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { checkFolders } from './folders.ts'
import type { Project, ProjectDraft, SaveProjectResult } from './project.ts'
import { ID_PATTERN, isNotFound, writeJson } from './storage.ts'
import { followsTeam } from './teamMemory.ts'

/** project.json 的内容 */
export type StoredProject = Omit<Project, 'shared'> & {
    /** 用户选了要不要和团队共享。没有就是没选过，这时看主文件夹里有没有团队的内容，见 isShared */
    shared?: boolean
    /** 只用来排序，不给界面 */
    createdAt: string
}

/** 项目现在有没有和团队共享。每次都重新看，队友共享的内容可能刚拉下来 */
export async function isShared({ shared, folders }: StoredProject): Promise<boolean> {
    return shared ?? followsTeam(folders[0] ?? '')
}

async function toProject(stored: StoredProject): Promise<Project> {
    return { id: stored.id, name: stored.name, folders: stored.folders, shared: await isShared(stored) }
}

/**
 * 项目的保存和读取。每个项目一个文件夹：<dataDir>/projects/<项目 id>/project.json，
 * 以后的会话、文档、记忆也放在同一个文件夹里，删除项目时一起删掉。
 * dataDir 由调用方决定，core 不规定数据放在哪。
 */
export class ProjectStore {
    private readonly dataDir: string
    private readonly dir: string
    /** 每个项目排队中的最后一个写操作，见 exclusive */
    private readonly queues = new Map<string, Promise<unknown>>()

    constructor(dataDir: string) {
        this.dataDir = dataDir
        this.dir = path.join(dataDir, 'projects')
    }

    /** 检查几个文件夹能不能放在同一个项目里，见 folders.ts */
    checkFolders(folders: string[]): Promise<(string | null)[]> {
        return checkFolders(folders, this.dataDir)
    }

    /**
     * 所有项目，先建的在前。某个项目读不出来就跳过并记日志，一个坏文件不能让所有项目都打不开。
     * 整个目录读不出来（比如没有权限）时抛出错误：返回空的话，用户会以为项目全没了
     */
    async list(): Promise<Project[]> {
        const names = await readdir(this.dir).catch((error: unknown) => {
            // 不存在是正常的：还没有建过项目
            if (isNotFound(error)) return []
            throw error
        })
        const found = await Promise.all(names.filter((name) => ID_PATTERN.test(name)).map((id) => this.read(id)))
        const projects = found.filter((project) => project !== undefined).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        return Promise.all(projects.map(toProject))
    }

    async get(id: string): Promise<Project | undefined> {
        const project = await this.read(id)
        return project && toProject(project)
    }

    /** 新建或修改。文件夹有任何问题都不保存，返回第一个问题 */
    async save(draft: ProjectDraft): Promise<SaveProjectResult> {
        const main = draft.folders[0]
        if (!main) return { ok: false, error: 'Add at least one folder.' }
        const problem = (await this.checkFolders(draft.folders)).find((item) => item !== null)
        if (problem) return { ok: false, error: problem }

        const { id, folders, shared } = draft
        const name = draft.name.trim() || path.basename(main) || main
        // 没有勾、本来就没有共享、也没有团队的内容时，不算用户选过不用，以后队友共享了照样自动用上。以前明确选过不用的，仍然不用
        const toChoice = async (existing?: StoredProject): Promise<boolean | undefined> => {
            if (shared) return true
            return existing?.shared !== undefined || (existing && (await isShared(existing))) || (await followsTeam(main)) ? false : undefined
        }
        if (id === undefined) {
            const newId = randomUUID()
            // 0o700：只有当前用户能打开。以后这里会有聊天记录，不该让电脑上的其他用户看到。Windows 上没有作用
            await mkdir(path.join(this.dir, newId), { recursive: true, mode: 0o700 })
            await this.write({ id: newId, name, folders, shared: await toChoice(), createdAt: new Date().toISOString() })
            return { ok: true, project: { id: newId, name, folders, shared } }
        }
        return this.exclusive(id, async (): Promise<SaveProjectResult> => {
            const existing = await this.read(id)
            if (!existing) return { ok: false, error: 'This project no longer exists.' }
            await this.write({ id: existing.id, name, folders, shared: await toChoice(existing), createdAt: existing.createdAt })
            return { ok: true, project: { id: existing.id, name, folders, shared } }
        })
    }

    /** 删除项目的全部记录，不动用户的文件夹。项目不存在时忽略 */
    async delete(id: string): Promise<void> {
        if (!ID_PATTERN.test(id)) return
        await this.exclusive(id, () => rm(path.join(this.dir, id), { recursive: true, force: true }))
    }

    /** 项目存数据的文件夹，不检查它是否存在。id 的格式不对时是 undefined */
    folderOf(id: string): string | undefined {
        return ID_PATTERN.test(id) ? path.join(this.dir, id) : undefined
    }

    /**
     * 在项目的文件夹里做一次写操作，和这个项目的修改、删除一起排队。work 拿到的 project 是轮到它时的设定。项目不存在时什么也不做，返回 undefined。
     * 项目里的其他东西（比如 Bot）都要通过它来写：不排队的话，项目刚删掉，文件夹又会被建出来。
     */
    withProject<T>(id: string, work: (folder: string, project: StoredProject) => Promise<T>): Promise<T | undefined> {
        return this.exclusive(id, async () => {
            const project = await this.read(id)
            return project && work(path.join(this.dir, id), project)
        })
    }

    /** 记下来项目和团队共享，用户没有选过时用。只能在 withProject 的 work 里调用，project 是它给的那份 */
    async keepSharing(project: StoredProject): Promise<void> {
        await this.write({ ...project, shared: true })
    }

    /**
     * 同一个项目的修改和删除排队执行，一个做完再做下一个。
     * 不排队的话，"读出来 → 改 → 写回去"的中间项目被删掉，写回去时它又会出现。
     * 它不检查项目是否存在，要写东西时用 withProject。
     */
    exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
        const previous = this.queues.get(id) ?? Promise.resolve()
        // 前一个失败了也要继续，所以成功和失败都执行 work
        const current = previous.then(work, work)
        this.queues.set(id, current)
        const forget = (): void => {
            if (this.queues.get(id) === current) this.queues.delete(id)
        }
        void current.then(forget, forget)
        return current
    }

    private async read(id: string): Promise<StoredProject | undefined> {
        if (!ID_PATTERN.test(id)) return undefined
        try {
            const data: unknown = JSON.parse(await readFile(path.join(this.dir, id, 'project.json'), 'utf8'))
            // 共享的设定坏了不影响用项目，当作没选过
            if (isStoredProject(data) && data.id === id) return { ...data, shared: typeof data.shared === 'boolean' ? data.shared : undefined }
            console.warn(`[project-store] project.json of ${id} has unexpected content, skipped`)
        } catch (error) {
            // 不存在是正常的：项目刚被删掉
            if (!isNotFound(error)) console.warn(`[project-store] could not read project ${id}:`, error)
        }
        return undefined
    }

    private write(project: StoredProject): Promise<void> {
        return writeJson(path.join(this.dir, project.id, 'project.json'), project)
    }
}

/** 文件可能被手动改过，读出来先检查，不能直接当成 StoredProject 用。不检查 shared，由调用方单独处理 */
function isStoredProject(data: unknown): data is StoredProject {
    if (typeof data !== 'object' || data === null) return false
    const { id, name, folders, createdAt } = data as Record<string, unknown>
    return (
        typeof id === 'string' &&
        typeof name === 'string' &&
        typeof createdAt === 'string' &&
        Array.isArray(folders) &&
        folders.length > 0 &&
        folders.every((folder) => typeof folder === 'string' && path.isAbsolute(folder))
    )
}
