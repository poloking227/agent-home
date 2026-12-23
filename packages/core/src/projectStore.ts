import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { checkFolders } from './folders.ts'
import type { Project, ProjectDraft, SaveProjectResult } from './project.ts'

/** 项目文件夹的名字就是 id，只允许 randomUUID 的格式。id 来自网页，不检查的话 '../..' 会让我们读写或删除别处的文件 */
const ID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** project.json 的内容。createdAt 只用来排序，不给界面 */
type StoredProject = Project & { createdAt: string }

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
        return found
            .filter((project) => project !== undefined)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .map(({ id, name, folders }) => ({ id, name, folders }))
    }

    async get(id: string): Promise<Project | undefined> {
        const project = await this.read(id)
        return project && { id: project.id, name: project.name, folders: project.folders }
    }

    /** 新建或修改。文件夹有任何问题都不保存，返回第一个问题 */
    async save(draft: ProjectDraft): Promise<SaveProjectResult> {
        const main = draft.folders[0]
        if (!main) return { ok: false, error: 'Add at least one folder.' }
        const problem = (await this.checkFolders(draft.folders)).find((item) => item !== null)
        if (problem) return { ok: false, error: problem }

        const { id } = draft
        const name = draft.name.trim() || path.basename(main) || main
        if (id === undefined) {
            const project: Project = { id: randomUUID(), name, folders: draft.folders }
            // 0o700：只有当前用户能打开。以后这里会有聊天记录，不该让电脑上的其他用户看到。Windows 上没有作用
            await mkdir(path.join(this.dir, project.id), { recursive: true, mode: 0o700 })
            await this.write({ ...project, createdAt: new Date().toISOString() })
            return { ok: true, project }
        }
        return this.exclusive(id, async (): Promise<SaveProjectResult> => {
            const existing = await this.read(id)
            if (!existing) return { ok: false, error: 'This project no longer exists.' }
            const project: Project = { id: existing.id, name, folders: draft.folders }
            await this.write({ ...project, createdAt: existing.createdAt })
            return { ok: true, project }
        })
    }

    /** 删除项目的全部记录，不动用户的文件夹。项目不存在时忽略 */
    async delete(id: string): Promise<void> {
        if (!ID_PATTERN.test(id)) return
        await this.exclusive(id, () => rm(path.join(this.dir, id), { recursive: true, force: true }))
    }

    /**
     * 同一个项目的修改和删除排队执行，一个做完再做下一个。
     * 不排队的话，"读出来 → 改 → 写回去"的中间项目被删掉，写回去时它又会出现。
     */
    private exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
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
            if (isStoredProject(data) && data.id === id) return data
            console.warn(`[project-store] project.json of ${id} has unexpected content, skipped`)
        } catch (error) {
            // 不存在是正常的：项目刚被删掉
            if (!isNotFound(error)) console.warn(`[project-store] could not read project ${id}:`, error)
        }
        return undefined
    }

    /**
     * 先写到临时文件，写完再改名。改名是一步完成的，写到一半被强制结束时，
     * 原来的 project.json 还是完整的；直接写的话会留下半截内容，项目就打不开了。
     */
    private async write(project: StoredProject): Promise<void> {
        const folder = path.join(this.dir, project.id)
        const temporary = path.join(folder, `project.json.${randomUUID()}.tmp`)
        try {
            await writeFile(temporary, `${JSON.stringify(project, null, 4)}\n`)
            await rename(temporary, path.join(folder, 'project.json'))
        } catch (error) {
            // 比如磁盘满了。不清理的话，每重试一次就多一个残留的文件
            await rm(temporary, { force: true }).catch(() => {})
            throw error
        }
    }
}

function isNotFound(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** 文件可能被手动改过，读出来先检查，不能直接当成 StoredProject 用 */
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
