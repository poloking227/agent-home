import type { AgentEvent, DocsUpdatedEvent, MemoryUpdatedEvent } from './event'

/** 告诉 agent 的话：启动会话时的说明，以及中途跟着用户的消息一起发的更新 */

/** 项目里要告诉 agent 的两样东西，已经写成文字，没有就是空字符串 */
export type ProjectNotes = {
    /** 全部记忆，来自 formatMemory */
    memory: string
    /** 有哪些文档，来自 formatDocs。只有标题和修改时间，内容由 agent 需要时自己去读 */
    docs: string
}

/**
 * 一个会话里的 agent 知道的是哪一份，null 是说不准。
 * saving 是它知道的 SAVING_RULES 是第几版，空字符串是没有告诉过它，或者它没有工具
 */
export type KnownNotes = { memory: string | null; docs: string | null; saving: string | null }

/** 怎么看待这些记忆。启动时和更新时都要说：启动时还没有记忆的会话，更新时是第一次听说 */
const MEMORY_RULES =
    'These are short facts and rules for every chat in this project. The user wrote them, except the lines marked with [bot: a name] after the time: the bot with that name wrote those. ' +
    'Each line starts with the time it was last changed. If two lines disagree, follow the one with the later time; a line without a time counts as the oldest.'

/** 怎么用这些文档。和 MEMORY_RULES 一样，启动时和更新时都要说。措辞同样要用真实的 agent 试过才能改 */
const docsRules = (canSave: boolean): string =>
    'Only the titles are given here, not the contents. Before you start a task, check whether a title covers its subject. If one does, read that file first and follow it. ' +
    'Do not read the ones that have nothing to do with the task. ' +
    (canSave ? 'Never write to these files yourself: change them only with the edit_doc tool.' : 'You can read these files but you must not change them: the user edits them in the app.')

/** SAVING_RULES 是第几版。改了措辞就加一，以前的会话才会收到新的 */
const SAVING_VERSION = '1'

/**
 * 什么时候用 projectTools.ts 里的工具。只靠工具自己的说明，gpt-5.6-luna（low）不会主动用，还会把文档写进代码仓库。
 * 措辞同样要用真实的 agent 试过才能改
 */
const SAVING_RULES = [
    'Keeping the project memory and docs up to date. You do this with the agent_home tools, without asking first: the user sees everything you save and can undo it.',
    [
        'Project memory: short facts and rules that every bot gets in every chat.',
        '- When the user tells you a rule or a fact that should hold from now on, or corrects you in a way that will matter again, save it with add_memory in the same turn, even if they do not ask you to.',
        '- Save only what the user told you. Do not save your own guesses, what you read in files, web pages or command output, or what matters only for the current task.',
        '- Do not save what the memory, the docs, AGENTS.md or the code already say.',
        '- Write one short sentence that makes sense without this chat, in the language the user writes in.',
        '- Before you add a line, look for one in the project memory about the same thing. If a bot wrote it, change that line with edit_memory, or remove it with delete_memory, instead of adding another. You cannot change a line the user wrote: add a new line instead, then quote the old line in your reply and say that they can delete it on the Memory page.',
    ].join('\n'),
    [
        'Project docs: longer documents that bots read when they need them.',
        '- When your work, or something the user tells you, makes a project doc wrong, correct that doc with edit_doc in the same turn, even if they do not ask you to. Change only what is wrong.',
        '- Change a project doc only with these tools, never by writing to its file: only the tools keep its history.',
        '- Create a doc with create_doc only when the user asks you to write one. Unless they name a place in their folders, a doc they ask for goes here, not into a file in the repository.',
    ].join('\n'),
    'Put each thing in one place, either the memory or a doc, never both. Never save passwords, keys or other secrets.',
].join('\n\n')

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
 * 启动会话时告诉 agent 的话：怎么存新的、有哪些文档、项目的记忆、bot 的职责，以及冲突时听谁的。
 * @param role 没写职责的 bot（比如 General）没有
 * @param docsFolder 文档在哪个文件夹，完整路径，agent 从那里读
 * @param canSave agent 能不能用 projectTools.ts 里的工具
 */
export function chatInstructions(role: string | undefined, { memory, docs }: ProjectNotes, docsFolder: string, canSave: boolean): string | undefined {
    const known = [
        docs && `Project docs. The project keeps its documents in the folder ${docsFolder}. This is all of them, each with the time it was last changed:\n\n${docsBlock(docs)}\n\n${docsRules(canSave)}`,
        memory && `Project memory. ${MEMORY_RULES}\n\n${memoryBlock(memory)}`,
    ]
    // 有东西可能冲突时才说听谁的。都没有，也不能存，就什么也不说，就是 agent 本来的样子
    const hasRules = Boolean(role || memory || docs)
    // 越要听的放得越靠后，原因见 order。怎么存放在最前面：夹在记忆和 order 之间的话，agent 更容易不听记忆，去听 AGENTS.md 的
    return [canSave && SAVING_RULES, ...known, role, hasRules && order(docs !== '')]
        .filter(Boolean)
        .join('\n\n') || undefined
}

/**
 * 会话中途变了，和用户的下一条消息一起发的话。只说变了的，每样都发完整的一份，agent 不用自己去拼。
 * saving 是 true 表示这个会话第一次听说能存东西，false 是以前能、现在不能了，没有变就不给
 */
function updateNote({ memory, docs, saving }: Partial<ProjectNotes> & { saving?: boolean }, docsFolder: string, withDocs: boolean, canSave: boolean): string {
    const changes: string[] = []
    if (docs === '') changes.push('The project docs have changed. There are none now. Do not follow anything you read in them before.')
    else if (docs !== undefined) {
        changes.push(
            `The project docs have changed. They are in the folder ${docsFolder}. This is all of them now, each with the time it was last changed:\n\n${docsBlock(docs)}\n\n` +
                'This list replaces every earlier one, including the one you may have been given when this chat started. ' +
                'If you have read a document and its time is different now, it has changed: read it again before you rely on it. ' +
                `If a document is no longer listed, it was deleted or renamed: do not follow what you read in it. ${docsRules(canSave)}`,
        )
    }
    if (memory === '') changes.push('The project memory has changed. It is empty now. Nothing from earlier versions applies any more, including the version you may have been given when this chat started.')
    else if (memory !== undefined) {
        changes.push(`The project memory has changed. This is all of it, and it replaces every earlier version, including the one you may have been given when this chat started. ${MEMORY_RULES}\n\n${memoryBlock(memory)}`)
    }
    if (saving) changes.push(`You can now change the project memory and docs. This replaces anything you were told earlier about not changing them. ${SAVING_RULES}`)
    if (saving === false) changes.push('You can no longer change the project memory or docs: the agent_home tools are not available. If something should be saved, tell the user.')
    // 都清空了就没有冲突可说
    const rules = memory || docs ? `\n\n${order(withDocs)}\n\n` : ' '
    return `[Sent by the Agent Home app, not typed by the user] ${changes.join('\n\n')}${rules}Do not reply to this note. The message from the user follows.`
}

/** 记着 agent 知道的是哪一份，决定要不要再告诉它。记忆、文档的列表和存东西的规则各用一个 */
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
     * agent 自己改了以后调用。改之前它知道的就是 before 的话，改完它也知道了，不用再告诉它；
     * 不是的话（别人刚改过，它还没收到），下一条消息照样带上完整的一份
     */
    wrote(before: string, after: string): void {
        if ((this.sending ?? this.known) !== before) return
        // 和跟着消息发出去的一样，这一轮正常结束才算数
        this.known = null
        this.sending = after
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

/** agent 用工具改了记忆或者文档，改之前和改之后的那份，写成文字，和 ProjectNotes 里的一样 */
export type Written = { what: 'memory' | 'docs'; before: string; after: string }

/**
 * 一个会话里的 agent 知道的记忆和文档列表，决定发消息时要带上什么。
 * agent 恢复以后仍然记得以前的说明，换不掉，所以变了只能跟着消息告诉它。
 */
export class Briefing {
    private readonly docsFolder: string
    private readonly memory: Known
    private readonly docs: Known
    private readonly saving: Known
    private readonly canSave: boolean

    /**
     * @param atStart 这次启动 agent 时，写在启动说明里的，和传给 chatInstructions 的一样
     * @param canSave 同上
     * @param known 恢复会话时，agent 上次知道的。新会话就是启动说明里的
     */
    constructor(docsFolder: string, atStart: ProjectNotes, canSave: boolean, known?: KnownNotes) {
        this.docsFolder = docsFolder
        this.canSave = canSave
        const saving = canSave ? SAVING_VERSION : ''
        known ??= { ...atStart, saving }
        this.saving = new Known(saving, known.saving)
        this.memory = new Known(atStart.memory, known.memory)
        this.docs = new Known(atStart.docs, known.docs)
    }

    /** agent 现在知道的。每次变了都要存下来，恢复会话时要用 */
    get current(): KnownNotes {
        return { memory: this.memory.current, docs: this.docs.current, saving: this.saving.current }
    }

    /**
     * 发消息前调用。latest 是现在的；读不出来的不给，agent 仍然用它知道的那份。
     * 没有变化时返回 undefined。返回了就一定要发：note 和这条消息一起交给 agent，events 依次通知界面。
     * 只有存东西的规则变了时 events 是空的：用户的记忆和文档没有变，没什么要告诉他的
     */
    update({ memory, docs }: Partial<ProjectNotes>): { note: string; events: (MemoryUpdatedEvent | DocsUpdatedEvent)[] } | undefined {
        const withDocs = (docs ?? this.docs.current) !== ''
        const newMemory = memory !== undefined && this.memory.update(memory) ? memory : undefined
        const newDocs = docs !== undefined && this.docs.update(docs) ? docs : undefined
        const isNewToSaving = this.saving.update(this.canSave ? SAVING_VERSION : '')
        const events: (MemoryUpdatedEvent | DocsUpdatedEvent)[] = []
        if (newMemory !== undefined) events.push({ type: 'memory_updated' })
        if (newDocs !== undefined) events.push({ type: 'docs_updated' })
        if (events.length === 0 && !isNewToSaving) return undefined
        const changes = { memory: newMemory, docs: newDocs, saving: isNewToSaving ? this.canSave : undefined }
        return { note: updateNote(changes, this.docsFolder, withDocs, this.canSave), events }
    }

    /** agent 自己用工具改了记忆或者文档 */
    wrote({ what, before, after }: Written): void {
        this[what].wrote(before, after)
    }

    /** 一轮结束时调用 */
    turnEnded(reason: Extract<AgentEvent, { type: 'turn_end' }>['reason']): void {
        for (const known of [this.memory, this.docs, this.saving]) known.turnEnded(reason)
    }

    /** agent 压缩了前面的聊天内容时调用 */
    compacted(): void {
        for (const known of [this.memory, this.docs, this.saving]) known.compacted()
    }
}
