import type { AgentEvent, DocsUpdatedEvent, MemoryUpdatedEvent, SkillsUpdatedEvent } from './event'
import { CONTROL_CHARACTERS } from './docFile.ts'
import { namesFolders } from './teamDocs.ts'

/** 告诉 agent 的话：启动会话时的说明，以及中途跟着用户的消息一起发的更新 */

/** 项目里要告诉 agent 的几样东西，已经写成文字，没有就是空字符串 */
export type ProjectNotes = {
    /** 全部记忆，来自 formatMemory */
    memory: string
    /** 有哪些文档，来自 formatDocsForAgent。只有标题和修改时间，内容由 agent 需要时自己去读 */
    docs: string
    /** 能用哪些 skill，来自 formatSkills。只有名字、说明和位置，内容同样由 agent 需要时自己去读 */
    skills: string
}

/**
 * 一个会话里的 agent 知道的是哪一份，null 是说不准。
 * saving 是它知道的 savingRules 是第几版，见 savingVersion 和 MAYBE_SHARED，空字符串是没有告诉过它，或者它没有工具。
 * docsFolder 是告诉它 docs 时，那些文档在哪个文件夹；记下这一项之前的会话没有
 */
export type KnownNotes = { memory: string | null; docs: string | null; skills: string | null; saving: string | null; docsFolder?: string }

/**
 * 怎么看待这些记忆。启动时和更新时都要说：启动时还没有记忆的会话，更新时是第一次听说。
 * @param sharing 项目有没有和团队共享，下面几个也一样
 */
const memoryRules = (sharing: boolean): string =>
    `These are short facts and rules for every chat in this project. ${sharing ? 'The user or their teammates' : 'The user'} wrote them, except the lines marked with [bot: a name] after the time: the bot with that name wrote those. ` +
    'Each line starts with the time it was last changed. If two lines disagree, follow the one with the later time; a line without a time counts as the oldest.'

/** 怎么用这些文档。和 memoryRules 一样，启动时和更新时都要说。措辞同样要用真实的 agent 试过才能改 */
const docsRules = (canSave: boolean): string =>
    'Only the titles are given here, not the contents. Before you start a task, check whether a title covers its subject. If one does, read that file first and follow it. ' +
    'Do not read the ones that have nothing to do with the task. ' +
    (canSave ? 'Never write to these files yourself: change them only with the edit_doc tool.' : 'You can read these files but you must not change them: the user edits them in the app.')

/** 文档在哪个文件夹。要看列表是哪一种，不看会话启动时有没有共享：启动以后项目才共享的，收到的也是分两段、自己写明了文件夹的列表 */
const docsPlace = (docs: string, docsFolder: string): string => (namesFolders(docs) ? 'in the folders named below' : `in the folder ${docsFolder}`)

/** 怎么用这些 skill，同样在启动时和更新时都要说。措辞要用真实的 agent 试过才能改 */
const SKILL_RULES =
    'Before you start a task, check whether one of these skills covers it, or whether the user names one, also as $name. If so, read all of its SKILL.md first and follow it. ' +
    'The files and scripts it mentions are in its own folder, not in the folder you work in: scripts/run.sh in /a/b/SKILL.md means /a/b/scripts/run.sh. Always write the full path when you open or run them. ' +
    'Do not read the ones that have nothing to do with the task, and never change these files.'

/**
 * 放在全部说明的最后，再说一遍 skill 的脚本在哪。gpt-5.6-luna（low）容易照着 SKILL.md 里写的 sh scripts/run.sh，
 * 去项目的文件夹里找。只在 SKILL_RULES 里说的话，后面还有记忆和职责时 8 次里错 3 次，最后再说一遍就都对；
 * 项目里有 AGENTS.md 时仍然会错一半左右，换过两种说法也没有更好，所以列表里还直接写出脚本的文件夹，见 formatSkills
 */
const SKILL_REMINDER =
    'The files and scripts of a skill are in the folder of its SKILL.md, not in the folder you work in. Run them by their full path, like sh /a/b/scripts/run.sh, even where a skill writes sh scripts/run.sh.'

/** savingRules 是第几版。改了措辞就加一，以前的会话才会收到新的。共享的是另一套，要分得清：打开或者关掉共享以后，恢复的会话也要收到 */
const savingVersion = (sharing: boolean): string => (sharing ? `2${SHARED}` : '1')
const SHARED = ', shared'
/** 说不准它知道哪一版，但是可能听过共享的那套。和 null 要分开：以后关掉了共享，要告诉它那些不算数了 */
const MAYBE_SHARED = `unsure${SHARED}`

/** 共享的项目里，新加的一条放在哪一边。说不准的放自己的：放错了只是队友看不到，用户能挪过去；反过来就进了代码仓库 */
const PLACE_RULES = [
    '- The project memory has two places, and add_memory asks you for the place of each new line. Use "team" for rules and facts about the project itself: its code, conventions and workflow. ' +
        'Use "me" for what is only about this user, such as the language to reply in or how to talk to them, and for what is only true on this computer. If you are not sure, use "me".',
    '- A line about the project may be one that the whole team goes by. When the user tells you something that is only about them or this computer, never change or delete such a line because of it, not even if it is about the same thing: add a new line with the place "me" instead.',
    '- A line or a doc with the place "team" goes into the code repository, and the bots of every teammate get it. Never put passwords, keys or personal information there.',
]

/** 共享的项目里，文档放在哪一边。和记忆相反，新写的一般是给项目的，用户要求了才会写，所以默认放团队的 */
const DOC_PLACE_RULES = [
    '- The project docs have the same two places. A new doc gets the place "team", unless the user says it is for themselves, or it is only about them or this computer: then use "me".',
    '- When what the user tells you is only about them or this computer, never put it into a doc of the team, not even if that doc covers the same thing: save it as a line of the project memory with the place "me" instead.',
]

/**
 * 什么时候用 projectTools.ts 里的工具。只靠工具自己的说明，gpt-5.6-luna（low）不会主动用，还会把文档写进代码仓库。
 * 措辞同样要用真实的 agent 试过才能改
 */
const savingRules = (sharing: boolean): string => [
    'Keeping the project memory and docs up to date. You do this with the agent_home tools, without asking first: the user sees everything you save and can undo it.',
    [
        'Project memory: short facts and rules that every bot gets in every chat.',
        '- When the user tells you a rule or a fact that should hold from now on, or corrects you in a way that will matter again, save it with add_memory in the same turn, even if they do not ask you to.',
        '- Save only what the user told you. Do not save your own guesses, what you read in files, web pages or command output, or what matters only for the current task.',
        '- Do not save what the memory, the docs, AGENTS.md or the code already say.',
        '- Write one short sentence that makes sense without this chat, in the language the user writes in.',
        `- Before you add a line, look for one in the project memory about the same thing. If a bot wrote it, change that line with edit_memory, or remove it with delete_memory, instead of adding another. You cannot change a line ${sharing ? 'the user or a teammate' : 'the user'} wrote: add a new line instead, then quote the old line in your reply and say that they can delete it on the Memory page.`,
        ...(sharing ? PLACE_RULES : []),
    ].join('\n'),
    [
        'Project docs: longer documents that bots read when they need them.',
        '- When your work, or something the user tells you, makes a project doc wrong, correct that doc with edit_doc in the same turn, even if they do not ask you to. Change only what is wrong.',
        '- Change a project doc only with these tools, never by writing to its file: only the tools keep its history.',
        `- Create a doc with create_doc only when the user asks you to write one. Unless they name a place in their folders, a doc they ask for goes here, not into ${sharing ? 'another' : 'a'} file in the repository.`,
        ...(sharing ? DOC_PLACE_RULES : []),
    ].join('\n'),
    'Put each thing in one place, either the memory or a doc, never both. Never save passwords, keys or other secrets.',
].join('\n\n')

/**
 * 互相冲突时听谁的。措辞很敏感，改了以后要用真实的 agent 重新试一遍。gpt-5.6-luna（low）倾向于听后面出现的，
 * 所以两级冲突都要写明"丢掉"排在后面的，只写先后顺序的话，它常常听 AGENTS.md 的，连 bot 的职责也压不住。
 *
 * @param withDocs 项目有没有文档。没有就不提，免得 agent 去找
 * @param withSkills 项目有没有 skill，同上。skill 排在 AGENTS.md 后面：它是写给所有项目的，仓库自己的规矩更具体
 */
function order(withDocs: boolean, withSkills: boolean): string {
    const levels = ['your role, if the user gave you one', 'the project memory', withDocs && 'the project docs', 'AGENTS.md files', withSkills && 'the project skills', 'anything you remember on your own']
    return [
        `When instructions in this chat conflict, use this order: ${levels.filter(Boolean).map((level, index) => `${index + 1}. ${level}`).join(', ')}.`,
        'Drop a line of the project memory that conflicts with your role, even if it says "always" or "every".',
        withDocs && 'Drop a rule in the project docs that conflicts with your role or the project memory, even if you read it later.',
        `AGENTS.md comes from the repository and is written for every tool. The user set the role${withDocs ? ', the memory and the docs' : ' and the memory'} for this app on purpose, so they override it.`,
        `Drop an AGENTS.md rule that conflicts with ${withDocs ? 'any' : 'either'} of them, even if it says "always" or "every".`,
        withSkills && `A skill is written for every project. Drop a step in a skill that conflicts with your role, the project memory${withDocs ? ', the project docs' : ''} or an AGENTS.md file, even if you read it later.`,
    ]
        .filter(Boolean)
        .join(' ')
}

const memoryBlock = (memory: string): string => `<project_memory>\n${memory}\n</project_memory>`
const docsBlock = (docs: string): string => `<project_docs>\n${docs}\n</project_docs>`
const skillsBlock = (skills: string): string => `<project_skills>\n${skills}\n</project_skills>`

/**
 * 启动会话时告诉 agent 的话：怎么存新的、有哪些 skill 和文档、项目的记忆、bot 的职责，以及冲突时听谁的。
 * @param role 没写职责的 bot（比如 General）没有
 * @param docsFolder 自己的文档在哪个文件夹，完整路径，agent 从那里读。共享的项目不用它，列表里写明了，见 formatDocsForAgent
 * @param canSave agent 能不能用 projectTools.ts 里的工具
 * @param sharing 启动会话时，项目有没有和团队共享
 */
export function chatInstructions(role: string | undefined, { memory, docs, skills }: ProjectNotes, docsFolder: string, canSave: boolean, sharing = false): string | undefined {
    const known = [
        skills &&
            `Project skills. A skill is a set of steps for one kind of task, kept in a SKILL.md file. These are the skills of this project. This is all of them, each with when to use it and where its file is:\n\n${skillsBlock(skills)}\n\n${SKILL_RULES}`,
        docs && `Project docs. The project keeps its documents ${docsPlace(docs, docsFolder)}. This is all of them, each with the time it was last changed:\n\n${docsBlock(docs)}\n\n${docsRules(canSave)}`,
        memory && `Project memory. ${memoryRules(sharing)}\n\n${memoryBlock(memory)}`,
    ]
    // 有东西可能冲突时才说听谁的。都没有，也不能存，就什么也不说，就是 agent 本来的样子
    const hasRules = Boolean(role || memory || docs || skills)
    // 越要听的放得越靠后，原因见 order。怎么存放在最前面：夹在记忆和 order 之间的话，agent 更容易不听记忆，去听 AGENTS.md 的
    return [canSave && savingRules(sharing), ...known, role, hasRules && order(docs !== '', skills !== ''), skills && SKILL_REMINDER]
        .filter(Boolean)
        .join('\n\n') || undefined
}

/**
 * 新会话没能带上什么，可以直接显示给用户。都读出来了就没有说明。
 * @param read 每一样读出来了没有，键就是显示的名字，会照这个顺序写。没读出来的是 undefined 或者 false
 */
export function describeMissing(read: Record<'memory' | 'shared memory' | 'docs' | 'shared docs' | 'skills', unknown>): string | undefined {
    const names = Object.entries(read).flatMap(([name, value]) => (value === undefined || value === false ? [name] : []))
    if (names.length === 0) return undefined
    const text = names.length === 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
    return `${text.charAt(0).toUpperCase()}${text.slice(1)} could not be loaded, so this chat started without ${/^(shared )?memory$/.test(text) ? 'it' : 'them'}.`
}

/**
 * 会话中途变了，和用户的下一条消息一起发的话。只说变了的，每样都发完整的一份，agent 不用自己去拼。
 * saving 是存东西的规则怎么变了：new 是第一次听说能存，shared、unshared 是项目开始、不再和团队共享，none 是以前能存、现在不能了，没有变就不给
 */
function updateNote(
    { memory, docs, skills, saving }: Partial<ProjectNotes> & { saving?: 'new' | 'shared' | 'unshared' | 'none' },
    docsFolder: string,
    conflictOrder: string,
    canSave: boolean,
    sharing: boolean,
): string {
    const changes: string[] = []
    if (skills === '') changes.push('The project skills have changed. There are none now. Do not use the ones you were told about before, unless the user names one.')
    else if (skills !== undefined) {
        changes.push(
            `The project skills have changed. A skill is a set of steps for one kind of task, kept in a SKILL.md file. This is all of them now, each with when to use it and where its file is:\n\n${skillsBlock(skills)}\n\n` +
                'This list replaces every earlier list of skills, including the ones you may have been given when this chat started. ' +
                `If a skill is not listed any more, do not use it, unless the user names it. ${SKILL_RULES}`,
        )
    }
    if (docs === '') changes.push('The project docs have changed. There are none now. Do not follow anything you read in them before.')
    else if (docs !== undefined) {
        changes.push(
            `The project docs have changed. They are ${docsPlace(docs, docsFolder)}. This is all of them now, each with the time it was last changed:\n\n${docsBlock(docs)}\n\n` +
                'This list replaces every earlier one, including the one you may have been given when this chat started. ' +
                'If you have read a document and its time is different now, it has changed: read it again before you rely on it. ' +
                `If a document is no longer listed, it was deleted or renamed: do not follow what you read in it. ${docsRules(canSave)}`,
        )
    }
    if (memory === '') changes.push('The project memory has changed. It is empty now. Nothing from earlier versions applies any more, including the version you may have been given when this chat started.')
    else if (memory !== undefined) {
        changes.push(`The project memory has changed. This is all of it, and it replaces every earlier version, including the one you may have been given when this chat started. ${memoryRules(sharing)}\n\n${memoryBlock(memory)}`)
    }
    if (saving === 'new') changes.push(`You can now change the project memory and docs. This replaces anything you were told earlier about not changing them. ${savingRules(sharing)}`)
    if (saving === 'shared') changes.push(`The project memory and docs are now shared with the team of the user. This replaces what you were told earlier about changing the project memory and docs. ${savingRules(sharing)}`)
    if (saving === 'unshared') changes.push(`The project memory and docs are no longer shared with the team of the user. This replaces what you were told earlier about changing the project memory and docs. ${savingRules(sharing)}`)
    if (saving === 'none') changes.push('You can no longer change the project memory or docs: the agent_home tools are not available. If something should be saved, tell the user.')
    // 都清空了就没有冲突可说
    const rules = memory || docs || skills ? `\n\n${conflictOrder}\n\n` : ' '
    return `[Sent by the Hutling app, not typed by the user] ${changes.join('\n\n')}${rules}${skills ? `${SKILL_REMINDER} ` : ''}Do not reply to this note. The message from the user follows.`
}

/** 文件名里可能有换行，原样放进去的话，后半截看起来像是 App 说的话 */
const showPath = (file: string): string =>
    // JSON 不转换 U+2028 这几个，它们也会换行
    CONTROL_CHARACTERS.test(file) ? JSON.stringify(file).replace(/[\u0085\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`) : file

/** 说到的文件最多列这么多个 */
const MAX_NOTED_FILES = 100

/**
 * 用户在界面上撤销了以前某几轮改的文件，或者又改了回来，和下一条消息一起告诉 agent：不说的话，它会以为文件还是它记得的样子。
 * 不说是谁改的，见 FilesChangedEvent。没有要说的时候返回 undefined
 * @param reverted 先发生的在前。几次里有同一个文件的话，以最后一次为准
 */
export function revertedNote(reverted: { files: string[]; undone: boolean }[]): string | undefined {
    const latest = new Map(reverted.flatMap(({ files, undone }) => files.map((file): [string, boolean] => [file, undone])))
    const parts = [true, false].flatMap((undone) => {
        const files = [...latest].flatMap(([file, isUndone]) => (isUndone === undone ? [file] : []))
        if (files.length === 0) return []
        const more = files.length > MAX_NOTED_FILES ? `\n- and ${files.length - MAX_NOTED_FILES} more` : ''
        const list = `${files.slice(0, MAX_NOTED_FILES).map((file) => `- ${showPath(file)}`).join('\n')}${more}`
        return undone
            ? [`The user undid the file changes from an earlier turn. These files are back to what they were before that turn, and files that were new are gone:\n${list}`]
            : [`The user brought back file changes from an earlier turn that they had undone. These files are again what they were after that turn:\n${list}`]
    })
    if (parts.length === 0) return undefined
    return `[Sent by the Hutling app, not typed by the user] ${parts.join('\n\n')}\n\nThe user did this on purpose. Do not make these changes again unless the user asks for it, and read a file again before you rely on what is in it. Do not reply to this note. The message from the user follows.`
}

/** 记着 agent 知道的是哪一份，决定要不要再告诉它。记忆、文档的列表、skill 的列表和存东西的规则各用一个 */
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
 * 一个会话里的 agent 知道的记忆、文档列表和 skill 列表，决定发消息时要带上什么。
 * agent 恢复以后仍然记得以前的说明，换不掉，所以变了只能跟着消息告诉它。
 */
export class Briefing {
    private readonly docsFolder: string
    private readonly memory: Known
    private readonly docs: Known
    private readonly skills: Known
    private readonly saving: Known
    private readonly canSave: boolean
    private readonly sharing: boolean
    /** 这次启动时的 savingRules 是第几版，没有工具就是空的 */
    private readonly savingVersion: string
    /** 它可能听过共享的那套规则 */
    private readonly mayKnowSharing: boolean

    /**
     * @param atStart 这次启动 agent 时，写在启动说明里的，和传给 chatInstructions 的一样
     * @param canSave 同上
     * @param known 恢复会话时，agent 上次知道的。新会话就是启动说明里的
     * @param sharing 和传给 chatInstructions 的一样。会话开着时打开或者关掉共享，要到下次启动才换规则：工具也是启动时定下的
     */
    constructor(docsFolder: string, atStart: ProjectNotes, canSave: boolean, known?: KnownNotes, sharing = false) {
        this.docsFolder = docsFolder
        this.canSave = canSave
        this.sharing = sharing
        this.savingVersion = canSave ? savingVersion(sharing) : ''
        known ??= { ...atStart, saving: this.savingVersion, docsFolder }
        this.mayKnowSharing = sharing || (known.saving?.endsWith(SHARED) ?? false)
        this.saving = new Known(this.savingVersion, known.saving)
        this.memory = new Known(atStart.memory, known.memory)
        // 列表没有变，文件夹却换了（比如 App 改了名字）：它会去以前的地方找，所以当成说不准，再告诉它一遍。列表自己写明了文件夹的不用管，换了列表就不一样
        const isMoved = known.docs && !namesFolders(known.docs) && known.docsFolder !== docsFolder
        this.docs = new Known(atStart.docs, isMoved ? null : known.docs)
        this.skills = new Known(atStart.skills, known.skills)
    }

    /** agent 现在知道的。每次变了都要存下来，恢复会话时要用 */
    get current(): KnownNotes {
        return { memory: this.memory.current, docs: this.docs.current, skills: this.skills.current, saving: this.saving.current ?? (this.mayKnowSharing ? MAYBE_SHARED : null), docsFolder: this.docsFolder }
    }

    /**
     * 发消息前调用。latest 是现在的；读不出来的不给，agent 仍然用它知道的那份。
     * 没有变化时返回 undefined。返回了就一定要发：note 和这条消息一起交给 agent，events 依次通知界面。
     * 只有存东西的规则变了时 events 是空的：用户的记忆和文档没有变，没什么要告诉他的
     */
    update({ memory, docs, skills }: Partial<ProjectNotes>): { note: string; events: (MemoryUpdatedEvent | DocsUpdatedEvent | SkillsUpdatedEvent)[] } | undefined {
        const conflictOrder = order((docs ?? this.docs.current) !== '', (skills ?? this.skills.current) !== '')
        const newMemory = memory !== undefined && this.memory.update(memory) ? memory : undefined
        const newDocs = docs !== undefined && this.docs.update(docs) ? docs : undefined
        const newSkills = skills !== undefined && this.skills.update(skills) ? skills : undefined
        const savingBefore = this.current.saving
        const isNewToSaving = this.saving.update(this.savingVersion)
        const events: (MemoryUpdatedEvent | DocsUpdatedEvent | SkillsUpdatedEvent)[] = []
        if (newMemory !== undefined) events.push({ type: 'memory_updated' })
        if (newDocs !== undefined) events.push({ type: 'docs_updated' })
        if (newSkills !== undefined) events.push({ type: 'skills_updated' })
        if (events.length === 0 && !isNewToSaving) return undefined
        const changes = { memory: newMemory, docs: newDocs, skills: newSkills, saving: isNewToSaving ? this.describeSaving(savingBefore) : undefined }
        return { note: updateNote(changes, this.docsFolder, conflictOrder, this.canSave, this.sharing), events }
    }

    /** 存东西的规则要告诉 agent 了，是怎么变的，见 updateNote。before 是它以前知道的那一版，null 是说不准 */
    private describeSaving(before: string | null): 'new' | 'shared' | 'unshared' | 'none' {
        if (!this.canSave) return 'none'
        if (before === '') return 'new'
        const wasSharing = before?.endsWith(SHARED) ?? false
        if (this.sharing) return wasSharing && before !== MAYBE_SHARED ? 'new' : 'shared'
        return wasSharing ? 'unshared' : 'new'
    }

    /** agent 自己用工具改了记忆或者文档 */
    wrote({ what, before, after }: Written): void {
        this[what].wrote(before, after)
    }

    /** 一轮结束时调用 */
    turnEnded(reason: Extract<AgentEvent, { type: 'turn_end' }>['reason']): void {
        for (const known of [this.memory, this.docs, this.skills, this.saving]) known.turnEnded(reason)
    }

    /** agent 压缩了前面的聊天内容时调用 */
    compacted(): void {
        for (const known of [this.memory, this.docs, this.skills, this.saving]) known.compacted()
    }
}
