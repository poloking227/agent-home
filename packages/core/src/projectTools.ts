import { randomUUID } from 'node:crypto'
import type { AgentTool } from './agentTools.ts'
import type { Written } from './briefing.ts'
import { formatDocs, type BotDocResult, type DocInfo } from './doc.ts'
import type { DocStore } from './docStore.ts'
import type { DocSavedEvent, MemorySavedEvent } from './event.ts'
import { formatMemory, MEMORY_LIMIT, toOneLine } from './memory.ts'
import { formatForAgent, type ChangeMemoryResult, type MemoryStore } from './memoryStore.ts'

/**
 * bot 自己维护项目的记忆和文档用的工具。每个会话一个。
 * 由 App 来写文件，不让 agent 直接写：这样文档的每次修改都进历史，记忆只能动 bot 写的，用户也看得到改了什么。
 * 什么时候该用写在 briefing.ts 的 savingRules 里，这里的说明只讲怎么用。规则见 docs/PRODUCT.md。
 */
export type ProjectToolsOptions = {
    projectId: string
    memory: MemoryStore
    docs: DocStore
    /** 会话启动时，项目有没有和团队共享。有的话 bot 加记忆时要选放在哪一边。之后变了也不换：工具只在启动时告诉 agent */
    sharing?: boolean
    /** 会话在哪个主文件夹里工作。项目后来可能换了，见 MemoryStore.add */
    mainFolder: string
    /** bot 现在的名字，写进记忆和历史里。每次都重新问，用户可能刚改过 */
    botName: () => Promise<string>
    /** 存好了一样东西。event 给界面；written 用来记下 agent 已经知道了，见 Briefing.wrote，说不准时没有 */
    onSaved: (event: MemorySavedEvent | DocSavedEvent, written?: Written) => void
}

/** 说明最多留这么长，历史里只显示一行 */
const MAX_NOTE_LENGTH = 200

type ToolResult = Awaited<ReturnType<AgentTool['run']>>

/**
 * 共享的项目里，加、改、删记忆各多出来的一个参数。怎么选写在 briefing.ts 的 savingRules 里。
 * 改和删也要问：只在说明里写不要动团队的，gpt-5.6-luna（low）10 次里仍然有 2 次，为了用户自己的习惯改掉或者删掉团队的那条
 */
const PLACE = {
    add: 'Who the line is for, exactly one of these two words: "team" for everyone who works on this project, "me" for this user only.',
    edit: 'Who the new text is for, exactly one of these two words: "team" if all of it holds for everyone who works on this project, "me" if any of it is only about this user or this computer. With "me" you cannot change a line of the team.',
    delete: 'Who the line is wrong for, exactly one of these two words: "team" if it no longer holds for anyone who works on this project, "me" if it is only different for this user or on this computer. With "me" you cannot delete a line of the team.',
}

export class ProjectTools {
    readonly tools: AgentTool[]
    private readonly options: ProjectToolsOptions
    /** 这一轮里改过的文档，键是标题。再改同一篇时并进同一版 */
    private changedDocs = new Map<string, { historyId: string; number: number; created: boolean }>()
    /** 排队中的最后一次修改，见 inTurn */
    private last: Promise<unknown> = Promise.resolve()

    constructor(options: ProjectToolsOptions) {
        this.options = options
        const { sharing } = options
        /** 没给，或者给了别的，都算只和用户自己有关：放错了只是队友看不到，反过来就进了代码仓库 */
        const withPlace = (parameters: Record<string, string>, place: string): Pick<AgentTool, 'parameters' | 'fallbacks'> =>
            sharing ? { parameters: { ...parameters, place }, fallbacks: { place: 'me' } } : { parameters }
        this.tools = [
            {
                name: 'add_memory',
                description: 'Add one line to the project memory, which every bot gets in every chat.',
                ...withPlace({ text: 'The fact or rule, as one short sentence. Do not include a time or a name.' }, PLACE.add),
                describe: () => 'Add to the project memory',
                run: ({ text = '', place }) => this.changeMemory((name) => options.memory.add(options.projectId, text, name, place === 'team' ? { team: options.mainFolder } : 'me')),
            },
            {
                name: 'edit_memory',
                description: 'Replace one line of the project memory. Only lines written by a bot can be changed: they are marked with [bot: a name] after the time.',
                ...withPlace({ old_text: 'The line to replace, copied from the project memory.', text: 'What the line should say instead. Do not include a time or a name.' }, PLACE.edit),
                describe: () => 'Change the project memory',
                run: ({ old_text = '', text = '', place }) => this.changeMemory((name) => options.memory.edit(options.projectId, old_text, text, name, place !== 'team')),
            },
            {
                name: 'delete_memory',
                description: 'Delete one line of the project memory. Only lines written by a bot can be deleted: they are marked with [bot: a name] after the time.',
                ...withPlace({ text: 'The line to delete, copied from the project memory.' }, PLACE.delete),
                describe: () => 'Delete from the project memory',
                run: ({ text = '', place }) => this.changeMemory(() => options.memory.remove(options.projectId, text, place !== 'team')),
            },
            {
                name: 'create_doc',
                description: 'Create a new project doc. It is kept in the app, not in the user’s folders.',
                parameters: {
                    title: 'What the doc covers. Other bots see only the title until they open the doc. At most 80 characters.',
                    text: 'The whole doc, in Markdown. Do not repeat the title at the top.',
                    note: 'One short sentence for the history that says what the doc is for.',
                },
                describe: ({ title = '' }) => `Create project doc “${title}”`,
                run: ({ title = '', text = '', note = '' }) => this.createDoc(title, text, note),
            },
            {
                name: 'edit_doc',
                description: 'Change part of a project doc: old_text is replaced with new_text and the rest stays as it is. Read the doc first. Call it once for each place to change.',
                parameters: {
                    title: 'The title of the doc.',
                    old_text: 'The text to replace, copied exactly from the doc. It has to be there only once, so include enough of the text around it.',
                    new_text: 'The text that takes its place.',
                    note: 'One short sentence for the history that says what changed and why.',
                },
                describe: ({ title = '' }) => `Edit project doc “${withoutExtension(title)}”`,
                run: ({ title = '', old_text = '', new_text = '', note = '' }) => this.editDoc(title, old_text, new_text, note),
            },
        ]
    }

    /** 新的一轮开始时调用。以后再改同一篇文档，历史里另外算一版 */
    startTurn(): void {
        this.changedDocs = new Map()
    }

    /** 一次做一个。agent 可能同时发来几个：同一篇文档的两次修改要知道对方写成了哪一版，才能并成一版 */
    private inTurn(work: () => Promise<ToolResult>): Promise<ToolResult> {
        const result = this.last.then(() => withoutErrors(work))
        this.last = result
        return result
    }

    /** 已经存好了，才通知别处。通知时出错（比如窗口刚关掉）不能说成没存成，否则 agent 会再存一遍 */
    private saved(event: MemorySavedEvent | DocSavedEvent, written?: Written): void {
        try {
            this.options.onSaved(event, written)
        } catch (error) {
            console.error('[project-tools] could not show a saved change:', error)
        }
    }

    private changeMemory(change: (name: string) => Promise<ChangeMemoryResult>): Promise<ToolResult> {
        return this.inTurn(async () => {
            const result = await change(await this.options.botName())
            if (!result.ok) return { ok: false, text: result.error }
            const { before, items, sharing } = result
            // 和发给 agent 的那份用同一种写法，否则会以为它不知道，下一条消息又发一遍
            const written = { what: 'memory', before: formatForAgent(before, sharing), after: formatForAgent(items, sharing) } as const
            this.saved({ type: 'memory_saved', changeId: randomUUID(), change: result.change, ...(sharing && { sharing }) }, written)

            const { after } = result.change
            // place 可能没有照它写的来，要告诉它实际放在了哪一边，它会转告用户
            const place = this.options.sharing ? ` for ${after?.shared ? 'the team' : 'this user only'}` : ''
            const length = items.reduce((sum, { text }) => sum + text.length, 0)
            const tip = length > MEMORY_LIMIT ? `\nThe project memory is ${length} characters long now. Every chat carries all of it: suggest to the user what could be removed or moved into a doc.` : ''
            return { ok: true, text: (after ? `Saved${place}. The project memory now has this line:\n${formatMemory([after])}` : 'Deleted from the project memory.') + tip }
        })
    }

    private createDoc(title: string, text: string, note: string): Promise<ToolResult> {
        return this.inTurn(async () => {
            const { docs, projectId, botName } = this.options
            const before = await this.listDocs()
            const result = await docs.create(projectId, { title: withoutExtension(title), text }, { bot: await botName(), note: toNote(note) })
            if (!result.ok) return { ok: false, text: result.error }
            return this.docSaved(result, before, true)
        })
    }

    private editDoc(title: string, oldText: string, newText: string, note: string): Promise<ToolResult> {
        return this.inTurn(async () => {
            const { docs, projectId, botName } = this.options
            const earlier = this.changedDocs.get(withoutExtension(title)) ?? this.changedDocs.get(title)
            const before = await this.listDocs()
            const result = await docs.edit(projectId, title, oldText, newText, { bot: await botName(), note: toNote(note), merge: earlier })
            if (!result.ok) return { ok: false, text: result.error }
            // 列出来以后、改之前，用户刚好又存了这一篇：agent 不知道，不能当成它知道的就是改完的样子
            const isKnown = before?.find((doc) => doc.title === result.doc.title)?.updatedAt === result.replacedAt
            // 中间有别人改过的话，没有并进去，就不再是新建的那一版了
            return this.docSaved(result, isKnown ? before : undefined, earlier !== undefined && earlier.created && result.historyId === earlier.historyId && result.version?.number === earlier.number)
        })
    }

    private docSaved({ doc, historyId, version }: Extract<BotDocResult, { ok: true }>, before: DocInfo[] | undefined, created: boolean): ToolResult {
        if (historyId !== undefined && version) this.changedDocs.set(doc.title, { historyId, number: version.number, created })
        // 只换掉这一篇，不重新读：读到的可能还有别人刚改的，那些 agent 还不知道，不能当成它已经知道了
        const written = before && ({ what: 'docs', before: formatDocs(before), after: formatDocs([...before.filter(({ title }) => title !== doc.title), doc]) } as const)
        this.saved({ type: 'doc_saved', title: doc.title, created, note: version?.note, lines: version?.lines, historyId, version: version?.number }, written)
        return { ok: true, text: `Saved. In the list of project docs it is now:\n${formatDocs([doc])}` }
    }

    /** 改之前有哪些文档。读不出来不影响存，只是说不准 agent 知道的是哪一份，下一条消息会再告诉它 */
    private async listDocs(): Promise<DocInfo[] | undefined> {
        return this.options.docs.list(this.options.projectId).catch((error: unknown) => {
            console.warn('[project-tools] could not list the docs:', error)
            return undefined
        })
    }
}

/** 列表里的标题带着 .md，agent 常常照抄。不去掉的话，新建的会叫 Plan.md.md */
const withoutExtension = (title: string): string => title.trim().replace(/\.md$/i, '')

const toNote = (note: string): string => toOneLine(note).slice(0, MAX_NOTE_LENGTH)

/** 比如磁盘满了、没有写入权限。告诉 agent 没存成，它会转告用户 */
async function withoutErrors(work: () => Promise<ToolResult>): Promise<ToolResult> {
    try {
        return await work()
    } catch (error) {
        console.error('[project-tools] saving failed:', error)
        return { ok: false, text: 'This could not be saved because of a problem on this computer. Tell the user.' }
    }
}
