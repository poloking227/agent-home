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
 * 项目的保存和读取。每个项目一个文件夹：<dir>/<项目 id>/project.json，
 * 以后的会话、文档、记忆也放在同一个文件夹里，删除项目时一起删掉。
 * dir 由调用方决定，core 不规定数据放在哪。
 */
export class ProjectStore {
    private readonly dir: string

    constructor(dir: string) {
        this.dir = dir
    }

    /** 所有项目，先建的在前。读不出来的跳过并记日志，一个坏文件不能让所有项目都打不开 */
    async list(): Promise<Project[]> {
        const names = await readdir(this.dir).catch(() => [] as string[])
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
        const problem = (await checkFolders(draft.folders)).find((item) => item !== null)
        if (problem) return { ok: false, error: problem }

        const existing = draft.id === undefined ? undefined : await this.read(draft.id)
        if (draft.id !== undefined && !existing) return { ok: false, error: 'This project no longer exists.' }

        const project: Project = { id: existing?.id ?? randomUUID(), name: draft.name.trim() || path.basename(main), folders: draft.folders }
        await this.write({ ...project, createdAt: existing?.createdAt ?? new Date().toISOString() })
        return { ok: true, project }
    }

    /** 删除项目的全部记录，不动用户的文件夹。项目不存在时忽略 */
    async delete(id: string): Promise<void> {
        if (!ID_PATTERN.test(id)) return
        await rm(path.join(this.dir, id), { recursive: true, force: true })
    }

    private async read(id: string): Promise<StoredProject | undefined> {
        if (!ID_PATTERN.test(id)) return undefined
        try {
            const data: unknown = JSON.parse(await readFile(path.join(this.dir, id, 'project.json'), 'utf8'))
            if (isStoredProject(data) && data.id === id) return data
            console.warn(`[project-store] project.json of ${id} has unexpected content, skipped`)
        } catch (error) {
            console.warn(`[project-store] could not read project ${id}:`, error)
        }
        return undefined
    }

    /**
     * 先写到临时文件，写完再改名。改名是一步完成的，写到一半被强制结束时，
     * 原来的 project.json 还是完整的；直接写的话会留下半截内容，项目就打不开了。
     */
    private async write(project: StoredProject): Promise<void> {
        const folder = path.join(this.dir, project.id)
        // 0o700：只有当前用户能打开。以后这里会有聊天记录，不该让电脑上的其他用户看到。Windows 上没有作用
        await mkdir(folder, { recursive: true, mode: 0o700 })
        const temporary = path.join(folder, `project.json.${randomUUID()}.tmp`)
        await writeFile(temporary, `${JSON.stringify(project, null, 4)}\n`)
        await rename(temporary, path.join(folder, 'project.json'))
    }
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
        folders.every((folder) => typeof folder === 'string')
    )
}
