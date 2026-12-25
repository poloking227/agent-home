import { readFile, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { listUnmerged } from './conflict.ts'
import type { BotDocResult, DeletedDoc, DiffLine, Doc, DocHistory, DocInfo, DocRef, FoundDoc, ProjectDocs, SaveDocResult } from './doc.ts'
import { diffTexts } from './docDiff.ts'
import { CONTROL_CHARACTERS, isSameContent, nameOf, toDataLike, toText } from './docFile.ts'
import { FileChangedError, findFile, isChangedSince, isTaken, readTime, readTimeIfThere, readTitles, replaceFile, retryIfChanged, type DocSide } from './docFolder.ts'
import { getHistory, listHistories, readVersion, removeHistory, titleOf, writeHistory, type NewVersion, type StoredHistory } from './docHistory.ts'
import { belongsTo, findByTitle, isThere, keep, record, releaseTitle } from './docMatch.ts'
import { findForBot, isTakenOnOtherSide, isWorkingIn, locateTeam, NOT_SHARING, openTeam, sideOf, TEAM_UNREADABLE, type BotPlace, type Opened } from './docSides.ts'
import { isShared, type ProjectStore } from './projectStore.ts'
import { formatDocsForAgent, TeamDocs, type DocFolders } from './teamDocs.ts'
import { exists } from './teamFolder.ts'

/** 哪个 bot 在写，以及它自己写的一句说明 */
export type BotAuthor = {
    bot: string
    note: string
    /** 这一轮里它改过哪几篇，各是历史里的哪一版，键是历史的 id。之后没有别人改过的话，再改就并进那一版，不另外算 */
    merge?: ReadonlyMap<string, { number: number }>
}

/** 发给 agent 用的。text 见 formatDocsForAgent；sharedFailed 是团队的读不出来，text 里只有自己的；teamFolder 是团队的在哪个文件夹 */
export type AgentDocs = { text: string; sharing: boolean; sharedFailed?: true; teamFolder?: string }

/** 有哪些文档，和发给 agent 时要写明的文件夹，见 formatDocsForAgent。没有共享的不用写，没有 folders */
export type DocsWithFolders = { docs: ProjectDocs; folders?: DocFolders }

/** 谁在写，记进历史里 */
type Author = Pick<NewVersion, 'by' | 'bot' | 'note'> & Pick<BotAuthor, 'merge'>

type Failure = Exclude<SaveDocResult, { ok: true }>
/** 写好了的话，folder 是写在了哪个文件夹；history 是记好以后的历史，没记进去时没有；replacedAt 见 BotDocResult */
type WriteResult = Failure | { ok: true; doc: DocInfo; folder: string; history?: StoredHistory; replacedAt?: number }

/** 一篇现在的样子，还没有记进历史。savedAt 是文件的修改时间，updatedAt 是列表里的，团队的两个可能不一样，见 DocInfo.updatedAt */
type Current = NewVersion & { file: string; updatedAt: number }

/**
 * 文档的保存和读取。自己的每篇一个文件：<项目的文件夹>/docs/<标题>.md；和团队共享的在主文件夹里，见 teamDocs.ts。项目没有共享时，完全不碰主文件夹。
 * 用户可以直接编辑，也可以自己往里面放文件，所以每次都重新读，不留缓存。
 *
 * 每次修改都在历史里留一个版本，怎么存见 docHistory.ts，团队的也存在这台电脑上。在 App 外面改的没有人告诉我们，读、保存、删除、看历史和恢复时发现了再补记。
 * 盖掉、删掉或者挪动一个文件之前，它现在的内容一定要已经在历史里，存不进去就不动它，这样在哪一步出错都不会丢东西。
 */
export class DocStore {
    private readonly projects: ProjectStore
    private readonly team: TeamDocs

    /** @param unmergedIn 见 listUnmerged，只有团队的文档里有合并冲突的标记时才问。测试时换成假的 */
    constructor(projects: ProjectStore, unmergedIn = listUnmerged) {
        this.projects = projects
        this.team = new TeamDocs(unmergedIn)
    }

    /** 项目的全部文档，最近改过的在前，时间相同的按标题排。自己的读不出来时抛出错误，不能当成没有 */
    async list(projectId: string): Promise<ProjectDocs> {
        return (await this.listWithFolders(projectId)).docs
    }

    /** 和 list 一样，另外带着文件夹。要一次读出来：分两次的话，中间正好换了主文件夹，写的就是另一个仓库的 */
    async listWithFolders(projectId: string): Promise<DocsWithFolders> {
        // 和保存一起排队：刚保存完就开始新会话的话，读到的一定是新的
        const listed = await this.open(projectId, async (opened): Promise<DocsWithFolders> => {
            const { folder } = opened.own
            const own = (await Promise.all((await readTitles(folder)).map((title) => readInfo(folder, title)))).filter((doc) => doc !== undefined)
            if (!opened.sharing) return { docs: { items: own, sharing: false } }
            try {
                const team = await locateTeam(opened.project.folders)
                const items = [...own, ...(await this.team.list(team.folder))]
                return { docs: { items, sharing: true }, folders: await foldersOf(opened, team.folder) }
            } catch (error) {
                console.warn('[doc-store] the shared docs could not be read:', error)
                return { docs: { items: own, sharing: true, sharedFailed: true }, folders: await foldersOf(opened) }
            }
        })
        if (!listed) throw new Error(NO_PROJECT)
        listed.docs.items.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))
        return listed
    }

    /** 发给 agent 用的列表。自己的读不出来时抛出错误，和 list 一样 */
    async forAgent(projectId: string): Promise<AgentDocs> {
        const { docs, folders } = await this.listWithFolders(projectId)
        const { items, ...rest } = docs
        return { text: formatDocsForAgent(items, folders), ...rest, ...(folders?.team !== undefined && { teamFolder: folders.team }) }
    }

    /** 一篇文档的正文。不存在、不是 UTF-8 的文字，或者有合并冲突时抛出错误 */
    async read(projectId: string, doc: DocRef): Promise<string> {
        const text = await this.open(projectId, async (opened) => {
            const { projectFolder } = opened
            const side = await sideOf(opened, doc)
            if ((await findFile(side.folder, doc.title)) === undefined) throw new Error('This doc no longer exists.')
            const current = await this.readCurrent(side, doc.title)
            if (await this.isConflicted(side, current)) throw new Error(inConflict('try again'))
            try {
                await keep(projectFolder, await listHistories(projectFolder), side, current)
            } catch (error) {
                // 记不进去也要能看，下次读到时再补记
                console.warn('[doc-store] could not add a doc to its history:', error)
            }
            const text = toText(current.data)
            if (text === undefined) throw new Error('This doc is not UTF-8 text.')
            return text
        })
        if (text === undefined) throw new Error(NO_PROJECT)
        return text
    }

    /**
     * 新建或修改一篇，标题变了文件也跟着改名。写不进去时抛出错误，原来的那篇不变。
     * @param previous 用户改之前看到的，新建时没有。和文件里现在的不一样，说明文件在别处被改过，这时不保存，免得盖掉那边的改动
     */
    async save(projectId: string, doc: Doc, previous?: Doc): Promise<SaveDocResult> {
        const saved = await this.open(projectId, async (opened): Promise<WriteResult> => {
            if (previous && previous.shared !== doc.shared) return { ok: false, error: 'Move this doc to the other group first, then save again.' }
            if (doc.shared && !opened.sharing) return { ok: false, error: `${NOT_SHARING}, so this doc was not saved.` }
            return this.write(opened, await sideOf(opened, doc), doc, previous, { by: 'user' })
        })
        if (!saved) return { ok: false, error: NO_PROJECT }
        return saved.ok ? { ok: true, doc: saved.doc } : saved
    }

    /** bot 新建一篇，标题已经有了就不写。项目没有共享，或者换了主文件夹的，都放自己的。写不进去时抛出错误 */
    async create(projectId: string, doc: Pick<Doc, 'title' | 'text'>, author: BotAuthor, place?: BotPlace): Promise<BotDocResult> {
        const created = await this.open(projectId, async (opened) => {
            const isForTeam = opened.sharing && place?.for === 'team' && (await isWorkingIn(place, opened))
            const team = isForTeam ? await openTeam(opened) : undefined
            if (isForTeam && !team) return toBotResult({ ok: false, error: TEAM_UNREADABLE }, opened)
            return toBotResult(await this.write(opened, team?.side ?? opened.own, doc, undefined, { by: 'bot', ...author }), opened)
        })
        return created ?? { ok: false, error: NO_PROJECT }
    }

    /**
     * bot 改一篇：把其中的 oldText 换成 newText，别的都不动，所以不会盖掉刚被别人改过的地方。
     * oldText 要刚好出现一次，否则不知道改哪里；原来是空的文档才能是空字符串。写不进去时抛出错误，原来的那篇不变。
     * @param title bot 看到的列表里写的，见 findForBot
     */
    async edit(projectId: string, title: string, oldText: string, newText: string, author: BotAuthor, place?: BotPlace): Promise<BotDocResult> {
        const edited = await this.open(projectId, async (opened) => {
            const change = async (): Promise<WriteResult> => {
                const found = await findForBot(opened, title, place)
                if (typeof found === 'string') return { ok: false, error: found }
                const { side, title: name } = found
                const current = await this.readCurrent(side, name)
                if (await this.isConflicted(side, current)) return { ok: false, error: 'This doc has a merge conflict that is not resolved yet, so it was left as it is. Tell the user.' }
                const text = toText(current.data)
                if (text === undefined) return { ok: false, error: 'This doc is not UTF-8 text, so it cannot be changed.' }
                const changed = replaceOnce(text, toText(Buffer.from(oldText)) ?? '', toText(Buffer.from(newText)) ?? '')
                return changed.ok ? this.write(opened, side, { title: name, text: changed.text }, { title: name, text }, { by: 'bot', ...author }) : changed
            }
            return toBotResult(await change(), opened)
        })
        return edited ?? { ok: false, error: NO_PROJECT }
    }

    /** 真正写一篇，save、create 和 edit 共用，规则见 save。side 是放在哪一边，要在 open 里面调用 */
    private async write(opened: Opened, side: DocSide, doc: Pick<Doc, 'title' | 'text'>, previous: Pick<Doc, 'title' | 'text'> | undefined, { merge, ...author }: Author): Promise<WriteResult> {
        // 标题没改就一个字也不动，也不检查：用户自己放进来的文件，名字可能不合规矩，也要能照样保存
        const title = doc.title === previous?.title ? doc.title : doc.title.trim()
        const isNewTitle = title !== previous?.title
        const problem = isNewTitle ? findTitleProblem(title) : undefined
        if (problem) return { ok: false, error: problem }

        const { projectFolder } = opened
        const { folder } = side
        const isTitleTaken = async (): Promise<boolean> => isNewTitle && ((await isTaken(folder, title, previous?.title)) || (await isTakenOnOtherSide(opened, side, title)))
        if (await isTitleTaken()) return { ok: false, error: 'Another doc already has this title.' }

        const target = path.join(folder, nameOf(title))
        const source = previous ? await findFile(folder, previous.title) : target
        if (source === undefined) {
            return { ok: false, changed: true, error: 'This doc was deleted outside Agent Home after you opened it. Saving now creates it again.' }
        }
        let current: Current | undefined
        let history: StoredHistory | undefined
        if (previous) {
            current = await this.readCurrent(side, previous.title)
            if (await this.isConflicted(side, current)) return { ok: false, error: inConflict('save again') }
            const text = toText(current.data)
            // previous 也照读文件的方式处理一遍：网页传来的要是带着 \r，写进去再读出来就不一样了，每次保存都会说在别处改过
            const isChanged = text !== toText(Buffer.from(previous.text))
            try {
                const histories = await listHistories(projectFolder)
                // 在别处改过的，这次虽然不保存，也先记下来：等用户选好留哪一份，它可能又被改掉了
                history = await keep(projectFolder, histories, side, current)
                if (isNewTitle && !isChanged) await releaseTitle(projectFolder, histories, side, title, history.id)
            } catch (error) {
                console.warn('[doc-store] could not keep the current version of a doc:', error)
                if (!isChanged) return { ok: false, error: `This doc could not be saved, because the version it replaces could not be kept in the history first. ${CHECK_FOLDER}` }
            }
            // 读不出来的不能盖掉，重试也没有用，所以说清楚怎么办
            if (text === undefined) {
                return { ok: false, error: 'This doc was changed outside Agent Home and is not UTF-8 text any more, so it cannot be saved. Copy your text into a new doc.' }
            }
            if (isChanged) {
                return {
                    ok: false,
                    changed: true,
                    error: 'This doc has changed since you opened it. Saving now replaces that version, but you can still restore it from the history.',
                }
            }
        }

        const data = side.sharedIn !== undefined && current ? toDataLike(doc.text, current.data) : Buffer.from(doc.text)
        const isReady = async (): Promise<boolean> => !(current && (await isChangedSince(source, current))) && !(await isTitleTaken())
        const written = await this.replace(opened, side, source, title, data, isReady)
        const recorded = await record(projectFolder, side, history, { title, data, savedAt: written.updatedAt, ...author }, merge)
        return { ok: true, doc: written, folder, history: recorded, replacedAt: current?.updatedAt }
    }

    /** 删除一篇，以后可以找回。要先存进历史，存不进去时抛出错误，不删。有合并冲突时也是。不存在时忽略 */
    async delete(projectId: string, doc: DocRef): Promise<void> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) return
        if (!doc.shared) {
            // 不用 withProject，原因见 BotStore.delete
            await this.projects.exclusive(projectId, () => retryIfChanged(() => this.remove(projectFolder, ownSide(projectFolder), doc.title)))
            return
        }
        // 团队的在哪里要看项目的设定，读不出来的话不能说成已经删了
        const done = await this.open(projectId, async (opened) => {
            await this.remove(projectFolder, await sideOf(opened, doc), doc.title, () => this.keepSharing(opened))
            return true
        })
        if (!done) throw new Error(NO_PROJECT)
    }

    /** 真正删一篇。prepare 在动文件之前调用，抛出错误的话就不删 */
    private async remove(projectFolder: string, side: DocSide, title: string, prepare?: () => Promise<void>): Promise<void> {
        const file = await findFile(side.folder, title)
        if (file === undefined) return
        const current = await this.readCurrent(side, title)
        if (await this.isConflicted(side, current)) throw new Error(inConflict('try again'))
        const history = await keep(projectFolder, await listHistories(projectFolder), side, current)
        await prepare?.()
        if (await isChangedSince(file, current)) throw new FileChangedError()
        await rm(file, { force: true })
        // 文件已经删了，没记下时间也算删掉：和在 App 外面删的一样，仍然能找回
        await writeHistory(projectFolder, { ...history, deletedAt: Date.now() }).catch((error: unknown) => console.warn('[doc-store] could not note when a doc was deleted:', error))
    }

    /**
     * 把一篇挪到另一边，规则见 AgentHomeApi.moveDoc。按原样搬，不改编码和换行，团队的在 git 里才不会多出改动。
     * 先写好新的，再把历史接过去，最后删旧的：在哪一步出错，最坏是两边各有一份，不会两边都没有
     */
    async move(projectId: string, { title, shared }: DocRef): Promise<SaveDocResult> {
        const moved = await this.open(projectId, async (opened): Promise<SaveDocResult> => {
            const { projectFolder, own, sharing } = opened
            if (!sharing) return { ok: false, error: `${NOT_SHARING}, so this doc was not moved.` }
            const team = await locateTeam(opened.project.folders)
            const [from, to] = shared ? [team, own] : [own, team]
            const source = await findFile(from.folder, title)
            if (source === undefined) return { ok: false, error: 'This doc no longer exists.' }
            const current = await this.readCurrent(from, title)
            if (await this.isConflicted(from, current)) return { ok: false, error: inConflict('try again') }
            // 自己放进来的文件，名字可能在 Windows 上不行。进了仓库的话，用 Windows 的队友整个仓库都拉不下来
            const problem = shared ? undefined : findNameProblem(title)
            if (problem) return { ok: false, error: `${problem} Rename this doc first.` }
            if (await isTaken(to.folder, title)) return { ok: false, error: `${shared ? 'Only you' : 'Shared'} already has a doc called “${title}”. Rename one of them first.` }

            const notKept = (error: unknown): Failure => {
                console.warn('[doc-store] could not keep the history of a doc that is moved:', error)
                return { ok: false, error: `This doc could not be moved, because its history could not be saved first. ${CHECK_FOLDER}` }
            }
            let history: StoredHistory
            try {
                const histories = await listHistories(projectFolder)
                history = await keep(projectFolder, histories, from, current)
                await releaseTitle(projectFolder, histories, to, title, history.id)
            } catch (error) {
                return notKept(error)
            }

            // 挪走最后一篇以后，也还是共享着的
            await this.keepSharing(opened)
            const isReady = async (): Promise<boolean> => !(await isTaken(to.folder, title)) && !(await isChangedSince(source, current))
            const target = path.join(to.folder, nameOf(title))
            const doc = await this.replace(opened, to, target, title, current.data, isReady, current.updatedAt)
            /** 没有挪成，恢复成没挪过的样子。做不到就留着两份 */
            const takeBack = (work: () => Promise<void>): Promise<void> => work().catch((error: unknown) => console.warn('[doc-store] could not take back a move:', error))
            try {
                await writeHistory(projectFolder, { ...history, sharedIn: to.sharedIn })
            } catch (error) {
                await takeBack(() => removeCopy(target, source, current))
                return notKept(error)
            }
            try {
                // 挪过去的那份也要还是这一篇，才能删原来的
                if ((await isChangedSince(source, current)) || (await isChangedSince(target, current))) throw new FileChangedError()
                await rm(source)
            } catch (error) {
                await takeBack(async () => {
                    await writeHistory(projectFolder, history)
                    await removeCopy(target, source, current)
                })
                throw error
            }
            return { ok: true, doc }
        })
        return moved ?? { ok: false, error: NO_PROJECT }
    }

    /** 一篇文档的历史。文件不在了，但是历史还在的也能读。有合并冲突的不补记。没有这一篇，或者读不出来时抛出错误 */
    async readHistory(projectId: string, doc: DocRef): Promise<DocHistory> {
        const history = await this.open(projectId, async (opened) => {
            const { projectFolder } = opened
            const { title } = doc
            const side = await sideOf(opened, doc)
            const file = await findFile(side.folder, title)
            const histories = await listHistories(projectFolder)
            const current = file === undefined ? undefined : await this.readCurrent(side, title)
            if (!current || (await this.isConflicted(side, current))) {
                const known = findByTitle(histories, side, title)
                if (!known) throw new Error(current ? inConflict('try again') : 'This doc no longer exists.')
                return known
            }
            // 补记不了就抛出错误，不能只给以前的：界面会把其中最新的一版当成现在的样子
            return keep(projectFolder, histories, side, current)
        })
        if (!history) throw new Error(NO_PROJECT)
        return toDocHistory(history)
    }

    /** 从第 from 版到第 to 版改了什么，from 是 0 时和空白比。有一版不是 UTF-8 的文字时返回 null。没有这一版，或者读不出来时抛出错误 */
    async diff(projectId: string, historyId: string, from: number, to: number): Promise<DiffLine[] | null> {
        const lines = await this.projects.withProject(projectId, async (projectFolder) => {
            const history = await getHistory(projectFolder, historyId)
            if (!history) throw new Error('The history of this doc no longer exists.')
            const before = from === 0 ? new Uint8Array() : await readVersion(projectFolder, history, from)
            const after = await readVersion(projectFolder, history, to)
            if (!before || !after) throw new Error('This version no longer exists.')
            const [oldText, newText] = [toText(before), toText(after)]
            return oldText === undefined || newText === undefined ? null : diffTexts(oldText, newText)
        })
        if (lines === undefined) throw new Error(NO_PROJECT)
        return lines
    }

    /** 把正文换成第 number 版的，标题不变，也还在原来的那一边。文档已经删掉的话就是找回，这时标题要没有被占用。写不进去时抛出错误，原来的样子不变 */
    async restore(projectId: string, historyId: string, number: number): Promise<SaveDocResult> {
        const restored = await this.open(projectId, async (opened): Promise<SaveDocResult> => {
            const { projectFolder } = opened
            const histories = await listHistories(projectFolder)
            const history = histories.find(({ id }) => id === historyId)
            if (!history) return { ok: false, error: 'The history of this doc no longer exists.' }
            const data = await readVersion(projectFolder, history, number)
            if (!data) return { ok: false, error: 'This version no longer exists.' }
            if (history.sharedIn !== undefined && !opened.sharing) return { ok: false, error: `${NOT_SHARING}, so this version was not restored.` }

            const side = history.sharedIn === undefined ? opened.own : await locateTeam(opened.project.folders)
            const title = titleOf(history)
            const target = path.join(side.folder, nameOf(title))
            let updated: StoredHistory
            let isReady: () => Promise<boolean>
            let isReconnected = false
            if (await isThere(projectFolder, histories, side, history, await readTitles(side.folder))) {
                const current = await this.readCurrent(side, title)
                if (await this.isConflicted(side, current)) return { ok: false, error: inConflict('try again') }
                try {
                    updated = await keep(projectFolder, histories, side, current, history)
                } catch (error) {
                    console.warn('[doc-store] could not keep the current version of a doc:', error)
                    return { ok: false, error: `This version could not be restored, because the one it replaces could not be kept in the history first. ${CHECK_FOLDER}` }
                }
                if (isSameContent(current.data, data)) return { ok: true, doc: toInfo(side, title, current.updatedAt) }
                isReady = async () => !(await isChangedSince(target, current))
            } else {
                // 旧仓库的不能放进新的里
                if (!(await belongsTo(side, history))) return { ok: false, error: `${OTHER_FOLDER}, so it was not restored.` }
                const isTitleTaken = async (): Promise<boolean> => (await isTaken(side.folder, title)) || (await isTakenOnOtherSide(opened, side, title))
                // 不检查标题合不合规矩：原来就叫这个名字的，要能放回去
                if (await isTitleTaken()) return { ok: false, error: `Another doc is called “${title}” now. Rename that one first, then restore this one.` }
                await releaseTitle(projectFolder, histories, side, title, history.id)
                // 先改成没有删掉，再写文件。反过来的话，文件写好了、这一步却失败，它就和以前的历史断开了，下次读到时会另外新建一份
                updated = { ...history, deletedAt: undefined, sharedIn: side.sharedIn }
                isReconnected = history.deletedAt !== undefined || history.sharedIn !== side.sharedIn
                if (isReconnected) await writeHistory(projectFolder, updated)
                isReady = async () => !(await isTitleTaken())
            }
            try {
                const doc = await this.replace(opened, side, target, title, data, isReady)
                await record(projectFolder, side, updated, { title, data, savedAt: doc.updatedAt, by: 'user', restored: number })
                return { ok: true, doc }
            } catch (error) {
                // 没有找回来，改回原来的
                if (isReconnected) await writeHistory(projectFolder, history).catch(() => {})
                throw error
            }
        })
        return restored ?? { ok: false, error: NO_PROJECT }
    }

    /** 一份历史是哪一篇的，文档改过名、挪过或者删掉了也找得到，规则见 FoundDoc。历史已经彻底删除了时返回 null，读不出来时抛出错误 */
    async find(projectId: string, historyId: string): Promise<FoundDoc | null> {
        const found = await this.open(projectId, async (opened): Promise<FoundDoc | null> => {
            const { projectFolder, own, sharing } = opened
            const history = await getHistory(projectFolder, historyId)
            if (!history) return null
            const title = titleOf(history)
            if (history.sharedIn === undefined) return { title, deleted: !(await isThere(projectFolder, [], own, history, await readTitles(own.folder))) }
            if (!sharing) return { title, shared: true, deleted: false, hidden: 'not-sharing' }
            const team = await locateTeam(opened.project.folders)
            if (await isThere(projectFolder, await listHistories(projectFolder), team, history, await readTitles(team.folder))) return { title, shared: true, deleted: false }
            return (await belongsTo(team, history)) ? { title, shared: true, deleted: true } : { title, shared: true, deleted: false, hidden: 'other-folder' }
        })
        if (found === undefined) throw new Error(NO_PROJECT)
        return found
    }

    /**
     * 删掉了、还能找回的文档，最近删的在前；不知道什么时候删的在最后，它们之间按最后一版的时间排。读不出来时抛出错误。
     * 团队的在现在的代码里没有了也算。没有共享、团队的读不出来，或者是另一个主文件夹里的，团队的都不算
     */
    async listDeleted(projectId: string): Promise<DeletedDoc[]> {
        const deleted = await this.open(projectId, async (opened) => {
            const { projectFolder, own, sharing } = opened
            const histories = await listHistories(projectFolder)
            const deletedOn = async (side: DocSide): Promise<StoredHistory[]> => {
                const titles = await readTitles(side.folder)
                const found: StoredHistory[] = []
                for (const history of histories) {
                    if ((await belongsTo(side, history)) && !(await isThere(projectFolder, histories, side, history, titles))) found.push(history)
                }
                return found
            }
            const found = await deletedOn(own)
            if (!sharing) return found
            try {
                return [...found, ...(await deletedOn(await locateTeam(opened.project.folders)))]
            } catch (error) {
                console.warn('[doc-store] the shared docs could not be read:', error)
                return found
            }
        })
        if (!deleted) throw new Error(NO_PROJECT)
        const lastSaved = ({ versions }: StoredHistory): number => versions.at(-1)?.savedAt ?? 0
        return deleted
            .sort((a, b) => (b.deletedAt ?? -Infinity) - (a.deletedAt ?? -Infinity) || lastSaved(b) - lastSaved(a))
            .map((history) => ({
                ...toDocHistory(history),
                ...(history.sharedIn !== undefined && { shared: true }),
                ...(typeof history.deletedAt === 'number' && { deletedAt: history.deletedAt }),
            }))
    }

    /** 彻底删除一篇已经删掉的文档，和它的全部版本，不动代码仓库。文档还在时不删，抛出错误；已经没有了时忽略。不用 withProject，原因见 BotStore.delete */
    async deleteForever(projectId: string, historyId: string): Promise<void> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) return
        await this.projects.exclusive(projectId, async () => {
            const history = await getHistory(projectFolder, historyId)
            if (!history) return
            let side = ownSide(projectFolder)
            let histories: StoredHistory[] = []
            if (history.sharedIn !== undefined) {
                const project = await this.projects.get(projectId)
                if (!project?.shared) throw new Error(`${NOT_SHARING}, so the history of this doc was not deleted.`)
                side = await locateTeam(project.folders)
                histories = await listHistories(projectFolder)
            }
            // 比如同步软件把文件又放回来了。不能悄悄忽略，用户会以为已经删干净了
            if (await isThere(projectFolder, histories, side, history, await readTitles(side.folder))) throw new Error('This doc is still there, so its history cannot be deleted.')
            // 在旧仓库里的，看不到它还在不在
            if (!(await belongsTo(side, history))) throw new Error(`${OTHER_FOLDER}, so its history was not deleted.`)
            await removeHistory(projectFolder, historyId)
        })
    }

    /** 自己的文档在哪个文件夹，见 folderToTell */
    async folderForAgent(projectId: string): Promise<string> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) throw new Error(NO_PROJECT)
        return folderToTell(projectFolder)
    }

    /** 看清项目现在的样子，再做一次读写，和这个项目的其他读写一起排队。项目不存在时返回 undefined。文件正好在变时从头再来，见 retryIfChanged */
    private open<T>(projectId: string, work: (opened: Opened) => Promise<T>): Promise<T | undefined> {
        return this.projects.withProject(projectId, (projectFolder, project) =>
            retryIfChanged(async () => work({ projectFolder, project, sharing: await isShared(project), own: ownSide(projectFolder) })),
        )
    }

    /** 文件现在的样子，要已经找到了它。和历史里最新的一版不同的话，就是在 App 外面改过 */
    private async readCurrent({ folder, sharedIn }: DocSide, title: string): Promise<Current> {
        const file = path.join(folder, nameOf(title))
        const data = await readFile(file)
        const savedAt = await readTime(file)
        return { title, data, savedAt, by: 'outside', file, updatedAt: sharedIn === undefined ? savedAt : this.team.timeOf(file, data, savedAt) }
    }

    /** 只有团队的才会有合并冲突，自己的不看 */
    private async isConflicted({ sharedIn }: DocSide, { file, data }: Current): Promise<boolean> {
        return sharedIn !== undefined && this.team.isConflicted(file, data)
    }

    /** 写好一个文件，返回它在列表里的样子。source 和 isReady 见 replaceFile；updatedAt 是要保持的修改时间，没有就是现在 */
    private async replace(opened: Opened, side: DocSide, source: string, title: string, data: Uint8Array, isReady: () => Promise<boolean>, updatedAt?: number): Promise<DocInfo> {
        const inRepository = side.sharedIn !== undefined
        if (inRepository) await this.keepSharing(opened)
        const target = path.join(side.folder, nameOf(title))
        const writtenAt = await replaceFile(source, target, data, { isReady, inRepository, updatedAt })
        if (!inRepository) return toInfo(side, title, writtenAt)
        this.team.wrote(target, data, updatedAt ?? writtenAt)
        return toInfo(side, title, updatedAt ?? writtenAt)
    }

    /** 动团队的文件之前调用：没有选过要不要共享的项目，先记下来是共享的，原因见 MemoryStore 的 teamToWrite */
    private async keepSharing({ project }: Opened): Promise<void> {
        if (project.shared !== undefined) return
        await this.projects.keepSharing(project)
        project.shared = true
    }
}

/** 检查一个值是不是 DocRef。网页传来的参数类型不可信，主进程用它检查，下面的 isDoc 也是 */
export function isDocRef(data: unknown): data is DocRef {
    if (typeof data !== 'object' || data === null) return false
    const { title, shared } = data as Record<string, unknown>
    return typeof title === 'string' && (shared === undefined || shared === true)
}

export function isDoc(data: unknown): data is Doc {
    return isDocRef(data) && 'text' in data && typeof data.text === 'string'
}

const FOLDER = 'docs'

/** 自己的那一边。不用看项目的设定，所以 project.json 坏了也能删 */
const ownSide = (projectFolder: string): DocSide => ({ folder: path.join(projectFolder, FOLDER) })

const NO_PROJECT = 'This project no longer exists.'
/** 和 NOT_SHARING 一样，后面接着写没有做什么 */
const OTHER_FOLDER = 'This doc is in another repository than the main folder of this project'
const CHECK_FOLDER = 'Check that you can open the .agent-home folder in your home folder, then try again.'
const inConflict = (next: string): string => `This doc has a merge conflict. Resolve it in your editor first, then ${next}.`

/** 按 length 算，一个 emoji 是 2。这样最多 240 字节，加上 .md 不会超过 Linux 上文件名 255 字节的限制 */
const MAX_TITLE_LENGTH = 80

/** Windows 保留的名字，带扩展名也不行，比如 con.md */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

/** 新的标题有什么问题，返回可以直接显示的说明。在所有系统上都这样检查：项目以后可能换电脑 */
function findTitleProblem(title: string): string | undefined {
    if (title === '') return 'Give the doc a title.'
    if (title.length > MAX_TITLE_LENGTH) return `Keep the title within ${MAX_TITLE_LENGTH} characters.`
    const problem = findNameProblem(title)
    return problem === CANNOT_BE_A_FILE ? `${problem} Choose another one.` : problem
}

const CANNOT_BE_A_FILE = 'This title cannot be used as a file name.'

/** 能不能当文件名，后面接着写该怎么办 */
function findNameProblem(title: string): string | undefined {
    if (/[/\\:*?"<>|]/.test(title)) return 'A title cannot contain / \\ : * ? " < > or |.'
    return title.startsWith('.') || CONTROL_CHARACTERS.test(title) || RESERVED_NAMES.test(title) ? CANNOT_BE_A_FILE : undefined
}

/** 把 text 里唯一的一处 oldText 换成 newText。error 是告诉 agent 的话 */
function replaceOnce(text: string, oldText: string, newText: string): { ok: true; text: string } | { ok: false; error: string } {
    if (oldText === newText) return { ok: false, error: 'The old and the new text are the same, so there is nothing to change.' }
    if (oldText === '') return text === '' ? { ok: true, text: newText } : { ok: false, error: 'Give the text to replace. It can only be empty when the doc is empty.' }
    const at = text.indexOf(oldText)
    if (at < 0) return { ok: false, error: 'The text to replace is not in this doc. It may have changed: read the file again, then copy the text exactly.' }
    if (text.indexOf(oldText, at + 1) >= 0) return { ok: false, error: 'The text to replace is in this doc more than once. Include more of the text around it.' }
    // 不用 replace：newText 里的 $& 会被当成特殊的记号
    return { ok: true, text: text.slice(0, at) + newText + text.slice(at + oldText.length) }
}

async function toBotResult(result: WriteResult, opened: Opened): Promise<BotDocResult> {
    // changed 的说明是写给用户看的。刚读完就变了，再读一次就好
    if (!result.ok) return { ok: false, error: result.changed ? 'This doc is being changed right now. Read the file again, then try again.' : result.error }
    const { doc, folder, history, replacedAt } = result
    const listed = formatDocsForAgent([doc], await foldersOf(opened, doc.shared && folder))
    return { ok: true, doc, historyId: history?.id, version: history?.versions.at(-1), replacedAt, sharing: opened.sharing, listed }
}

/** 列表里要写明的文件夹，没有共享的不用写。team 是团队的那边在哪里，读不出来时没有 */
const foldersOf = async ({ projectFolder, sharing }: Opened, team?: string): Promise<DocFolders | undefined> =>
    sharing ? { own: await folderToTell(projectFolder), ...(team !== undefined && { team }) } : undefined

/**
 * 自己的文档在哪个文件夹，告诉 agent 用的，可能还没有建。
 * 是完整的真实路径：agent 报告的都是真实路径，不统一的话，步骤里的路径缩短不了。换不成时用原来的，不能因此就不让聊天
 */
const folderToTell = async (projectFolder: string): Promise<string> => path.join(await realpath(projectFolder).catch(() => projectFolder), FOLDER)

/** 删掉刚挪过去的那一份。原来的还在，而且没有人动过这一份，才能删 */
async function removeCopy(target: string, source: string, current: Current): Promise<void> {
    if ((await exists(source)) && !(await isChangedSince(target, current))) await rm(target)
}

/** 列表里的一篇自己的文档。列出以后刚好被删掉的，返回 undefined */
async function readInfo(folder: string, title: string): Promise<DocInfo | undefined> {
    const updatedAt = await readTimeIfThere(path.join(folder, nameOf(title)))
    return updatedAt === undefined ? undefined : { title, updatedAt }
}

const toInfo = ({ sharedIn }: DocSide, title: string, updatedAt: number): DocInfo => ({ title, ...(sharedIn !== undefined && { shared: true }), updatedAt })

/** 给界面的历史，最新的在前 */
function toDocHistory({ id, versions }: StoredHistory): DocHistory {
    return { id, versions: [...versions].reverse() }
}
