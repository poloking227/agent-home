import type { AgentId } from './agent'
import type { PermissionMode } from './permission'

/**
 * 用户可以给 Bot 选的图标，每个是一个小机器人，名字说的是它头的形状。画法在 ui 的 botIcons.tsx。
 * 顺序就是自动分配的顺序。名字会存进 Bot 的文件，只能增加，改名或删掉的话，用着它的 Bot 会换成别的图标。
 */
export const BOT_ICONS = ['browser', 'server', 'glasses', 'lens', 'rocket', 'page', 'chart', 'drop', 'shield', 'antenna', 'fox', 'bubble'] as const
export type BotIcon = (typeof BOT_ICONS)[number]

/** 检查一个值是不是可以选的图标。网页传来的参数和文件里的内容都不可信 */
export function isBotIcon(value: unknown): value is BotIcon {
    return BOT_ICONS.some((icon) => icon === value)
}

/** 一个 Bot：用户在项目里定义的 AI 角色。概念和规则见 docs/PRODUCT.md */
export type Bot = {
    /** 由主进程生成。自带的 General 固定是 'general' */
    id: string
    name: string
    /** 'classic' 只给 General 用，不能选，免得认错 */
    icon: BotIcon | 'classic'
    /** 它做什么，用户自己写的，每次新会话都会告诉 agent。可以是空的 */
    instructions: string
    /** 新会话用哪个 agent。改了以后，以前的会话仍然用原来的 */
    agentId: AgentId
    /** 新会话用的模型，来自 ModelSettings.models。各家的不一样，换 agent 时要去掉。没有就用 agent 自己的默认模型 */
    modelId?: string
    /** 新会话用的推理强度，只和 modelId 一起出现：不同模型支持的强度不一样，单独存没有意义 */
    effortId?: string
    /** 新会话的权限模式。会话里临时切换不会改这里 */
    permissionMode: PermissionMode
    /** 每个项目自带的，不能修改和删除 */
    builtIn?: true
}

/** 用户在新建或编辑窗口里填的内容。没有 id 是新建，有 id 是修改 */
export type BotDraft = Omit<Bot, 'id' | 'icon' | 'builtIn'> & { id?: string; icon: BotIcon }

/** 保存的结果，error 可以直接显示给用户 */
export type SaveBotResult = { ok: true; bot: Bot } | { ok: false; error: string }
