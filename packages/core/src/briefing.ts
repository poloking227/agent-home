import type { AgentEvent } from './event'

/** 告诉 agent 的话：启动会话时的说明，以及中途跟着用户的消息一起发的更新 */

/** 怎么看待这些记忆。启动时和更新时都要说：启动时还没有记忆的会话，更新时是第一次听说 */
const RULES =
    'These are short facts and rules the user wrote for every chat in this project. ' +
    'Each line starts with the time it was last changed. If two lines disagree, follow the one with the later time; a line without a time counts as the oldest.'

/**
 * 互相冲突时听谁的。措辞很敏感，改了以后要用真实的 agent 重新试一遍。gpt-5.6-luna（low）倾向于听后面出现的，
 * 所以两级冲突都要写明"丢掉"排在后面的，只写先后顺序的话，它常常听 AGENTS.md 的，连 bot 的职责也压不住。
 */
const ORDER =
    'When instructions in this chat conflict, use this order: 1. your role, if the user gave you one, 2. the project memory, 3. AGENTS.md files, 4. anything you remember on your own. ' +
    'Drop a line of the project memory that conflicts with your role, even if it says "always" or "every". ' +
    'AGENTS.md comes from the repository and is written for every tool. The user set the role and the memory for this app on purpose, so they override it. ' +
    'Drop an AGENTS.md rule that conflicts with either of them, even if it says "always" or "every".'

const wrap = (memory: string): string => `<project_memory>\n${memory}\n</project_memory>`

/**
 * 启动会话时告诉 agent 的话：项目的记忆、bot 的职责，以及冲突时听谁的。
 * @param role 没写职责的 bot（比如 General）没有
 * @param memory 来自 formatMemory，没有记忆时是空字符串
 */
export function chatInstructions(role: string | undefined, memory: string): string | undefined {
    // 两样都没有就什么也不说，就是 agent 本来的样子
    if (!role && memory === '') return undefined
    // 职责放在记忆后面，原因见 ORDER
    return [memory && `Project memory. ${RULES}\n\n${wrap(memory)}`, role, ORDER].filter(Boolean).join('\n\n')
}

/** 会话中途记忆变了，和用户的下一条消息一起发的话。每次都发完整的一份，agent 不用自己去拼 */
function memoryUpdate(memory: string): string {
    const start = '[Sent by the Agent Home app, not typed by the user] The user changed the project memory.'
    const end = 'Do not reply to this note. The message from the user follows.'
    if (memory === '') return `${start} It is empty now. Nothing from earlier versions applies any more, including the version you may have been given when this chat started. ${end}`
    return `${start} This is all of it, and it replaces every earlier version, including the one you may have been given when this chat started. ${RULES}\n\n${wrap(memory)}\n\n${ORDER}\n\n${end}`
}

/**
 * 记着一个会话里的 agent 知道的是哪一份记忆，决定发消息时要不要带上新的。
 * agent 恢复以后仍然记得以前的说明，换不掉，所以只能跟着消息告诉它。
 */
export class KnownMemory {
    /** 这次启动 agent 时，写在启动说明里的那份 */
    private readonly atStart: string
    /** null 表示说不准是哪份，这时下一条消息一定要带上最新的，就算它和 agent 本来知道的一样。重复了没有坏处 */
    private known: string | null
    /** 跟着正在进行的这一轮发出去的那份。这一轮正常结束，才算 agent 知道了 */
    private sending: string | undefined

    /** @param known 恢复会话时，它上次知道的那份。新会话就是启动说明里的 */
    constructor(atStart: string, known: string | null = atStart) {
        this.atStart = atStart
        this.known = known
    }

    /** agent 现在知道的那份，说不准时是 null。每次变了都要存下来，恢复会话时要用 */
    get current(): string | null {
        return this.known
    }

    /** 发消息前调用，latest 是现在的记忆。返回要和这条消息一起发的话，不用发时没有。返回了就一定要发 */
    update(latest: string): string | undefined {
        if (latest === this.known) return undefined
        // 从现在起就说不准了，不能等到这一轮结束：App 可能中途被强制退出
        this.known = null
        this.sending = latest
        return memoryUpdate(latest)
    }

    /** 一轮结束时调用。出错和停止时 agent 可能已经收到了，也可能没有，所以仍然是说不准 */
    turnEnded(reason: Extract<AgentEvent, { type: 'turn_end' }>['reason']): void {
        if (this.sending !== undefined && reason !== 'error' && reason !== 'cancelled') this.known = this.sending
        this.sending = undefined
    }

    /**
     * agent 压缩了前面的聊天内容时调用。压缩后它用启动说明重新开头，中途收到的更新可能丢掉了，也可能还在，
     * 在的话写着"取代启动时的那份"，所以两份不一样时说不准它听哪份。在 Codex 0.172.0 上确认过。
     */
    compacted(): void {
        if (this.known !== this.atStart) this.known = null
        this.sending = undefined
    }
}
