import type { PermissionMode } from './permission'

/** 一个 Bot：用户在项目里定义的 AI 角色。概念和规则见 docs/PRODUCT.md */
export type Bot = {
    /** 由主进程生成。自带的 General 固定是 'general' */
    id: string
    name: string
    /** 它做什么，用户自己写的，每次新会话都会告诉 agent。可以是空的 */
    instructions: string
    /** 新会话用的模型，来自 ModelSettings.models。没有就用 agent 自己的默认模型 */
    modelId?: string
    /** 新会话用的推理强度，只和 modelId 一起出现：不同模型支持的强度不一样，单独存没有意义 */
    effortId?: string
    /** 新会话的权限模式。会话里临时切换不会改这里 */
    permissionMode: PermissionMode
    /** 每个项目自带的，不能修改和删除 */
    builtIn?: true
}

/** 用户在新建或编辑窗口里填的内容。没有 id 是新建，有 id 是修改 */
export type BotDraft = Omit<Bot, 'id' | 'builtIn'> & { id?: string }

/** 保存的结果，error 可以直接显示给用户 */
export type SaveBotResult = { ok: true; bot: Bot } | { ok: false; error: string }
