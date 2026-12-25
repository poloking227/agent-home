import { randomUUID } from 'node:crypto'
import type { AgentTool } from './agentTools.ts'
import type { Written } from './briefing.ts'
import type { BotDocResult, DocInfo } from './doc.ts'
import type { BotPlace } from './docSides.ts'
import type { DocStore } from './docStore.ts'
import type { DocSavedEvent, MemorySavedEvent } from './event.ts'
import { formatMemory, MEMORY_LIMIT, toOneLine } from './memory.ts'
import { formatForAgent, type ChangeMemoryResult, type MemoryStore } from './memoryStore.ts'
import { formatDocsForAgent } from './teamDocs.ts'

/**
 * bot 自己维护项目的记忆和文档用的工具。每个会话一个。
 * 由 App 来写文件，不让 agent 直接写：这样文档的每次修改都进历史，记忆只能动 bot 写的，用户也看得到改了什么。
 * 什么时候该用写在 briefing.ts 的 savingRules 里，这里的说明只讲怎么用。规则见 docs/PRODUCT.md。
 */
export type ProjectToolsOptions = {
    projectId: string
    memory: MemoryStore
    docs: DocStore
    /** 会话启动时，项目有没有和团队共享。有的话 bot 存东西时要选放在哪一边。之后变了也不换：工具只在启动时告诉 agent */
    sharing?: boolean
    /** 会话在哪个主文件夹里工作。项目后来可能换了，见 MemoryStore.add 和 BotPlace */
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
 * 共享的项目里，除了 edit_doc，每个工具各多出来的一个参数。怎么选写在 briefing.ts 的 savingRules 里。
 * 改和删也要问：只在说明里写不要动团队的，gpt-5.6-luna（low）10 次里仍然有 2 次，为了用户自己的习惯改掉或者删掉团队的那条
 */
const PLACE = {
    add: 'Who the line is for, exactly one of these two words: "team" for everyone who works on this project, "me" for this user only.',
    edit: 'Who the new text is for, exactly one of these two words: "team" if all of it holds for everyone who works on this project, "me" if any of it is only about this user or this computer. With "me" you cannot change a line of the team.',
    delete: 'Who the line is wrong for, exactly one of these two words: "team" if it no longer holds for anyone who works on this project, "me" if it is only different for this user or on this computer. With "me" you cannot delete a line of the team.',
    createDoc: 'Who the doc is for, exactly one of these two words: "team" for everyone who works on this project, "me" if the user wants it only for themselves, or if it is only about this user or this computer.',
}

/**
 * 共享的项目里，edit_doc 多出来的参数。只有 project 能动团队的文档。
 * 不像上面那样问是给谁的：用户说了自己的偏好，而团队正好有一篇讲同一件事时，gpt-5.6-luna（low）40 次里有 20 次把它写进了团队的文档，
 * 还写明是给团队的，换过说明里的措辞也没有用。可是它自己写的 note 里大多说得出这是用户的偏好，所以改问原因，由我们来判断：24 次里一次也没有。
 * 也不告诉它哪几种不让动，免得它为了改成而换一个说
 */
const CAUSE =
    'Why the doc has to change, exactly one of these three words: "project" if the code changed, or a rule or a fact that holds for everyone who works on this project; ' +
    '"preference" if this user wants it differently for themselves, for example in how you work for them or write to them; "computer" if it is different only on this computer.'

/** 改之前有哪些文档，和怎么把它们写成发给 agent 的那种列表 */
type KnownDocs = { items: DocInfo[]; sharing: boolean; format: (items: DocInfo[]) => string }

export class ProjectTools {
    readonly tools: AgentTool[]
    private readonly options: ProjectToolsOptions
    /** 这一轮里改过的文档，键是历史的 id。再改同一篇时并进同一版，见 BotAuthor.merge */
    private changedDocs = new Map<string, { number: number; created: boolean }>()
    /** 排队中的最后一次修改，见 inTurn */
    private last: Promise<unknown> = Promise.resolve()

    constructor(options: ProjectToolsOptions) {
        this.options = options
        const { sharing } = options
        /**
         * 没给，或者给了别的，都算只和用户自己有关：放错了只是队友看不到，反过来就进了代码仓库。
         * 只有新建文档时相反，算团队的：用户要求了才会写，一般是给项目写的
         */
        const withPlace = (parameters: Record<string, string>, question: string, { name = 'place', fallback = 'me' } = {}): Pick<AgentTool, 'parameters' | 'fallbacks'> =>
            sharing ? { parameters: { ...parameters, [name]: question }, fallbacks: { [name]: fallback } } : { parameters }
        const placeOf = (place: 'team' | 'me'): BotPlace => ({ mainFolder: options.mainFolder, ...(sharing && { for: place }) })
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
                description: sharing
                    ? 'Create a new project doc. A doc for the team is kept in the code repository, one only for this user stays on this computer.'
                    : 'Create a new project doc. It is kept in the app, not in the user’s folders.',
                ...withPlace(
                    {
                        title: 'What the doc covers. Other bots see only the title until they open the doc. At most 80 characters.',
                        text: 'The whole doc, in Markdown. Do not repeat the title at the top.',
                        note: 'One short sentence for the history that says what the doc is for.',
                    },
                    PLACE.createDoc,
                    { fallback: 'team' },
                ),
                describe: ({ title = '' }) => `Create project doc “${title}”`,
                run: ({ title = '', text = '', note = '', place }) => this.createDoc(title, text, note, placeOf(place === 'me' ? 'me' : 'team')),
            },
            {
                name: 'edit_doc',
                description: 'Change part of a project doc: old_text is replaced with new_text and the rest stays as it is. Read the doc first. Call it once for each place to change.',
                ...withPlace(
                    {
                        title: 'The title of the doc.',
                        old_text: 'The text to replace, copied exactly from the doc. It has to be there only once, so include enough of the text around it.',
                        new_text: 'The text that takes its place.',
                        note: 'One short sentence for the history that says what changed and why.',
                    },
                    CAUSE,
                    { name: 'cause', fallback: 'preference' },
                ),
                describe: ({ title = '' }) => `Edit project doc “${withoutExtension(title)}”`,
                run: ({ title = '', old_text = '', new_text = '', note = '', cause }) => this.editDoc(title, old_text, new_text, note, placeOf(cause === 'project' ? 'team' : 'me')),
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
            const length = items.reduce((sum, { text }) => sum + text.length, 0)
            const tip = length > MEMORY_LIMIT ? `\nThe project memory is ${length} characters long now. Every chat carries all of it: suggest to the user what could be removed or moved into a doc.` : ''
            return { ok: true, text: (after ? `Saved${this.describePlace(after)}. The project memory now has this line:\n${formatMemory([after])}` : 'Deleted from the project memory.') + tip }
        })
    }

    private createDoc(title: string, text: string, note: string, place: BotPlace): Promise<ToolResult> {
        return this.inTurn(async () => {
            const { docs, projectId, botName } = this.options
            const before = await this.listDocs()
            const result = await docs.create(projectId, { title: withoutExtension(title), text }, { bot: await botName(), note: toNote(note) }, place)
            if (!result.ok) return { ok: false, text: result.error }
            return this.docSaved(result, before, true)
        })
    }

    private editDoc(title: string, oldText: string, newText: string, note: string, place: BotPlace): Promise<ToolResult> {
        return this.inTurn(async () => {
            const { docs, projectId, botName } = this.options
            const before = await this.listDocs()
            const result = await docs.edit(projectId, title, oldText, newText, { bot: await botName(), note: toNote(note), merge: this.changedDocs }, place)
            if (!result.ok) return { ok: false, text: result.error }
            // 列出来以后、改之前，用户刚好又存了这一篇：agent 不知道，不能当成它知道的就是改完的样子
            const isKnown = before?.items.find((doc) => isSameDoc(doc, result.doc))?.updatedAt === result.replacedAt
            // 中间有别人改过的话，没有并进去，就不再是新建的那一版了
            const earlier = this.changedDocs.get(result.historyId ?? '')
            return this.docSaved(result, isKnown ? before : undefined, earlier !== undefined && earlier.created && result.version?.number === earlier.number)
        })
    }

    private docSaved({ doc, historyId, version, sharing, listed }: Extract<BotDocResult, { ok: true }>, before: KnownDocs | undefined, created: boolean): ToolResult {
        if (historyId !== undefined && version) this.changedDocs.set(historyId, { number: version.number, created })
        // 只换掉这一篇，不重新读：读到的可能还有别人刚改的，那些 agent 还不知道，不能当成它已经知道了。中间打开或者关掉了共享的话，说不准
        const written = before?.sharing === sharing ? ({ what: 'docs', before: before.format(before.items), after: before.format([...before.items.filter((other) => !isSameDoc(other, doc)), doc]) } as const) : undefined
        const event: DocSavedEvent = { type: 'doc_saved', title: doc.title, created, note: version?.note, lines: version?.lines, historyId, version: version?.number }
        this.saved({ ...event, ...(sharing && { sharing }), ...(doc.shared && { shared: true }) }, written)
        // 没说前面的是时间的话，gpt-5.6-luna（low）会连它一起当成文件名。没有共享的项目，发给 agent 的一个字都不变，所以不加
        const explained = sharing ? ', after the time it was last changed' : ''
        return { ok: true, text: `Saved${this.describePlace(doc)}. In the list of project docs it is now${explained}:\n${listed}` }
    }

    /** 告诉 agent 实际放在了哪一边，它会转告用户：不一定是照它写的 place 来的。没有问过它的会话不提 */
    private describePlace(saved: { shared?: true } | undefined): string {
        return this.options.sharing ? ` for ${saved?.shared ? 'the team' : 'this user only'}` : ''
    }

    /** 改之前有哪些文档。读不出来不影响存，只是说不准 agent 知道的是哪一份，下一条消息会再告诉它 */
    private async listDocs(): Promise<KnownDocs | undefined> {
        const { docs, projectId } = this.options
        try {
            const { docs: { items, sharing }, folders } = await docs.listWithFolders(projectId)
            return { items, sharing, format: (changed) => formatDocsForAgent(changed, folders) }
        } catch (error) {
            console.warn('[project-tools] could not list the docs:', error)
            return undefined
        }
    }
}

/** 是不是同一篇。两边可能各有一篇叫一样的名字 */
const isSameDoc = (a: DocInfo, b: DocInfo): boolean => a.title === b.title && a.shared === b.shared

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
