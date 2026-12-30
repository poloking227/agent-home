import { appendFileSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_AGENT, isAgentId } from './agent.ts'
import { toBranchWork, type BranchWork } from './branchWork.ts'
import { isChangedFile } from './changes.ts'
import { isLineCount } from './docHistory.ts'
import { isMemoryChange } from './memory.ts'
import { isPermissionMode } from './permission.ts'
import type { ModelSettings } from './model.ts'
import type { ProjectStore } from './projectStore.ts'
import type { HistoryEntry, SavedSession } from './savedSession.ts'
import { ID_PATTERN, isNotFound, writeJson } from './storage.ts'

/** meta.json 的内容。多出来的几项只在恢复时用，不给界面 */
export type StoredSession = SavedSession & {
    /** agent 自己给会话起的 id，恢复时要告诉它 */
    agentSessionId: string
    /** 会话开始时 bot 的职责。之后修改 bot 不影响它 */
    instructions?: string
    /** agent 知道的那份记忆，格式见 formatMemory。null 是说不准它知道哪份，见 Briefing。加记忆功能之前的会话没有，就是什么都没告诉过它 */
    memory?: string | null
    /** agent 知道的文档列表，格式见 formatDocsForAgent，规则和 memory 一样 */
    docs?: string | null
    /** 告诉它那份列表时，文档在哪个文件夹，见 KnownNotes */
    docsFolder?: string
    /** agent 知道的 skill 列表，格式见 formatSkills，规则和 memory 一样 */
    skills?: string | null
    /** agent 知道的存东西的规则是第几版，见 KnownNotes，规则和 memory 一样 */
    saving?: string | null
}

/** 连续的回复片段攒这么久再写一次。太短会写得很碎，太长的话突然退出时丢得多 */
const FLUSH_DELAY_MS = 500

/**
 * 会话的保存和读取。每个会话一个文件夹：<项目的文件夹>/sessions/<会话 id>/，里面有
 * meta.json（标题、设定等，整个重写）、events.jsonl（聊天记录，一行一条，只往后加）和 changes/（每一轮改动的内容，见 changeFiles.ts）。
 * 分成两个文件，是因为侧栏只需要 meta，不用为了列出会话读完所有聊天记录。
 */
export class SessionStore {
    private readonly projects: ProjectStore
    /** 每个会话的 listWork 读到哪里了、读到过什么，键是聊天记录的文件。文件只往后加，所以只用读新的部分 */
    private readonly work = new Map<string, { size: number; work: BranchWork[] }>()

    constructor(projects: ProjectStore) {
        this.projects = projects
    }

    /** 项目的全部会话，没有排序。某个读不出来就跳过并记日志；整个目录读不出来时抛出错误 */
    async list(projectId: string): Promise<SavedSession[]> {
        const stored = await this.readAll(projectId)
        return stored.map(({ id, botId, agentId, title, folders, permissionMode, modelSettings, updatedAt }) => ({ id, botId, agentId, title, folders, permissionMode, modelSettings, updatedAt }))
    }

    async get(projectId: string, id: string): Promise<StoredSession | undefined> {
        const folder = this.folder(projectId, id)
        if (!folder) return undefined
        try {
            const data: unknown = JSON.parse(await readFile(path.join(folder, 'meta.json'), 'utf8'))
            // 能选 agent 之前的会话没有写用哪个，都是 Codex。模型设定坏了不影响看记录，去掉它，恢复时用默认的
            if (isStoredSession(data) && data.id === id) return { ...data, agentId: data.agentId ?? DEFAULT_AGENT, modelSettings: isModelSettings(data.modelSettings) ? data.modelSettings : undefined }
            console.warn(`[session-store] meta.json of ${id} has unexpected content, skipped`)
        } catch (error) {
            // 不存在是正常的：会话刚被删掉
            if (!isNotFound(error)) console.warn(`[session-store] could not read session ${id}:`, error)
        }
        return undefined
    }

    /**
     * 保存一个新的会话和它的第一条记录，之后用 recorder 接着写。项目不存在时抛出错误。
     * 先写记录再写 meta.json：列出会话时只看 meta.json，这样中途失败的话，不会留下一个打不开的会话。
     */
    async create(projectId: string, session: StoredSession, first: HistoryEntry): Promise<void> {
        const folder = this.folder(projectId, session.id)
        if (!folder) throw new Error(`Invalid session: ${session.id}`)
        const done = await this.projects.withProject(projectId, async () => {
            await mkdir(folder, { recursive: true, mode: 0o700 })
            await writeFile(path.join(folder, 'events.jsonl'), JSON.stringify(first), { mode: 0o600 })
            await writeJson(path.join(folder, 'meta.json'), session)
            return true
        })
        if (!done) throw new Error('This project no longer exists.')
    }

    /** 更新会话的一部分设定。会话不存在时忽略 */
    async update(projectId: string, id: string, change: Partial<Pick<StoredSession, 'permissionMode' | 'modelSettings' | 'updatedAt' | 'memory' | 'docs' | 'docsFolder' | 'skills' | 'saving'>>): Promise<void> {
        const folder = this.folder(projectId, id)
        if (!folder) return
        await this.projects.withProject(projectId, async () => {
            const existing = await this.get(projectId, id)
            if (existing) await writeJson(path.join(folder, 'meta.json'), { ...existing, ...change })
        })
    }

    /** 删除会话和它的聊天记录。不存在时忽略。不动 agent 自己保存的那一份 */
    async delete(projectId: string, id: string): Promise<void> {
        const folder = this.folder(projectId, id)
        if (folder) await this.projects.exclusive(projectId, () => rm(folder, { recursive: true, force: true }))
    }

    /** 删除和某个 bot 的所有会话 */
    async deleteByBot(projectId: string, botId: string): Promise<void> {
        for (const session of await this.readAll(projectId)) {
            if (session.botId === botId) await this.delete(projectId, session.id)
        }
    }

    /**
     * 读出全部聊天记录。写到一半被强制结束时，最后一行可能不完整，看不懂的行都跳过。
     * 没有跑完的那一轮补上一条 interrupted。
     */
    async readHistory(projectId: string, id: string): Promise<HistoryEntry[]> {
        const folder = this.folder(projectId, id)
        if (!folder) throw new Error('This chat no longer exists.')
        const text = await readFile(path.join(folder, 'events.jsonl'), 'utf8')
        const entries: HistoryEntry[] = []
        let running = false
        for (const line of text.split('\n')) {
            const entry = parseEntry(line)
            if (!entry) continue
            if (entry.type === 'user' && running) entries.push({ type: 'interrupted' })
            if (entry.type === 'user') running = true
            if (entry.type === 'turn_end') running = false
            entries.push(entry)
        }
        if (running) entries.push({ type: 'interrupted' })
        return entries
    }

    /** 每个会话往哪些分支上提交过，用来找出它的 PR。最近聊过的在前，没有的不列 */
    async listWork(projectId: string): Promise<{ sessionId: string; work: BranchWork[] }[]> {
        const sessions = (await this.readAll(projectId)).sort((a, b) => b.updatedAt - a.updatedAt)
        const found: { sessionId: string; work: BranchWork[] }[] = []
        // 一个个读：第一次要读全部的聊天记录，一起读会占很多内存
        for (const { id } of sessions) found.push({ sessionId: id, work: await this.readWork(projectId, id) })
        return found.filter(({ work }) => work.length > 0)
    }

    private async readWork(projectId: string, id: string): Promise<BranchWork[]> {
        const folder = this.folder(projectId, id)
        if (!folder) return []
        const file = path.join(folder, 'events.jsonl')
        let handle
        try {
            handle = await open(file)
            const { size } = await handle.stat()
            const saved = this.work.get(file)
            // 变短了就是换过一份，从头读
            const known = saved && saved.size <= size ? saved : { size: 0, work: [] }
            if (known.size === size) return known.work
            const added = Buffer.alloc(size - known.size)
            await handle.read(added, 0, added.length, known.size)
            // 聊天记录可能很长，只有这两种才要解析
            const lines = added.toString('utf8').split('\n').filter((line) => line.includes('"git_done"') || line.includes('"branches_worked"'))
            const found = lines.flatMap((line) => {
                const entry = parseEntry(line)
                return entry ? toBranchWork(entry) : []
            })
            const work = [...known.work, ...found]
            this.work.set(file, { size, work })
            return work
        } catch (error) {
            // 不影响别的会话
            if (!isNotFound(error)) console.warn(`[session-store] could not read the branches of ${id}:`, error)
            return []
        } finally {
            await handle?.close()
        }
    }

    /** 往会话里写聊天记录用。会话要已经保存过 */
    recorder(projectId: string, id: string): SessionRecorder {
        const folder = this.folder(projectId, id)
        if (!folder) throw new Error(`Invalid session: ${id}`)
        return new SessionRecorder(path.join(folder, 'events.jsonl'))
    }

    /** 会话放改动的文件夹，不检查它是否存在。id 的格式不对时是 undefined */
    changesFolder(projectId: string, id: string): string | undefined {
        const folder = this.folder(projectId, id)
        return folder && path.join(folder, 'changes')
    }

    private async readAll(projectId: string): Promise<StoredSession[]> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) return []
        const names = await readdir(path.join(projectFolder, 'sessions')).catch((error: unknown) => {
            // 不存在是正常的：这个项目还没有聊过
            if (isNotFound(error)) return []
            throw error
        })
        const found = await Promise.all(names.filter((name) => ID_PATTERN.test(name)).map((id) => this.get(projectId, id)))
        return found.filter((session) => session !== undefined)
    }

    private folder(projectId: string, id: string): string | undefined {
        const projectFolder = this.projects.folderOf(projectId)
        return projectFolder && ID_PATTERN.test(id) ? path.join(projectFolder, 'sessions', id) : undefined
    }
}

/**
 * 把一个会话的聊天记录陆续写进文件。
 * 回复是一小段一小段来的，连着的几段先攒在一起再写，否则一条回复会写成几百行。
 * 用同步的写法：顺序一定对，退出 App 时也能马上写完；每次只有几 KB，不会卡住。
 */
export class SessionRecorder {
    private readonly file: string
    /** 攒着还没写的回复片段 */
    private pending: Extract<HistoryEntry, { type: 'message_delta' | 'thought_delta' }> | undefined
    private timer: NodeJS.Timeout | undefined

    constructor(file: string) {
        this.file = file
    }

    add(entry: HistoryEntry): void {
        if (entry.type !== 'message_delta' && entry.type !== 'thought_delta') {
            this.flush()
            this.write(entry)
            return
        }
        if (this.pending?.type === entry.type && this.pending.messageId === entry.messageId) {
            this.pending = { ...this.pending, text: this.pending.text + entry.text }
        } else {
            this.flush()
            this.pending = entry
        }
        this.timer ??= setTimeout(() => this.flush(), FLUSH_DELAY_MS)
    }

    /** 马上写完攒着的内容。不再使用前要调用 */
    flush(): void {
        clearTimeout(this.timer)
        this.timer = undefined
        if (this.pending) this.write(this.pending)
        this.pending = undefined
    }

    private write(entry: HistoryEntry): void {
        try {
            // 换行放在前面：上次如果只写了半行，新的一条也能从新的一行开始
            appendFileSync(this.file, `\n${JSON.stringify(entry)}`, { mode: 0o600 })
        } catch (error) {
            // 会话刚被删掉时文件夹已经不在了，是正常的
            if (!isNotFound(error)) console.error('[session-store] could not save a chat entry:', error)
        }
    }
}

/** 文件可能被手动改过，或者来自更新的版本。每一项都要检查，漏掉一处就可能让整个界面出错 */
function parseEntry(line: string): HistoryEntry | undefined {
    if (!line) return undefined
    try {
        const data: unknown = JSON.parse(line)
        return isHistoryEntry(data) ? data : undefined
    } catch {
        return undefined
    }
}

type Fields = Record<string, unknown>

function isObject(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null
}

const isText = (value: unknown): boolean => typeof value === 'string'
const isOptionalText = (value: unknown): boolean => value === undefined || isText(value)
const isOptionalTrue = (value: unknown): boolean => value === undefined || value === true
const isOneOf = (value: unknown, ...allowed: (string | undefined)[]): boolean => allowed.some((item) => item === value)

function isHistoryEntry(data: unknown): data is HistoryEntry {
    if (!isObject(data)) return false
    switch (data.type) {
        case 'user':
            return isText(data.text)
        case 'message_delta':
        case 'thought_delta':
            return isText(data.text) && isOptionalText(data.messageId)
        case 'tool_call':
            return isText(data.toolCallId) && isText(data.title) && isToolKind(data.kind) && isToolStatus(data.status)
        case 'tool_call_update':
            return isText(data.toolCallId) && isOptionalText(data.title) && isToolKind(data.kind) && (data.status === undefined || isToolStatus(data.status))
        case 'permission_request':
            return isText(data.requestId) && isText(data.title) && Array.isArray(data.options) && data.options.every(isPermissionOption)
        case 'permission_answer':
            return isText(data.requestId) && isText(data.optionId)
        case 'memory_updated':
        case 'docs_updated':
        case 'skills_updated':
            return true
        case 'memory_saved':
            return isText(data.changeId) && isMemoryChange(data.change) && isOptionalTrue(data.sharing)
        case 'memory_moved':
            return isText(data.changeId) && isMemoryChange(data.change)
        case 'memory_undone':
            return isText(data.changeId)
        case 'doc_saved':
            return isText(data.title) && typeof data.created === 'boolean' && [data.note, data.historyId].every(isOptionalText) && isOneOf(typeof data.version, 'undefined', 'number') && (data.lines === undefined || isLineCount(data.lines)) && [data.sharing, data.shared].every(isOptionalTrue)
        case 'files_changed':
            return [data.changeId, data.folder].every(isText) && isOptionalText(data.repo) && Array.isArray(data.files) && data.files.length > 0 && data.files.every(isChangedFile) && isOptionalTrue(data.others)
        case 'changes_not_recorded':
            return isOptionalText(data.repo)
        case 'changes_undone':
        case 'changes_redone':
            return isText(data.changeId)
        case 'undo_told':
            return Array.isArray(data.changeIds) && data.changeIds.every(isText)
        case 'branches_worked':
            return isText(data.folder) && Array.isArray(data.branches) && data.branches.every(isText) && typeof data.at === 'number'
        case 'fix_sent':
            return isOneOf(data.what, 'checks', 'comments') && typeof data.count === 'number'
        case 'git_done':
            return (
                [data.id, data.folder, data.branch].every(isText) &&
                isOneOf(typeof data.at, 'undefined', 'number') &&
                ((data.did === 'committed' && [data.commit, data.subject].every(isText) && isOptionalTrue(data.newBranch)) || (data.did === 'pushed' && isText(data.site)) || ((data.did === 'pull_request' || data.did === 'merged') && [data.url, data.into].every(isText)) || (data.did === 'switched' && isText(data.into) && [data.updated, data.deleted].every(isOptionalTrue)))
            )
        case 'git_told':
            return Array.isArray(data.ids) && data.ids.every(isText)
        case 'turn_end':
            return isOneOf(data.reason, 'end_turn', 'cancelled', 'error', 'max_tokens', 'max_turn_requests', 'refusal')
        default:
            return false
    }
}

const isToolKind = (value: unknown): boolean => isOneOf(value, undefined, 'read', 'edit', 'run')
const isToolStatus = (value: unknown): boolean => isOneOf(value, 'pending', 'in_progress', 'completed', 'failed')

function isPermissionOption(value: unknown): boolean {
    return isObject(value) && isText(value.id) && isText(value.label) && isOneOf(value.kind, 'allow_once', 'allow_always', 'reject_once', 'reject_always')
}

/** 不检查 modelSettings，由调用方单独处理 */
function isStoredSession(data: unknown): data is Omit<StoredSession, 'agentId'> & Partial<Pick<StoredSession, 'agentId'>> {
    if (!isObject(data)) return false
    const { id, botId, agentId, title, folders, permissionMode, updatedAt, agentSessionId, instructions, memory, docs, docsFolder, skills, saving } = data
    return (
        [id, botId, title, agentSessionId].every(isText) &&
        (agentId === undefined || isAgentId(agentId)) &&
        typeof updatedAt === 'number' &&
        [instructions, docsFolder].every(isOptionalText) &&
        [memory, docs, skills, saving].every((known) => known === null || isOptionalText(known)) &&
        isPermissionMode(permissionMode) &&
        Array.isArray(folders) &&
        folders.length > 0 &&
        folders.every((folder) => typeof folder === 'string' && path.isAbsolute(folder))
    )
}

function isModelSettings(data: unknown): data is ModelSettings {
    if (!isObject(data) || !isText(data.modelId) || !isOptionalText(data.effortId)) return false
    const isChoices = (value: unknown): value is Fields[] => Array.isArray(value) && value.every((item) => isObject(item) && isText(item.id) && isText(item.label) && isOptionalText(item.description))
    return isChoices(data.efforts) && isChoices(data.models) && data.models.every((model) => model.efforts === undefined || isChoices(model.efforts))
}
