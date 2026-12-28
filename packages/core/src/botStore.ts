import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_AGENT, isAgentId, type AgentId } from './agent.ts'
import { BOT_ICONS, isBotIcon, type Bot, type BotDraft, type BotIcon, type SaveBotResult } from './bot.ts'
import { DEFAULT_PERMISSION_MODE, isPermissionMode } from './permission.ts'
import type { ProjectStore } from './projectStore.ts'
import { ID_PATTERN, isNotFound, writeJson } from './storage.ts'

/** 每个项目自带的通用 Bot，不用先新建就能开始对话。没有职责，就是 agent 本来的样子。它不存成文件，所以也改不了、删不掉 */
const GENERAL_BOT: Omit<Bot, 'agentId'> = { id: 'general', name: 'General', icon: 'classic', instructions: '', permissionMode: DEFAULT_PERMISSION_MODE, builtIn: true }

/** 文件的内容。createdAt 只用来排序，不给界面。icon 可能没有（加图标之前建的），也可能被手动改成了不认识的。agentId 在能选 agent 之前建的没有 */
type StoredBot = Omit<Bot, 'icon' | 'builtIn' | 'agentId'> & { icon?: unknown; agentId?: AgentId; createdAt: string }

/**
 * Bot 的保存和读取。每个 Bot 一个文件：<项目的文件夹>/bots/<Bot 的 id>.json，删除项目时一起删掉。
 * 写操作都通过 ProjectStore.withProject 排队，不会和删除项目撞在一起。
 */
export class BotStore {
    private readonly projects: ProjectStore
    private readonly generalAgent: () => Promise<AgentId>

    /** @param generalAgent General 用哪个 agent。用户改不了它，所以要看这台电脑上装了哪个 */
    constructor(projects: ProjectStore, generalAgent: () => Promise<AgentId> = async () => DEFAULT_AGENT) {
        this.projects = projects
        this.generalAgent = generalAgent
    }

    /** 项目的全部 Bot：General 在最前，其余先建的在前。某个文件读不出来就跳过并记日志；项目不存在，或者整个目录读不出来时抛出错误 */
    async list(projectId: string): Promise<Bot[]> {
        const folder = this.folder(projectId)
        // 项目可能刚在别处被删掉。不检查的话会只返回 General，看起来像一个正常的空项目
        if (!folder || !(await this.projects.get(projectId))) throw new Error('This project no longer exists.')
        const names = await readdir(folder).catch((error: unknown) => {
            // 不存在是正常的：这个项目还没有建过 Bot
            if (isNotFound(error)) return []
            throw error
        })
        const ids = names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length))
        const found = await Promise.all(ids.map((id) => this.read(folder, id)))
        const own = found.filter((bot) => bot !== undefined).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        return [await this.general(), ...withIcons(own)]
    }

    /** 单独读一个 Bot，不带图标：文件里没有图标的，要和别的 Bot 放在一起才知道该用哪个 */
    async get(projectId: string, id: string): Promise<Omit<Bot, 'icon'> | undefined> {
        if (id === GENERAL_BOT.id) return this.general()
        const folder = this.folder(projectId)
        const stored = folder && (await this.read(folder, id))
        return stored ? toBot(stored) : undefined
    }

    /** 新建或修改。General 的 id 不是我们生成的格式，读不到，所以会返回"不存在" */
    async save(projectId: string, draft: BotDraft): Promise<SaveBotResult> {
        const name = draft.name.trim()
        if (!name) return { ok: false, error: 'Give the bot a name.' }
        const saved = await this.projects.withProject(projectId, async (projectFolder): Promise<SaveBotResult> => {
            const folder = path.join(projectFolder, 'bots')
            const existing = draft.id === undefined ? undefined : await this.read(folder, draft.id)
            if (draft.id !== undefined && !existing) return { ok: false, error: 'This bot no longer exists.' }
            const modelId = draft.modelId?.trim() || undefined
            const bot: Bot = {
                id: existing?.id ?? randomUUID(),
                name,
                icon: draft.icon,
                instructions: draft.instructions.trim(),
                agentId: draft.agentId,
                modelId,
                effortId: modelId === undefined ? undefined : draft.effortId?.trim() || undefined,
                permissionMode: draft.permissionMode,
            }
            await mkdir(folder, { recursive: true, mode: 0o700 })
            await writeJson(path.join(folder, `${bot.id}.json`), { ...bot, createdAt: existing?.createdAt ?? new Date().toISOString() })
            return { ok: true, bot }
        })
        return saved ?? { ok: false, error: 'This project no longer exists.' }
    }

    /** 删除 Bot。不存在，或者是 General 时忽略。不用 withProject：project.json 坏了的话它什么也不做，用户却会以为删掉了 */
    async delete(projectId: string, id: string): Promise<void> {
        const folder = this.folder(projectId)
        if (!folder || !ID_PATTERN.test(id)) return
        await this.projects.exclusive(projectId, () => rm(path.join(folder, `${id}.json`), { force: true }))
    }

    private async general(): Promise<Bot> {
        return { ...GENERAL_BOT, agentId: await this.generalAgent() }
    }

    private folder(projectId: string): string | undefined {
        const projectFolder = this.projects.folderOf(projectId)
        return projectFolder && path.join(projectFolder, 'bots')
    }

    private async read(folder: string, id: string): Promise<StoredBot | undefined> {
        if (!ID_PATTERN.test(id)) return undefined
        try {
            const data: unknown = JSON.parse(await readFile(path.join(folder, `${id}.json`), 'utf8'))
            if (isStoredBot(data) && data.id === id) return data
            console.warn(`[bot-store] ${id}.json has unexpected content, skipped`)
        } catch (error) {
            // 不存在是正常的：Bot 刚被删掉
            if (!isNotFound(error)) console.warn(`[bot-store] could not read bot ${id}:`, error)
        }
        return undefined
    }
}

/** 只取认识的字段：文件可能被手动加过别的内容，比如 builtIn */
function toBot({ id, name, instructions, agentId = DEFAULT_AGENT, modelId, effortId, permissionMode }: StoredBot): Omit<Bot, 'icon'> {
    return { id, name, instructions, agentId, modelId, effortId, permissionMode }
}

/**
 * 给每个 Bot 配上图标。文件里没有的，按先后顺序分一个用得最少的，这样在用完之前不会重复。
 * 只是读出来时这样显示，不写进文件，用户下次编辑保存时才存下来。
 */
function withIcons(stored: StoredBot[]): Bot[] {
    const used = stored.map((bot) => bot.icon).filter(isBotIcon)
    return stored.map((bot) => {
        if (isBotIcon(bot.icon)) return { ...toBot(bot), icon: bot.icon }
        const icon = leastUsed(used)
        used.push(icon)
        return { ...toBot(bot), icon }
    })
}

/** 用得最少的图标，一样多时取排在前面的。界面新建 Bot 时用同样的规则（ui 的 botIcons.tsx） */
function leastUsed(used: BotIcon[]): BotIcon {
    const count = (icon: BotIcon) => used.filter((item) => item === icon).length
    return BOT_ICONS.reduce<BotIcon>((best, icon) => (count(icon) < count(best) ? icon : best), BOT_ICONS[0])
}

/** 文件可能被手动改过，读出来先检查。图标有问题不算坏文件，换一个就行，不能因此让 Bot 消失 */
function isStoredBot(data: unknown): data is StoredBot {
    return hasBotFields(data) && (data.agentId === undefined || isAgentId(data.agentId)) && typeof data.id === 'string' && 'createdAt' in data && typeof data.createdAt === 'string'
}

/** 检查一个值是不是 BotDraft。网页传来的参数类型不可信，主进程也用它检查 */
export function isBotDraft(data: unknown): data is BotDraft {
    return hasBotFields(data) && isAgentId(data.agentId) && 'icon' in data && isBotIcon(data.icon)
}

/** 除了图标和 agent 以外的内容对不对 */
function hasBotFields(data: unknown): data is Omit<BotDraft, 'icon' | 'agentId'> & { agentId?: unknown } {
    if (typeof data !== 'object' || data === null) return false
    const { id, name, instructions, modelId, effortId, permissionMode } = data as Record<string, unknown>
    const optionalText = [id, modelId, effortId].every((value) => value === undefined || typeof value === 'string')
    return optionalText && typeof name === 'string' && typeof instructions === 'string' && isPermissionMode(permissionMode)
}
