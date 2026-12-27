import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentEvent, ToolCallKind } from './event'
import { isInside } from './folders.ts'
import type { ModelChoice, ModelSettings } from './model'
import type { SessionConfigOption, SessionConfigSelect, SessionUpdate, StopReason, ToolCall, ToolCallUpdate } from '@agentclientprotocol/sdk/unstable'

/**
 * 项目用到的、不在它自己文件夹里的文件夹，路径很长，步骤里换成 name，比如 Project docs。
 * folder 要是 agent 报告的那种路径，也就是真实路径
 */
export type NamedFolder = { folder: string; name: string }

/**
 * 把 ACP 的 SessionUpdate 翻译成界面认识的 AgentEvent。
 * 由会话类在收到 session.nextUpdate() 的每条 update 时调用（任务 2），结果非 null 才发给界面。
 *
 * 返回 null 表示"界面不需要，丢掉"：ACP 有十几种 update（plan、usage_update 等），
 * 这里只翻译界面目前用得到的几种，所以不能用 never 做穷尽检查。
 * 以后界面要显示新的内容（比如计划列表），在这里加 case，并在 AgentEvent 里加对应的类型。
 *
 * 注意：返回的对象里，可选字段没给时是"存在但值为 undefined"，不是"没有这个字段"。
 * 界面用展开语法合并时要先去掉 undefined，否则会把旧值覆盖掉。
 *
 * @param folders 会话能用的文件夹，第一个是主文件夹。用来把步骤里的完整路径缩短
 * @param named 项目的文档、选用的 skill 所在的文件夹，同样用来缩短路径
 */
export function toAgentEvent(update: SessionUpdate, folders: string[], named: NamedFolder[] = []): AgentEvent | null {
    switch (update.sessionUpdate) {
        case 'agent_message_chunk':
            /** 只处理文字；图片、音频等内容块目前界面显示不了，直接丢掉 */
            if (update.content.type !== 'text') {
                return null
            }
            return {
                type: 'message_delta',
                messageId: update.messageId ?? undefined,
                text: update.content.text,
            }
        case 'agent_thought_chunk':
            if (update.content.type !== 'text') {
                return null
            }
            return {
                type: 'thought_delta',
                messageId: update.messageId ?? undefined,
                text: update.content.text,
            }
        case 'tool_call':
            return {
                type: 'tool_call',
                ...describeStep(update, update.title, folders, named),
                toolCallId: update.toolCallId,
                /** 新的工具调用没给状态，就是还没开始执行（ACP v2 的文档写明了新调用从 pending 开始） */
                status: update.status ?? 'pending',
            }
        case 'tool_call_update':
            return {
                type: 'tool_call_update',
                toolCallId: update.toolCallId,
                /**
                 * ACP v1 里 null 和不给都当作"没变"。
                 * 注意 ACP v2 规定 status 为 null 表示重置回 pending，升级 v2 时这里要改。
                 */
                ...(update.title ? describeStep(update, update.title, folders, named) : {}),
                status: update.status ?? undefined,
            }
        case 'compaction_update':
            /** agent 把前面的聊天内容压缩成一段总结。没有工具调用，但也要花时间，所以显示成一个步骤 */
            if (update.status === 'in_progress') return { type: 'tool_call', toolCallId: update.compactionId, title: 'Compact conversation', status: 'in_progress' }
            /** 其他两种是 failed 和 cancelled */
            return { type: 'tool_call_update', toolCallId: update.compactionId, status: update.status === 'completed' ? 'completed' : 'failed' }
    }
    return null
}

/**
 * 整理一个步骤的描述。Codex 的标题是一整句话，读文件时带着很长的完整路径（"Read file '/Users/…'"），
 * 改文件时只有 "Editing files"，看不出改了哪个。所以能从 ACP 的标准字段里确定操作对象时，换成"类型 + 对象"；
 * 确定不了就保留原话，不去解析标题里的文字：各家 agent 的说法不同，猜错比啰嗦更糟。
 */
function describeStep(step: ToolCall | ToolCallUpdate, title: string, folders: string[], named: NamedFolder[]): { kind?: ToolCallKind; title: string } {
    // ACP 的 execute 不只是命令：Codex 调用插件（MCP）工具也用它，标题是工具名。真正的命令会附带一个终端，或者在参数里写着命令，靠这个区分
    const command = commandOf(step)
    if (command !== undefined || (step.kind === 'execute' && step.content?.some((item) => item.type === 'terminal'))) return { kind: 'run', title: nameFolders(command ?? title, named) }
    const names = stepFiles(step)
        .map((file) => shortenPath(file, folders, named))
        .join(', ')
    if (names && step.kind === 'read') return { kind: 'read', title: names }
    // 删除（delete）不能算成改文件，会误导用户，保留 agent 的原话
    if (names && step.kind === 'edit') return { kind: 'edit', title: names }
    return { title: nameFolders(title, named) }
}

/**
 * 命令或者 agent 的原话里提到有名字的文件夹时，同样换成名字。Codex 常把读文档和别的命令拼成一条，
 * 那段路径又很长，不换的话看不出读了哪篇。只换显示的文字，执行的还是原来的命令。
 * 后面紧跟着字母、数字或 - 的是名字相近的别的文件夹，不换。
 */
function nameFolders(title: string, named: NamedFolder[]): string {
    return named.reduce((current, { folder, name }) => {
        const [first = '', ...rest] = current.split(folder)
        return rest.reduce((text, part) => `${text}${/^[\w-]/.test(part) ? folder : name}${part}`, first)
    }, title)
}

/** 参数里写着的命令原文，Antigravity 是这样给的。标题可能只是它的一部分，所以有的话以它为准 */
function commandOf({ kind, rawInput }: ToolCall | ToolCallUpdate): string | undefined {
    if (kind !== 'execute' || typeof rawInput !== 'object' || rawInput === null) return undefined
    const { CommandLine: command } = rawInput as Record<string, unknown>
    return typeof command === 'string' ? command : undefined
}

/** 一个步骤涉及的文件，完整路径，去掉重复的 */
export function stepFiles(step: ToolCall | ToolCallUpdate): string[] {
    return [
        ...new Set([
            ...(step.locations ?? []).map((location) => location.path),
            // 改文件时，改了哪些在 diff 里，locations 可能是空的
            ...(step.content ?? []).flatMap((item) => (item.type === 'diff' ? [item.path] : [])),
        ]),
    ]
}

/**
 * 权限请求卡片上写的内容。改文件时 Codex 只说 "Editing files"，用户没法判断该不该同意，所以换成具体的文件；
 * 其他情况用 agent 的原话，运行命令时就是命令本身。
 */
export function toPermissionTitle(step: ToolCallUpdate): string {
    const files = stepFiles(step)
    if (step.kind !== 'edit' || files.length === 0) return commandOf(step) ?? step.title ?? 'The agent wants to perform an action'
    // 写完整路径，只把用户目录缩成 ~。步骤里的短路径可能分不清是哪个文件（两个同名的文件夹），批准之前必须看清楚
    const home = homedir()
    return `Edit ${files.map((file) => (isInside(file, home) ? path.join('~', path.relative(home, file)) : file)).join(', ')}`
}

/**
 * 缩短文件路径。主文件夹里的显示成相对路径（src/app.ts）；其他文件夹里的前面加上文件夹名（shop-api/config.ts），
 * 否则分不清是哪个文件夹的；都不在的保持完整路径，让用户看得出它在项目外面。
 * 有名字的文件夹里的写成 Project docs/Coupon rules.md 这样。
 */
function shortenPath(file: string, folders: string[], named: NamedFolder[]): string {
    const place = named.find((item) => isInside(file, item.folder))
    if (place) return path.join(place.name, path.relative(place.folder, file))
    const folder = folders.find((item) => isInside(file, item))
    if (!folder) return file
    const relative = path.relative(folder, file)
    return folder === folders[0] ? relative : path.join(path.basename(folder), relative)
}

/**
 * 把 ACP 的结束原因翻译成 turn_end 事件。
 * 由会话类在 session.nextUpdate() 返回 kind === 'stop' 时调用（任务 2）。
 *
 * 能直接赋值，是因为 AgentEvent 的 reason 包含了 StopReason 的全部值。
 * ACP 以后新增结束原因时这一行会报类型错误，提醒你在 reason 里补上。
 * 'error' 不从这里产生，由会话类在进程出错时自己发。
 */
export function toTurnEnd(reason: StopReason): AgentEvent {
    return {
        type: 'turn_end',
        reason: reason
    }
}

/**
 * 从 ACP 的会话设置（configOptions）里取出模型和推理强度，翻译成界面用的 ModelSettings。
 * configOptions 里还有权限模式等其他设置，这里不管。没有模型这一项时返回 undefined，界面就不显示模型菜单。
 */
export function toModelSettings(configOptions: SessionConfigOption[], effortsByModel: ReadonlyMap<string, ModelChoice[]>): ModelSettings | undefined {
    const model = findSelect(configOptions, 'model')
    if (!model) return undefined
    const effort = findSelect(configOptions, 'thought_level')
    const efforts = effort ? toChoices(effort) : []
    // 当前模型的以 agent 刚给的为准：启动时可能没查全
    const models = toChoices(model).map((choice) => ({ ...choice, efforts: choice.id === model.currentValue ? efforts : effortsByModel.get(choice.id) }))
    return { models, modelId: model.currentValue, efforts, effortId: effort?.currentValue }
}

/** 按 ACP 规定的分类找一项"单选"设置；设置还有开关（boolean）类型，这里用不到 */
function findSelect(configOptions: SessionConfigOption[], category: string): SessionConfigSelect | undefined {
    return configOptions.find((option) => option.type === 'select' && option.category === category) as SessionConfigSelect | undefined
}

/** ACP 允许把选项分组，界面不分组显示，全部摊平成一个列表 */
function toChoices(select: SessionConfigSelect): ModelChoice[] {
    return select.options
        .flatMap((item) => ('options' in item ? item.options : [item]))
        .map((option) => ({ id: option.value, label: option.name, description: option.description ?? undefined }))
}
