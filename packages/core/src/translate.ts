import type { AgentEvent } from './event'
import type { ModelChoice, ModelSettings } from './model'
import type { SessionConfigOption, SessionConfigSelect, SessionUpdate, StopReason } from '@agentclientprotocol/sdk'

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
 */
export function toAgentEvent(update: SessionUpdate): AgentEvent | null {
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
                title: update.title,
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
                title: update.title ?? undefined,
                status: update.status ?? undefined,
            }
    }
    return null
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
export function toModelSettings(configOptions: SessionConfigOption[]): ModelSettings | undefined {
    const model = findSelect(configOptions, 'model')
    if (!model) return undefined
    const effort = findSelect(configOptions, 'thought_level')
    return { models: toChoices(model), modelId: model.currentValue, efforts: effort ? toChoices(effort) : [], effortId: effort?.currentValue }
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
