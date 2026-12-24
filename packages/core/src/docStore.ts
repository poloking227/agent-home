import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Doc, DocInfo, SaveDocResult } from './doc.ts'
import type { ProjectStore } from './projectStore.ts'
import { isNotFound } from './storage.ts'

/**
 * 文档的保存和读取。每篇一个文件：<项目的文件夹>/docs/<标题>.md。
 * 用户可以直接编辑，也可以自己往里面放文件，所以每次都重新读，不留缓存。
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
            return readText(file)
        })
        if (text === undefined) throw new Error('This project no longer exists.')
        return text
    }

    /**
     * 新建或修改一篇，标题变了文件也跟着改名。写不进去时抛出错误，原来的那篇不变。
     * @param previous 用户改之前看到的，新建时没有。和文件里现在的不一样，说明文件在别处被改过，这时不保存，免得盖掉那边的改动
     */
    async save(projectId: string, doc: Doc, previous?: Doc): Promise<SaveDocResult> {
        // 标题没改就一个字也不动，也不检查：用户自己放进来的文件，名字可能不合规矩，也要能照样保存
        const title = doc.title === previous?.title ? doc.title : doc.title.trim()
        const isNewTitle = title !== previous?.title
        const problem = isNewTitle ? findTitleProblem(title) : undefined
        if (problem) return { ok: false, error: problem }

        const saved = await this.projects.withProject(projectId, async (projectFolder): Promise<SaveDocResult> => {
            const folder = path.join(projectFolder, FOLDER)
            if (isNewTitle && (await isTaken(folder, title, previous?.title))) return { ok: false, error: 'Another doc already has this title.' }

            const target = path.join(folder, nameOf(title))
            const source = previous ? await findFile(folder, previous.title) : target
            if (source === undefined) {
                return { ok: false, changed: true, error: 'This doc was deleted outside Agent Home after you opened it. Saving now creates it again.' }
            }
            if (previous) {
                const current = await readText(source).catch((error: unknown) => {
                    if (isNotUtf8(error)) return undefined
                    throw error
                })
                // 读不出来的不能盖掉，重试也没有用，所以说清楚怎么办
                if (current === undefined) {
                    return { ok: false, error: 'This doc was changed outside Agent Home and is not UTF-8 text any more, so it cannot be saved. Copy your text into a new doc.' }
                }
                // previous 也照读文件的方式处理一遍：网页传来的要是带着 \r，写进去再读出来就不一样了，每次保存都会说在别处改过
                if (current !== toText(Buffer.from(previous.text))) {
                    return { ok: false, changed: true, error: 'This doc was changed outside Agent Home after you opened it. Saving now replaces that version.' }
                }
            }

            await mkdir(folder, { recursive: true, mode: 0o700 })
            await replaceFile(source, target, doc.text)
            return { ok: true, doc: { title, updatedAt: await readTime(target) } }
        })
        return saved ?? { ok: false, error: 'This project no longer exists.' }
    }

    /** 删除一篇，不存在时忽略。不用 withProject，原因见 BotStore.delete */
    async delete(projectId: string, title: string): Promise<void> {
        const projectFolder = this.projects.folderOf(projectId)
        if (!projectFolder) return
        await this.projects.exclusive(projectId, async () => {
            const file = await findFile(path.join(projectFolder, FOLDER), title)
            if (file !== undefined) await rm(file, { force: true })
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
const nameOf = (title: string): string => `${title}.md`

/** 按 length 算，一个 emoji 是 2。这样最多 240 字节，加上 .md 不会超过 Linux 上文件名 255 字节的限制 */
const MAX_TITLE_LENGTH = 80

/** 控制字符（比如换行）和另外两种换行符，会弄乱发给 agent 的列表。还有不成对的半个 emoji，存不进文件名 */
const CONTROL_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u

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

async function readText(file: string): Promise<string> {
    return toText(await readFile(file))
}

/**
 * 把文件的内容变成文字，去掉 BOM。换行都换成 \n：界面的输入框会这样做，不统一的话，没改也会被当成改过。
 * fatal：不是 UTF-8 的要报错，照样读出来是一堆乱码，一保存原来的文字就没了
 */
function toText(data: Uint8Array): string {
    return new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\r\n?/g, '\n')
}

/** 是不是 toText 遇到了不是 UTF-8 的内容 */
function isNotUtf8(error: unknown): boolean {
    return error instanceof TypeError && 'code' in error && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
}

/**
 * 写一篇文档。source 是它现在的文件，新建时和 target 一样。和 writeText 一样先写完临时文件再盖上去，不同的是：
 * - 临时文件的名字不带标题：80 个汉字再加上后缀，会超过 Linux 上文件名 255 字节的限制
 * - 标题变了时先给旧文件改名。不能写好新的再删旧的：只改大小写时，在 macOS 上它们是同一个文件，会把刚写好的删掉
 */
async function replaceFile(source: string, target: string, text: string): Promise<void> {
    const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`)
    let renamed = false
    try {
        await writeFile(temporary, text, { mode: 0o600 })
        if (source !== target) {
            await rename(source, target)
            renamed = true
        }
        await rename(temporary, target)
    } catch (error) {
        await rm(temporary, { force: true }).catch(() => {})
        // 名字改了、内容没换上，要改回去。否则用户再保存一次，会说标题已经有了
        if (renamed) await rename(target, source).catch(() => {})
        throw error
    }
}
