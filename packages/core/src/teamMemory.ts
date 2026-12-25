import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { toText } from './docFile.ts'
import { isInside } from './folders.ts'
import { formatTime, isMemoryFile, isMemoryList, toAuthor, toOneLine, type Memory } from './memory.ts'
import { readValue, splitHead } from './skillFile.ts'
import { isNotFound, writeText } from './storage.ts'

/**
 * 和团队共享的记忆，放在主文件夹的 .agents/agent-home/memory/ 里，跟着代码提交。
 * 每条一个文件：两个分支各加一条时，写在同一个文件里一定会合并冲突，分开就不会。比如 2026-12-25-3fa91c.md：
 *
 *     ---
 *     updated: 2026-12-25T15:30+08:00
 *     by: poloking
 *     bot: Frontend
 *     ---
 *     Amounts are stored in cents.
 *
 * by 是谁写的，用 git 的名字；bot 是他的哪个 bot 写的，自己写的没有。队友可能在别的时区，所以时间带着时区。
 * 也可以手动写，没有开头那几行的整个都是正文。
 */

/** 从主文件夹往下的几级文件夹 */
const LEVELS = ['.agents', 'agent-home', 'memory']

/** 团队的一条 */
export type TeamItem = Memory & { shared: true; file: string }

/** 文件夹里有没有团队的内容，只看有没有能用的文件，不看写了什么。读不出来时也是没有 */
export function hasSharedContent(main: string): Promise<boolean> {
    return hasContent(main).catch(() => false)
}

/**
 * 用户没有选过时，项目算不算和团队共享。和上面不同的是，没有权限打开时算共享，之后会说读不出来：
 * 当成没有共享的话，已有的会话会听说团队的都没有了。别的出错（没有主文件夹、链接指到仓库外面）仍然算没有
 */
export function followsTeam(main: string): Promise<boolean> {
    return hasContent(main).catch((error: unknown) => error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM'))
}

async function hasContent(main: string): Promise<boolean> {
    const { folder, exists } = await locate(main)
    return exists && (await listFiles(folder)).length > 0
}

/** 一个主文件夹里的团队的记忆。这里只管读写文件，能不能改、先做哪一步由 memoryStore.ts 决定 */
export class TeamMemory {
    private readonly main: string
    private readonly you: string | undefined

    /** @param you 用户的 git 名字，没有就不写。不是这个名字写的算队友写的 */
    constructor(main: string, you: string | undefined) {
        this.main = main
        this.you = you === undefined ? undefined : toName(you)
    }

    /** 全部，按文件名排，也就是新建的先后。文件夹读不出来时抛出错误；只是某个文件有问题时，那一条带着 problem */
    async read(): Promise<TeamItem[]> {
        const { folder, exists } = await locate(this.main)
        if (!exists) return []
        const items: TeamItem[] = []
        // 一个一个读：同时打开几百个文件的话，可能超过系统的限制，好的文件也会读不出来
        for (const file of await listFiles(folder)) {
            const item = await this.readItem(folder, file)
            if (item) items.push(item)
        }
        return items
    }

    /** 新写一个文件，返回写好以后读出来的样子。item.file 是放回去时想用的名字，已经有这个文件的话另起一个 */
    async create(item: Memory): Promise<TeamItem> {
        const folder = await this.prepare()
        let file = item.file ?? newName()
        while (await exists(path.join(folder, file))) file = newName()
        return this.write(folder, file, item)
    }

    /** 换掉 item.file 的内容，文件名不变 */
    async replace(item: TeamItem): Promise<TeamItem> {
        return this.write(await this.prepare(), item.file, item)
    }

    /** 已经没有了就忽略 */
    async remove(file: string): Promise<void> {
        const { folder } = await locate(this.main)
        await rm(path.join(folder, file), { force: true })
    }

    private async readItem(folder: string, file: string): Promise<TeamItem | undefined> {
        try {
            return parseItem(file, await readFile(path.join(folder, file)), this.you)
        } catch (error) {
            // 列出来以后刚被删掉，比如正在拉代码
            if (isNotFound(error)) return undefined
            console.warn(`[team-memory] could not read ${file}:`, error)
            return { text: '', shared: true, file, problem: 'unreadable' }
        }
    }

    /** item 里有 person 的，仍然算那个人写的；没有的算用户写的 */
    private async write(folder: string, file: string, item: Memory): Promise<TeamItem> {
        const text = formatItem(item, item.person ?? this.you)
        const stored = parseItem(file, Buffer.from(text), this.you)
        if (!stored || item.problem) throw new Error('This memory cannot be written.')
        await writeText(path.join(folder, file), text, true)
        return stored
    }

    /** 文件夹没有的话建好，返回它的真实路径 */
    private async prepare(): Promise<string> {
        const { folder, exists } = await locate(this.main)
        if (!exists) await mkdir(folder, { recursive: true })
        return folder
    }
}

/** 两条的内容是不是一样，包括时间和是哪个 bot 写的。不看 person：用户改了 git 名字以后，自己写的会变成别人写的 */
export function isSameItem(a: Memory, b: Memory): boolean {
    return a.file === b.file && a.problem === b.problem && formatItem(a) === formatItem(b)
}

/** 按文件名排。不用 localeCompare，每台电脑上的顺序要一样 */
export const byFile = (a: TeamItem, b: TeamItem): number => (a.file < b.file ? -1 : 1)

/**
 * 找到放记忆的文件夹，返回真实路径，可能还不存在。
 * 仓库可能是从别处克隆来的，里面的符号链接可以指向任何地方：真实位置不在主文件夹里的话抛出错误，不能读，更不能写。
 */
async function locate(main: string): Promise<{ folder: string; exists: boolean }> {
    // 相对路径会从 App 运行的地方算起
    if (!path.isAbsolute(main)) throw new Error('The main folder is not a full path.')
    const root = await realpath(main)
    let folder = root
    for (const [index, name] of LEVELS.entries()) {
        const next = path.join(folder, name)
        if (!(await exists(next))) return { folder: path.join(folder, ...LEVELS.slice(index)), exists: false }
        // 指向的地方不存在的链接在这里报错，不能当成还没有
        folder = await realpath(next)
        if (folder !== root && !isInside(folder, root)) throw new Error(`${LEVELS.slice(0, index + 1).join('/')} leads outside the project folder.`)
        // 被一个同名的文件占着。不查的话，Windows 上会当成还没有
        if (!(await stat(folder)).isDirectory()) throw new Error(`${LEVELS.slice(0, index + 1).join('/')} is not a folder.`)
    }
    return { folder, exists: true }
}

/** 用 lstat：指向别处的链接也算有 */
async function exists(file: string): Promise<boolean> {
    try {
        await lstat(file)
        return true
    } catch (error) {
        if (isNotFound(error)) return false
        throw error
    }
}

/** 能用的文件，按名字排。符号链接不算，它可能指向仓库外面 */
async function listFiles(folder: string): Promise<string[]> {
    const entries = await readdir(folder, { withFileTypes: true })
    return entries.filter((entry) => entry.isFile() && isMemoryFile(entry.name)).map((entry) => entry.name).sort()
}

/** 日期在前，按名字排就是新建的先后；后面的随机数让两个人同一天加的不会重名 */
const newName = (): string => `${formatTime(Date.now()).slice(0, 10)}-${randomBytes(3).toString('hex')}.md`

/** 名字里不能有的（见 toAuthor）都去掉，什么都不剩就是没有。写和读都要：文件可能是别人写的 */
function toName(name: string): string | undefined {
    return /[^[\]\s\p{Cc}]/u.test(name) ? toAuthor(name) : undefined
}

function formatItem({ text, updatedAt, by: bot }: Memory, person?: string): string {
    const nameLine = (key: string, name = ''): string[] => {
        const clean = toName(name)
        return clean === undefined ? [] : [`${key}: ${quote(clean)}`]
    }
    const head = [...(updatedAt === undefined ? [] : [`updated: ${formatUpdated(updatedAt)}`]), ...nameLine('by', person), ...nameLine('bot', bot)]
    // 开头一项都没有时也要写两行 ---：正文自己可能就是 ---
    return ['---', ...head, '---', toOneLine(text), ''].join('\n')
}

/** 没有正文的是 undefined */
function parseItem(file: string, data: Uint8Array, you: string | undefined): TeamItem | undefined {
    const text = toText(data)
    if (text === undefined) return { text: '', shared: true, file, problem: 'unreadable' }
    // 开头那几行也可能冲突，所以整个文件都看
    if (hasConflict(text)) return { text: '', shared: true, file, problem: 'conflict' }
    const { head, body } = splitHead(text)
    const line = toOneLine(body)
    if (line === '') return undefined
    const read = (key: string): string | undefined => toName(readValue(head, key) ?? '')
    const updatedAt = parseUpdated(readValue(head, 'updated') ?? '')
    const [person, bot] = [read('by'), read('bot')]
    return {
        text: line,
        ...(updatedAt !== undefined && { updatedAt }),
        ...(bot !== undefined && { by: bot }),
        shared: true,
        file,
        ...(person !== undefined && person !== you && { person }),
    }
}

/** 有没有还没解决的合并冲突。标记一般是 7 个符号，仓库可以用 .gitattributes 的 conflict-marker-size 改长，开头和结尾一样长 */
function hasConflict(text: string): boolean {
    const lines = text.split('\n')
    return lines.some((line, start) => {
        const [, marker] = /^(<{7,}) /.exec(line) ?? []
        return marker !== undefined && lines.some((other, index) => index > start && other.startsWith(`${'>'.repeat(marker.length)} `))
    })
}

/** 不会被看错的直接写，别的加引号，写法和 YAML 一样，见 readValue */
const quote = (value: string): string => (/^[\p{L}\p{N}]([\p{L}\p{N} ._@+-]*[\p{L}\p{N}._@+-])?$/u.test(value) ? value : JSON.stringify(value))

const pad = (value: number): string => String(value).padStart(2, '0')

/** 本地时间，精确到分钟，后面是时区，比如 "2026-12-25T15:30+08:00" */
function formatUpdated(ms: number): string {
    // 一百多年前的时区不是整分钟的
    const offset = Math.round(-new Date(ms).getTimezoneOffset())
    const size = Math.abs(offset)
    return `${new Date(ms + offset * 60_000).toISOString().slice(0, 16)}${offset < 0 ? '-' : '+'}${pad(Math.floor(size / 60))}:${pad(size % 60)}`
}

/** 手动写的可能带着秒、用空格隔开，或者没有时区，这时算本地的。看不懂的，或者不存在的时间是 undefined */
function parseUpdated(text: string): number | undefined {
    const [, date, time, zone = ''] = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:\d{2})?$/i.exec(text) ?? []
    if (date === undefined || time === undefined) return undefined
    const local = `${date}T${time}`
    // 2 月 30 日这样的，Date 会换算成另一天
    const utc = new Date(`${local}Z`)
    if (Number.isNaN(utc.getTime()) || !utc.toISOString().startsWith(local)) return undefined
    const updatedAt = new Date(local + zone.toUpperCase()).getTime()
    // 换成本地时间以后年份可能不是四位了，那样的界面存不回来，见 isMemoryList
    return isMemoryList([{ text: '', updatedAt }]) ? updatedAt : undefined
}
