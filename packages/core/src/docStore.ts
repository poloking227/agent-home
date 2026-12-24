import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { BotDocResult, DeletedDoc, DiffLine, Doc, DocHistory, DocInfo, FoundDoc, SaveDocResult } from './doc.ts'
import { diffTexts } from './docDiff.ts'
import { CONTROL_CHARACTERS, isSameContent, nameOf, toText } from './docFile.ts'
import { addVersion, getHistory, listHistories, readVersion, removeHistory, titleOf, writeHistory, type NewVersion, type StoredHistory } from './docHistory.ts'
import type { ProjectStore } from './projectStore.ts'
import { isNotFound } from './storage.ts'

/** 哪个 bot 在写，以及它自己写的一句说明 */
export type BotAuthor = {
    bot: string
    note: string
    /** 这一轮里它已经改过这一篇的话，是历史里的哪一版。之后没有别人改过，就并进这一版，不另外算 */
    merge?: { historyId: string; number: number }
}

/** 谁在写，记进历史里 */
type Author = Pick<NewVersion, 'by' | 'bot' | 'note'> & Pick<BotAuthor, 'merge'>

/** 写好了的话，history 是记好以后的历史，没记进去时没有；replacedAt 见 BotDocResult */
type WriteResult = Exclude<SaveDocResult, { ok: true }> | { ok: true; doc: DocInfo; history?: StoredHistory; replacedAt?: number }

/**
 * 文档的保存和读取。每篇一个文件：<项目的文件夹>/docs/<标题>.md。
 * 用户可以直接编辑，也可以自己往里面放文件，所以每次都重新读，不留缓存。
 *
 * 每次修改都在历史里留一个版本，怎么存见 docHistory.ts。在 App 外面改的没有人告诉我们，读、保存、删除、看历史和恢复时发现了再补记。
 * 盖掉或者删掉一个文件之前，它现在的内容一定要已经在历史里，存不进去就不动它，这样在哪一步出错都不会丢东西。
 */
export class DocStore {
    private readonly projects: ProjectStore

    constructor(projects: ProjectStore) {
        this.projects = projects
    }

    /** 项目的全部文档，最近改过的在前，时间相同的按标题排。读不出来时抛出错误，不能当成没有 */
    async list(projectId: string): Promise<DocInfo[]> {
        // 和保存一起排队：刚保存完就开始新会话的话，读到的一定是新的
        const docs = await this.projects.withProject(projectId, async (projectFolder) => {
            const folder = path.join(projectFolder, FOLDER)
            return Promise.all((await readTitles(folder)).map((title) => readInfo(folder, title)))
        })
        if (!docs) throw new Error('This project no longer exists.')
        return docs.filter((doc) => doc !== undefined).sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title))
    }

    /** 一篇文档的正文。不存在，或者不是 UTF-8 的文字时抛出错误 */
    async read(projectId: string, title: string): Promise<string> {
        const text = await this.projects.withProject(projectId, async (projectFolder) => {
            const file = await findFile(path.join(projectFolder, FOLDER), title)
            if (file === undefined) throw new Error('This doc no longer exists.')
            const current = await readCurrent(file, title)
            try {
                const histories = await listHistories(projectFolder)
                await keep(projectFolder, histories, findHistory(histories, title), current)
            } catch (error) {
                // 记不进去也要能看，下次读到时再补记
                console.warn('[doc-store] could not add a doc to its history:', error)
            }
            const text = toText(current.data)
            if (text === undefined) throw new Error('This doc is not UTF-8 text.')
            return text
        })
        if (text === undefined) throw new Error('This project no longer exists.')
        return text
    }

    /**
     * 新建或修改一篇，标题变了文件也跟着改名。写不进去时抛出错误，原来的那篇不变。
     * @param previous 用户改之前看到的，新建时没有。和文件里现在的不一样，说明文件在别处被改过，这时不保存，免得盖掉那边的改动
     */
    async save(projectId: string, doc: Doc, previous?: Doc): Promise<SaveDocResult> {
        const saved = await this.projects.withProject(projectId, (projectFolder) => retryIfChanged(() => this.write(projectFolder, doc, previous, { by: 'user' })))
        if (!saved) return { ok: false, error: 'This project no longer exists.' }
        return saved.ok ? { ok: true, doc: saved.doc } : saved
    }

    /** bot 新建一篇，标题已经有了就不写。写不进去时抛出错误 */
    async create(projectId: string, doc: Doc, author: BotAuthor): Promise<BotDocResult> {
        const created = await this.projects.withProject(projectId, (projectFolder) => retryIfChanged(() => this.write(projectFolder, doc, undefined, { by: 'bot', ...author })))
        return toBotResult(created)
    }

    /**
     * bot 改一篇：把其中的 oldText 换成 newText，别的都不动，所以不会盖掉刚被别人改过的地方。
     * oldText 要刚好出现一次，否则不知道改哪里；原来是空的文档才能是空字符串。写不进去时抛出错误，原来的那篇不变。
     * @param title bot 看到的列表里写的是文件名，所以先去掉 .md 来找；没有这一篇，才当成标题本身就带着 .md
     */
    async edit(projectId: string, title: string, oldText: string, newText: string, author: BotAuthor): Promise<BotDocResult> {
        const edit = async (projectFolder: string): Promise<WriteResult> => {
            const folder = path.join(projectFolder, FOLDER)
            const file = (await findFile(folder, title.replace(/\.md$/i, ''))) ?? (await findFile(folder, title))
            if (file === undefined) return { ok: false, error: 'There is no project doc with this title.' }
            const text = toText(await readFile(file))
            if (text === undefined) return { ok: false, error: 'This doc is not UTF-8 text, so it cannot be changed.' }
            const changed = replaceOnce(text, toText(Buffer.from(oldText)) ?? '', toText(Buffer.from(newText)) ?? '')
            if (!changed.ok) return changed
            const found = path.basename(file, '.md')
            return this.write(projectFolder, { title: found, text: changed.text }, { title: found, text }, { by: 'bot', ...author })
        }
        return toBotResult(await this.projects.withProject(projectId, (projectFolder) => retryIfChanged(() => edit(projectFolder))))
    }

    /** 真正写一篇，save、create 和 edit 共用，规则见 save。要在 withProject 和 retryIfChanged 里面调用 */
    private async write(projectFolder: string, doc: Doc, previous: Doc | undefined, { merge, ...author }: Author): Promise<WriteResult> {
        // 标题没改就一个字也不动，也不检查：用户自己放进来的文件，名字可能不合规矩，也要能照样保存
        const title = doc.title === previous?.title ? doc.title : doc.title.trim()
        const isNewTitle = title !== previous?.title
        const problem = isNewTitle ? findTitleProblem(title) : undefined
        if (problem) return { ok: false, error: problem }

        const folder = path.join(projectFolder, FOLDER)
        if (isNewTitle && (await isTaken(folder, title, previous?.title))) return { ok: false, error: 'Another doc already has this title.' }

        const target = path.join(folder, nameOf(title))
        const source = previous ? await findFile(folder, previous.title) : target
        if (source === undefined) {
            return { ok: false, changed: true, error: 'This doc was deleted outside Agent Home after you opened it. Saving now creates it again.' }
        }
        let current: NewVersion | undefined
        let history: StoredHistory | undefined
        if (previous) {
            current = await readCurrent(source, previous.title)
            const text = toText(current.data)
            // previous 也照读文件的方式处理一遍：网页传来的要是带着 \r，写进去再读出来就不一样了，每次保存都会说在别处改过
            const isChanged = text !== toText(Buffer.from(previous.text))
            try {
                const histories = await listHistories(projectFolder)
                // 在别处改过的，这次虽然不保存，也先记下来：等用户选好留哪一份，它可能又被改掉了
                history = await keep(projectFolder, histories, findHistory(histories, previous.title), current)
                if (isNewTitle && !isChanged) await releaseTitle(projectFolder, histories, title, history.id)
            } catch (error) {
                console.warn('[doc-store] could not keep the current version of a doc:', error)
                if (!isChanged) {
                    return {
                        ok: false,
                        error: 'This doc could not be saved, because the version it replaces could not be kept in the history first. Check that you can open the .agent-home folder in your home folder, then try again.',
                    }
                }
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

        const data = Buffer.from(doc.text)
        const updatedAt = await replaceFile(source, target, data, async () => {
            if (current && (await isChangedSince(source, current))) return false
            return !isNewTitle || !(await isTaken(folder, title, previous?.title))
        })
        const recorded = await record(projectFolder, history, { title, data, savedAt: updatedAt, ...author }, merge)
        return { ok: true, doc: { title, updatedAt }, history: recorded, replacedAt: current?.savedAt }
    }

    /** 删除一篇，以后可以找回。要先存进历史，存不进去时抛出错误，不删。不存在时忽略。不用 withProject，原因见 BotStore.delete */
    async delete(projectId: string, title: string): Promise<void> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) return
        const remove = async (): Promise<void> => {
            const file = await findFile(path.join(projectFolder, FOLDER), title)
            if (file === undefined) return
            const histories = await listHistories(projectFolder)
            const current = await readCurrent(file, title)
            const history = await keep(projectFolder, histories, findHistory(histories, title), current)
            if (await isChangedSince(file, current)) throw new FileChangedError()
            await rm(file, { force: true })
            // 文件已经删了，没记下时间也算删掉：和在 App 外面删的一样，仍然能找回
            await writeHistory(projectFolder, { ...history, deletedAt: Date.now() }).catch((error: unknown) =>
                console.warn('[doc-store] could not note when a doc was deleted:', error),
            )
        }
        await this.projects.exclusive(projectId, () => retryIfChanged(remove))
    }

    /** 一篇文档的历史。文件不在了，但是历史还在的也能读。没有这一篇，或者读不出来时抛出错误 */
    async readHistory(projectId: string, title: string): Promise<DocHistory> {
        const history = await this.projects.withProject(projectId, async (projectFolder) => {
            const file = await findFile(path.join(projectFolder, FOLDER), title)
            const histories = await listHistories(projectFolder)
            const history = findHistory(histories, title)
            if (file === undefined) {
                if (!history) throw new Error('This doc no longer exists.')
                return history
            }
            // 补记不了就抛出错误，不能只给以前的：界面会把其中最新的一版当成现在的样子
            return keep(projectFolder, histories, history, await readCurrent(file, title))
        })
        if (!history) throw new Error('This project no longer exists.')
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
        if (lines === undefined) throw new Error('This project no longer exists.')
        return lines
    }

    /** 把正文换成第 number 版的，标题不变。文档已经删掉的话就是找回，这时标题要没有被占用。写不进去时抛出错误，原来的样子不变 */
    async restore(projectId: string, historyId: string, number: number): Promise<SaveDocResult> {
        const restore = async (projectFolder: string): Promise<SaveDocResult> => {
            const histories = await listHistories(projectFolder)
            const history = histories.find(({ id }) => id === historyId)
            if (!history) return { ok: false, error: 'The history of this doc no longer exists.' }
            const data = await readVersion(projectFolder, history, number)
            if (!data) return { ok: false, error: 'This version no longer exists.' }

            const folder = path.join(projectFolder, FOLDER)
            const title = titleOf(history)
            const target = path.join(folder, nameOf(title))
            let updated: StoredHistory
            let isReady: () => Promise<boolean>
            if (history.deletedAt === undefined && (await findFile(folder, title)) !== undefined) {
                const current = await readCurrent(target, title)
                try {
                    updated = await keep(projectFolder, histories, history, current)
                } catch (error) {
                    console.warn('[doc-store] could not keep the current version of a doc:', error)
                    return {
                        ok: false,
                        error: 'This version could not be restored, because the one it replaces could not be kept in the history first. Check that you can open the .agent-home folder in your home folder, then try again.',
                    }
                }
                if (isSameContent(current.data, data)) return { ok: true, doc: { title, updatedAt: current.savedAt } }
                isReady = async () => !(await isChangedSince(target, current))
            } else {
                // 不检查标题合不合规矩：原来就叫这个名字的，要能放回去
                if (await isTaken(folder, title, undefined)) return { ok: false, error: `Another doc is called “${title}” now. Rename that one first, then restore this one.` }
                await releaseTitle(projectFolder, histories, title, history.id)
                // 先改成没有删掉，再写文件。反过来的话，文件写好了、这一步却失败，它就和以前的历史断开了，下次读到时会另外新建一份
                updated = { ...history, deletedAt: undefined }
                if (history.deletedAt !== undefined) await writeHistory(projectFolder, updated)
                isReady = async () => !(await isTaken(folder, title, undefined))
            }
            try {
                const updatedAt = await replaceFile(target, target, data, isReady)
                await record(projectFolder, updated, { title, data, savedAt: updatedAt, by: 'user', restored: number })
                return { ok: true, doc: { title, updatedAt } }
            } catch (error) {
                // 没有找回来，改回删掉的
                if (history.deletedAt !== undefined) await writeHistory(projectFolder, history).catch(() => {})
                throw error
            }
        }
        const restored = await this.projects.withProject(projectId, (projectFolder) => retryIfChanged(() => restore(projectFolder)))
        return restored ?? { ok: false, error: 'This project no longer exists.' }
    }

    /** 一份历史是哪一篇的，文档改过名或者删掉了也找得到。历史已经彻底删除了时返回 null，读不出来时抛出错误 */
    async find(projectId: string, historyId: string): Promise<FoundDoc | null> {
        const found = await this.projects.withProject(projectId, async (projectFolder): Promise<FoundDoc | null> => {
            const history = await getHistory(projectFolder, historyId)
            return history ? { title: titleOf(history), deleted: isDeleted(history, await readTitles(path.join(projectFolder, FOLDER))) } : null
        })
        if (found === undefined) throw new Error('This project no longer exists.')
        return found
    }

    /** 删掉了、还能找回的文档，最近删的在前；不知道什么时候删的在最后，它们之间按最后一版的时间排。读不出来时抛出错误 */
    async listDeleted(projectId: string): Promise<DeletedDoc[]> {
        const deleted = await this.projects.withProject(projectId, async (projectFolder) => {
            const titles = await readTitles(path.join(projectFolder, FOLDER))
            return (await listHistories(projectFolder)).filter((history) => isDeleted(history, titles))
        })
        if (!deleted) throw new Error('This project no longer exists.')
        const lastSaved = ({ versions }: StoredHistory): number => versions.at(-1)?.savedAt ?? 0
        return deleted
            .sort((a, b) => (b.deletedAt ?? -Infinity) - (a.deletedAt ?? -Infinity) || lastSaved(b) - lastSaved(a))
            .map((history) => ({ ...toDocHistory(history), ...(typeof history.deletedAt === 'number' && { deletedAt: history.deletedAt }) }))
    }

    /** 彻底删除一篇已经删掉的文档，和它的全部版本。文档还在时不删，抛出错误；已经没有了时忽略。不用 withProject，原因见 BotStore.delete */
    async deleteForever(projectId: string, historyId: string): Promise<void> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) return
        await this.projects.exclusive(projectId, async () => {
            const history = await getHistory(projectFolder, historyId)
            if (!history) return
            // 比如同步软件把文件又放回来了。不能悄悄忽略，用户会以为已经删干净了
            if (!isDeleted(history, await readTitles(path.join(projectFolder, FOLDER)))) throw new Error('This doc is still there, so its history cannot be deleted.')
            await removeHistory(projectFolder, historyId)
        })
    }

    /**
     * 文档在哪个文件夹，告诉 agent 用的，可能还没有建。
     * 是完整的真实路径：agent 报告的都是真实路径，不统一的话，步骤里的路径缩短不了。换不成时用原来的，不能因此就不让聊天
     */
    async folderForAgent(projectId: string): Promise<string> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) throw new Error('This project no longer exists.')
        return path.join(await realpath(projectFolder).catch(() => projectFolder), FOLDER)
    }
}

/** 检查一个值是不是 Doc。网页传来的参数类型不可信，主进程用它检查 */
export function isDoc(data: unknown): data is Doc {
    if (typeof data !== 'object' || data === null) return false
    const { title, text } = data as Record<string, unknown>
    return typeof title === 'string' && typeof text === 'string'
}

const FOLDER = 'docs'

/** 按 length 算，一个 emoji 是 2。这样最多 240 字节，加上 .md 不会超过 Linux 上文件名 255 字节的限制 */
const MAX_TITLE_LENGTH = 80

/** Windows 保留的名字，带扩展名也不行，比如 con.md */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

/** 新的标题有什么问题，返回可以直接显示的说明。在所有系统上都这样检查：项目以后可能换电脑 */
function findTitleProblem(title: string): string | undefined {
    if (title === '') return 'Give the doc a title.'
    if (title.length > MAX_TITLE_LENGTH) return `Keep the title within ${MAX_TITLE_LENGTH} characters.`
    if (/[/\\:*?"<>|]/.test(title)) return 'A title cannot contain / \\ : * ? " < > or |.'
    if (title.startsWith('.') || CONTROL_CHARACTERS.test(title) || RESERVED_NAMES.test(title)) return 'This title cannot be used as a file name. Choose another one.'
    return undefined
}

/**
 * 新的标题是不是已经被占用了，own 是这篇自己原来的标题。
 * 和文件夹里所有的东西比，不只是文档：没有列出来的（比如符号链接）一样会被盖掉
 */
async function isTaken(folder: string, title: string, own: string | undefined): Promise<boolean> {
    const ownName = own === undefined ? undefined : nameOf(own)
    return (await readEntries(folder)).some(({ name }) => name !== ownName && toComparable(name) === toComparable(nameOf(title)))
}

/**
 * 比较文件名时用，不分大小写：只有大小写不同的，在 macOS 和 Windows 上是同一个文件。
 * 只转小写不够：macOS 认为 ß 和 ss、µ（Option+M）和希腊字母 μ 也一样，没查出来的话，新建的会盖掉原来的那篇
 */
function toComparable(name: string): string {
    return name.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC')
}

/** docs 文件夹里的所有东西。还没有写过文档时文件夹不存在，是正常的 */
function readEntries(folder: string): Promise<Dirent[]> {
    return readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
        if (isNotFound(error)) return []
        throw error
    })
}

/** 有哪些文档。只认直接放在里面的普通文件：子文件夹和符号链接不算，点开头的是系统或编辑器自己用的 */
async function readTitles(folder: string): Promise<string[]> {
    const titles: string[] = []
    for (const entry of await readEntries(folder)) {
        if (!entry.isFile() || entry.name.startsWith('.') || !entry.name.endsWith('.md')) continue
        if (CONTROL_CHARACTERS.test(entry.name)) console.warn('[doc-store] skipped a file with control characters in its name:', JSON.stringify(entry.name))
        else titles.push(entry.name.slice(0, -'.md'.length))
    }
    return titles
}

/** 按标题找到文件。标题来自网页，直接拼成路径的话，'../..' 会让我们读写或删除别处的文件，所以在文件夹里找名字完全相同的 */
async function findFile(folder: string, title: string): Promise<string | undefined> {
    const found = (await readTitles(folder)).find((item) => item === title)
    return found === undefined ? undefined : path.join(folder, nameOf(found))
}

/** 列出以后刚好被删掉的，返回 undefined */
async function readInfo(folder: string, title: string): Promise<DocInfo | undefined> {
    const updatedAt = await readTime(path.join(folder, nameOf(title))).catch((error: unknown) => {
        if (isNotFound(error)) return undefined
        throw error
    })
    return updatedAt === undefined ? undefined : { title, updatedAt }
}

async function readTime(file: string): Promise<number> {
    return Math.floor((await stat(file)).mtimeMs)
}

/** 文件现在的样子。和历史里最新的一版不同的话，就是在 App 外面改过 */
async function readCurrent(file: string, title: string): Promise<NewVersion> {
    return { title, data: await readFile(file), savedAt: await readTime(file), by: 'outside' }
}

/** 正要动一个文件，发现它又变了，见 retryIfChanged */
class FileChangedError extends Error {
    override message = 'This doc is being changed by another program.'
}

/** 从头再来几次还在变，就不动它了 */
const MAX_ATTEMPTS = 3

/**
 * 从读到文件现在的样子，到真正盖掉或者删掉它，中间要读写历史，有好几毫秒。别的程序正好在这时候写了它的话，写的还没有存进历史。
 * 所以动文件之前要再看一次，变了就抛出 FileChangedError，在这里从头再来：保存会发现在别处改过，删除和恢复会先把新的内容存进历史。
 */
async function retryIfChanged<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await work()
        } catch (error) {
            if (!(error instanceof FileChangedError) || attempt === MAX_ATTEMPTS) throw error
        }
    }
}

/** 文件是不是和刚才读到的不一样了，包括已经没有了 */
async function isChangedSince(file: string, { data }: NewVersion): Promise<boolean> {
    const latest = await readFile(file).catch((error: unknown) => {
        if (isNotFound(error)) return undefined
        throw error
    })
    return latest === undefined || Buffer.compare(latest, data) !== 0
}

/** 没有标成删掉、标题完全相同的历史。它的文档可能还在，也可能在 App 外面删掉了，我们不知道 */
function findNamed(histories: StoredHistory[], title: string): StoredHistory[] {
    return histories.filter((history) => history.deletedAt === undefined && titleOf(history) === title)
}

/**
 * 一篇文档的历史。正常最多一份。history.json 坏过，期间另外建了一份，后来又修好了的话会有两份，
 * 这时用版本多的，另一份由 keep 标成删掉，在 Deleted docs 里还看得到
 */
function findHistory(histories: StoredHistory[], title: string): StoredHistory | undefined {
    return findNamed(histories, title).sort((a, b) => b.versions.length - a.versions.length)[0]
}

/** 把文件现在的样子记进它的历史，返回记好以后的。盖掉、删掉或者改名之前都要先调用，抛出错误的话就不能动那个文件 */
async function keep(projectFolder: string, histories: StoredHistory[], history: StoredHistory | undefined, current: NewVersion): Promise<StoredHistory> {
    const kept = await addVersion(projectFolder, history, current)
    await releaseTitle(projectFolder, histories, current.title, kept.id)
    return kept
}

/**
 * 标题归 own 这一份了，把叫这个名字的别的历史标成已经删掉，不然分不清哪份才是它的。
 * 一般是改名或者找回时遇到的：以前有一篇也叫这个名字，在 App 外面删掉了
 */
async function releaseTitle(projectFolder: string, histories: StoredHistory[], title: string, own: string): Promise<void> {
    for (const history of findNamed(histories, title)) {
        if (history.id !== own) await writeHistory(projectFolder, { ...history, deletedAt: null })
    }
}

/** 把刚写好的文档记进历史，返回记好以后的。记不进去只记日志，返回 undefined：文档已经存好了，不能说没存成，下次读到时会补记 */
async function record(projectFolder: string, known: StoredHistory | undefined, version: NewVersion, merge?: BotAuthor['merge']): Promise<StoredHistory | undefined> {
    try {
        // 新建的也可能有历史：同名的在 App 外面删掉过，算同一篇，接着用
        const history = known ?? findHistory(await listHistories(projectFolder), version.title)
        return await addVersion(projectFolder, history, version, merge?.historyId === history?.id ? merge?.number : undefined)
    } catch (error) {
        console.warn('[doc-store] could not add a saved doc to its history:', error)
        return undefined
    }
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

function toBotResult(result: WriteResult | undefined): BotDocResult {
    if (!result) return { ok: false, error: 'This project no longer exists.' }
    // changed 的说明是写给用户看的。刚读完就变了，再读一次就好
    if (!result.ok) return { ok: false, error: result.changed ? 'This doc is being changed right now. Read the file again, then try again.' : result.error }
    return { ok: true, doc: result.doc, historyId: result.history?.id, version: result.history?.versions.at(-1), replacedAt: result.replacedAt }
}

/** 这份历史的文档是不是已经删掉了，包括在 App 外面删的。titles 是还在的文档 */
function isDeleted(history: StoredHistory, titles: string[]): boolean {
    return history.deletedAt !== undefined || !titles.includes(titleOf(history))
}

/** 给界面的历史，最新的在前 */
function toDocHistory({ id, versions }: StoredHistory): DocHistory {
    return { id, versions: [...versions].reverse() }
}

/**
 * 写一篇文档，返回写完以后文件的修改时间。source 是它现在的文件，新建时和 target 一样。和 writeText 一样先写完临时文件再盖上去，不同的是：
 * - 临时文件的名字不带标题：80 个汉字再加上后缀，会超过 Linux 上文件名 255 字节的限制
 * - 标题变了时先给旧文件改名。不能写好新的再删旧的：只改大小写时，在 macOS 上它们是同一个文件，会把刚写好的删掉
 * @param isReady 都准备好了、动文件之前再看一次，返回 false 就不动，抛出 FileChangedError。越晚看，别的程序能插进来的时间越短
 */
async function replaceFile(source: string, target: string, data: Uint8Array, isReady: () => Promise<boolean>): Promise<number> {
    const folder = path.dirname(target)
    const temporary = path.join(folder, `.${randomUUID()}.tmp`)
    let renamed = false
    await mkdir(folder, { recursive: true, mode: 0o700 })
    try {
        await writeFile(temporary, data, { mode: 0o600 })
        // 改名不会改变修改时间，所以先读好。换上去以后再读的话，读不出来就会说没存成，其实已经存好了
        const updatedAt = await readTime(temporary)
        if (!(await isReady())) throw new FileChangedError()
        if (source !== target) {
            await rename(source, target)
            renamed = true
        }
        await rename(temporary, target)
        return updatedAt
    } catch (error) {
        await rm(temporary, { force: true }).catch(() => {})
        // 名字改了、内容没换上，要改回去。否则用户再保存一次，会说标题已经有了
        if (renamed) await rename(target, source).catch(() => {})
        throw error
    }
}
