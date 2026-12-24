import type { AgentEvent, DocsUpdatedEvent, MemoryUpdatedEvent } from './event'

/** 告诉 agent 的话：启动会话时的说明，以及中途跟着用户的消息一起发的更新 */

/** 项目里要告诉 agent 的两样东西，已经写成文字，没有就是空字符串 */
export type ProjectNotes = {
    /** 全部记忆，来自 formatMemory */
    memory: string
    /** 有哪些文档，来自 formatDocs。只有标题和修改时间，内容由 agent 需要时自己去读 */
    docs: string
}

/** 一个会话里的 agent 知道的是哪一份，null 是说不准 */
export type KnownNotes = { memory: string | null; docs: string | null }

/** 怎么看待这些记忆。启动时和更新时都要说：启动时还没有记忆的会话，更新时是第一次听说 */
const MEMORY_RULES =
    'These are short facts and rules the user wrote for every chat in this project. ' +
    'Each line starts with the time it was last changed. If two lines disagree, follow the one with the later time; a line without a time counts as the oldest.'

/** 怎么用这些文档。和 MEMORY_RULES 一样，启动时和更新时都要说。措辞同样要用真实的 agent 试过才能改 */
const DOCS_RULES =
    'Only the titles are given here, not the contents. Before you start a task, check whether a title covers its subject. If one does, read that file first and follow it. ' +
    'Do not read the ones that have nothing to do with the task. You can read these files but you must not change them: the user edits them in the app.'

/**
 * 互相冲突时听谁的。措辞很敏感，改了以后要用真实的 agent 重新试一遍。gpt-5.6-luna（low）倾向于听后面出现的，
 * 所以两级冲突都要写明"丢掉"排在后面的，只写先后顺序的话，它常常听 AGENTS.md 的，连 bot 的职责也压不住。
 *
 * @param withDocs 项目有没有文档。没有就不提，免得 agent 去找
 */
function order(withDocs: boolean): string {
    const levels = ['your role, if the user gave you one', 'the project memory', withDocs && 'the project docs', 'AGENTS.md files', 'anything you remember on your own']
    return [
        `When instructions in this chat conflict, use this order: ${levels.filter(Boolean).map((level, index) => `${index + 1}. ${level}`).join(', ')}.`,
        'Drop a line of the project memory that conflicts with your role, even if it says "always" or "every".',
        withDocs && 'Drop a rule in the project docs that conflicts with your role or the project memory, even if you read it later.',
        `AGENTS.md comes from the repository and is written for every tool. The user set the role${withDocs ? ', the memory and the docs' : ' and the memory'} for this app on purpose, so they override it.`,
        `Drop an AGENTS.md rule that conflicts with ${withDocs ? 'any' : 'either'} of them, even if it says "always" or "every".`,
    ]
        .filter(Boolean)
        .join(' ')
}

const memoryBlock = (memory: string): string => `<project_memory>\n${memory}\n</project_memory>`
const docsBlock = (docs: string): string => `<project_docs>\n${docs}\n</project_docs>`

/**
 * 启动会话时告诉 agent 的话：有哪些文档、项目的记忆、bot 的职责，以及冲突时听谁的。
 * @param role 没写职责的 bot（比如 General）没有
 * @param docsFolder 文档在哪个文件夹，完整路径，agent 从那里读
 */
export function chatInstructions(role: string | undefined, { memory, docs }: ProjectNotes, docsFolder: string): string | undefined {
    // 都没有就什么也不说，就是 agent 本来的样子
    if (!role && memory === '' && docs === '') return undefined
    // 越要听的放得越靠后，原因见 order
    return [
        docs && `Project docs. The user keeps documents about this project in the folder ${docsFolder}. This is all of them, each with the time it was last changed:\n\n${docsBlock(docs)}\n\n${DOCS_RULES}`,
        memory && `Project memory. ${MEMORY_RULES}\n\n${memoryBlock(memory)}`,
        role,
        order(docs !== ''),
    ]
        .filter(Boolean)
        .join('\n\n')
}

/** 会话中途变了，和用户的下一条消息一起发的话。只说变了的，每样都发完整的一份，agent 不用自己去拼 */
function updateNote({ memory, docs }: Partial<ProjectNotes>, docsFolder: string, withDocs: boolean): string {
    const changes: string[] = []
    if (docs === '') changes.push('The user changed the project docs. There are none now. Do not follow anything you read in them before.')
    else if (docs !== undefined) {
        changes.push(
            `The user changed the project docs. They are in the folder ${docsFolder}. This is all of them now, each with the time it was last changed:\n\n${docsBlock(docs)}\n\n` +
                'This list replaces every earlier one, including the one you may have been given when this chat started. ' +
                'If you have read a document and its time is different now, it has changed: read it again before you rely on it. ' +
                `If a document is no longer listed, it was deleted or renamed: do not follow what you read in it. ${DOCS_RULES}`,
        )
    }
    if (memory === '') changes.push('The user changed the project memory. It is empty now. Nothing from earlier versions applies any more, including the version you may have been given when this chat started.')
    else if (memory !== undefined) {
        changes.push(`The user changed the project memory. This is all of it, and it replaces every earlier version, including the one you may have been given when this chat started. ${MEMORY_RULES}\n\n${memoryBlock(memory)}`)
    }
    // 都清空了就没有冲突可说
    const rules = memory || docs ? `\n\n${order(withDocs)}\n\n` : ' '
    return `[Sent by the Agent Home app, not typed by the user] ${changes.join('\n\n')}${rules}Do not reply to this note. The message from the user follows.`
}

/** 记着 agent 知道的是哪一份，决定要不要再告诉它。记忆和文档的列表各用一个 */
class Known {
    /** 这次启动 agent 时，写在启动说明里的那份 */
    private readonly atStart: string
    /** null 表示说不准是哪份，这时下一条消息一定要带上最新的，就算它和 agent 本来知道的一样。重复了没有坏处 */
    private known: string | null
    /** 跟着正在进行的这一轮发出去的那份。这一轮正常结束，才算 agent 知道了 */
    private sending: string | undefined

    constructor(atStart: string, known: string | null) {
        this.atStart = atStart
        this.known = known
    }

    get current(): string | null {
        return this.known
    }

    /** latest 是现在的那份，返回要不要和下一条消息一起发。返回 true 就一定要发 */
    update(latest: string): boolean {
        if (latest === this.known) return false
        // 从现在起就说不准了，不能等到这一轮结束：App 可能中途被强制退出
        this.known = null
        this.sending = latest
        return true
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

/**
 * 一个会话里的 agent 知道的记忆和文档列表，决定发消息时要带上什么。
 * agent 恢复以后仍然记得以前的说明，换不掉，所以变了只能跟着消息告诉它。
 */
export class Briefing {
    private readonly docsFolder: string
    private readonly memory: Known
    private readonly docs: Known

    /**
     * @param atStart 这次启动 agent 时，写在启动说明里的，和传给 chatInstructions 的一样
     * @param known 恢复会话时，agent 上次知道的。新会话就是启动说明里的
     */
    constructor(docsFolder: string, atStart: ProjectNotes, known: KnownNotes = atStart) {
        this.docsFolder = docsFolder
        this.memory = new Known(atStart.memory, known.memory)
        this.docs = new Known(atStart.docs, known.docs)
    }

    /** agent 现在知道的。每次变了都要存下来，恢复会话时要用 */
    get current(): KnownNotes {
        return { memory: this.memory.current, docs: this.docs.current }
    }

    /**
     * 发消息前调用。latest 是现在的；读不出来的不给，agent 仍然用它知道的那份。
     * 没有变化时返回 undefined。返回了就一定要发：note 和这条消息一起交给 agent，events 依次通知界面
     */
    update({ memory, docs }: Partial<ProjectNotes>): { note: string; events: (MemoryUpdatedEvent | DocsUpdatedEvent)[] } | undefined {
        const withDocs = (docs ?? this.docs.current) !== ''
        const newMemory = memory !== undefined && this.memory.update(memory) ? memory : undefined
        const newDocs = docs !== undefined && this.docs.update(docs) ? docs : undefined
        const events: (MemoryUpdatedEvent | DocsUpdatedEvent)[] = []
        if (newMemory !== undefined) events.push({ type: 'memory_updated' })
        if (newDocs !== undefined) events.push({ type: 'docs_updated' })
        return events.length === 0 ? undefined : { note: updateNote({ memory: newMemory, docs: newDocs }, this.docsFolder, withDocs), events }
    }

    /** 一轮结束时调用 */
    turnEnded(reason: Extract<AgentEvent, { type: 'turn_end' }>['reason']): void {
        this.memory.turnEnded(reason)
        this.docs.turnEnded(reason)
    }

    /** agent 压缩了前面的聊天内容时调用 */
    compacted(): void {
        this.memory.compacted()
        this.docs.compacted()
    }
}
