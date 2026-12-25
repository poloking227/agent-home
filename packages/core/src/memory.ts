/** 项目的一条记忆：用户或者 bot 写的一句事实或约定。概念和规则见 docs/PRODUCT.md */
export type Memory = {
    /** 一行文字，不含换行 */
    text: string
    /** 最后一次修改的时间，毫秒，保存后精确到分钟。手动写进文件、没带时间的没有 */
    updatedAt?: number
    /** 哪个 bot 写的，是它写的时候的名字，见 toAuthor。用户写的，或者改过的没有 */
    by?: string
    /** 团队的，放在代码仓库里。没有就是自己的，只在这台电脑上。没有共享的项目都是自己的 */
    shared?: true
    /**
     * 团队的才有，在哪个文件里（只有文件名），每条一个。界面不显示它，但是改和挪的时候要原样带回来，core 靠它认出是哪一条；
     * 新加的没有，由 core 起名字
     */
    file?: string
    /** 团队的，而且是别人写的才有：那个人的名字。by 也有的话，是他的 bot 写的。你写的，或者你的 bot 写的没有 */
    person?: string
    /**
     * 团队的才有，这个文件用不了，text 是空字符串，也不告诉 bot：conflict 是合并代码时冲突了，还没有解决；unreadable 是读不出来，比如不是 UTF-8 的文字。
     * 不能在 App 里改、删或者挪，保存时原样带回来就行
     */
    problem?: 'conflict' | 'unreadable'
}

/** 项目的全部记忆 */
export type ProjectMemory = {
    /** 自己的和团队的都在一起，用 Memory.shared 区分，各自的顺序就是显示的顺序 */
    items: Memory[]
    /** 项目现在有没有和团队共享。没有的话界面不分两组。以这里的为准：Project.shared 是列出项目时的，之后可能刚拉到队友共享的内容 */
    sharing: boolean
    /** 团队的那份读不出来，items 里只有自己的。自己的照样能改 */
    sharedFailed?: true
}

/** bot 对记忆做的一次修改。只有 after 是加了一条，只有 before 是删了一条，都有是改了一条 */
export type MemoryChange = {
    before?: Memory
    after?: Memory
    /** 是自己的那些里的第几条，从 0 开始。撤销删除时放回这里。团队的用 Memory.file 认，不看它 */
    at: number
}

/**
 * 把 bot 存的一条挪到另一边的结果。change 换成挪过以后的，之后撤销和再挪都用它：before 和 after 这时可能不在同一边。
 * error 只用来记日志。changed 表示这一条后来又变了；notSharing 表示项目已经不和团队共享了，不能挪过去。两种都没有动它
 */
export type MoveMemoryResult = { ok: true; change: MemoryChange } | { ok: false; error: string; changed?: true; notSharing?: true }

/** 撤销的结果。error 只用来记日志。changed 表示这一条后来又变了，没有撤销，免得盖掉后来的修改 */
export type UndoMemoryResult = { ok: true } | { ok: false; error: string; changed?: true }

/** 保存的结果。成功时 items 是保存后的样子，界面要换成它：文字会去掉多余的空白，时间会去掉秒 */
export type SaveMemoryResult =
    | { ok: true; items: Memory[] }
    /** error 只用来记日志。changed 表示文件在别处被改过了，这次没有保存，要重新读 */
    | { ok: false; error: string; changed?: true }

/** 检查一个值是不是 Memory 的数组。网页传来的参数类型不可信，主进程用它检查 */
export function isMemoryList(data: unknown): data is Memory[] {
    // Array.from 把数组里的空位变成 undefined，every 会跳过空位，直接用查不出来
    return Array.isArray(data) && Array.from(data).every(isMemory)
}

function isMemory(data: unknown): data is Memory {
    if (typeof data !== 'object' || data === null) return false
    const { text, updatedAt, by, shared, file, person, problem } = data as Record<string, unknown>
    if (shared !== undefined && shared !== true) return false
    // 后面几项只有团队的才有。文件名会拼成路径，所以要是单独一个文件名，不能跑到别处去
    if (shared === undefined && [file, person, problem].some((item) => item !== undefined)) return false
    if (file !== undefined && (typeof file !== 'string' || !isMemoryFile(file))) return false
    if (person !== undefined && (typeof person !== 'string' || toOneLine(person) !== person || person === '')) return false
    if (problem !== undefined && ((problem !== 'conflict' && problem !== 'unreadable') || file === undefined)) return false
    if (by !== undefined && (typeof by !== 'string' || toAuthor(by) !== by)) return false
    // 写进文件以后读不回来的时间不行，比如年份超过四位的。用读取时的判断，否则会有读得出来、却存不回去的
    return typeof text === 'string' && (updatedAt === undefined || (typeof updatedAt === 'number' && parseTime(formatTime(updatedAt)) !== undefined))
}

/** 团队的一条记忆能不能用这个文件名。点开头的是系统和编辑器自己用的，斜杠和冒号会跑到别的文件夹去 */
export function isMemoryFile(name: string): boolean {
    return name.endsWith('.md') && !name.startsWith('.') && !/[/\\:\p{Cc}]/u.test(name)
}

/** 检查一个值是不是 MemoryChange，用处和 isMemoryList 一样。有问题的文件不能动，所以不会出现在里面 */
export function isMemoryChange(data: unknown): data is MemoryChange {
    if (typeof data !== 'object' || data === null) return false
    const { before, after, at } = data as Record<string, unknown>
    return (before !== undefined || after !== undefined) && [before, after].every((item) => item === undefined || (isMemory(item) && item.problem === undefined)) && Number.isInteger(at) && (at as number) >= 0
}

/** 全部加起来超过这么多个字符时提醒 bot。界面上也提醒用户，那里的数字在 ui 的 memoryEdit.ts，两边要一样 */
export const MEMORY_LIMIT = 4_000

/** bot 写的，时间后面有 [bot: 名字]。不能只写名字：用户以前写的 "[API] …" 会被当成一个叫 API 的 bot 写的 */
const AUTHOR = /^\[bot: ([^[\]]+)\]\s+(.+)$/

/** 用户写的不标。只有正文自己长得像上面那样时，前面才多写一个 [user]，免得认错；读的时候去掉它 */
const ESCAPED = /^\[user\] ((?:\[user\] )*\[bot: [^[\]]+\]\s.+)$/

/** 把 bot 的名字变成能写进方括号里的，读出来还是它 */
export function toAuthor(name: string): string {
    return name.replace(/[[\]\s\p{Cc}]+/gu, ' ').trim() || 'Bot'
}

/** 一条记忆只有一行，换行变成空格，去掉首尾的空白 */
export function toOneLine(text: string): string {
    return text.replace(/\s*[\r\n\u2028\u2029]\s*/g, ' ').trim()
}

/**
 * 把记忆写成文字，一行一条，比如 "- 2026-12-24 15:30 Amounts are stored in cents."，
 * bot 写的在时间后面多一个名字："- 2026-12-24 15:30 [bot: Reviewer] Use pnpm."。
 * 文件里和发给 agent 的都是这个格式。时间用本地的，用户直接看文件时也看得懂。
 */
export function formatMemory(items: Memory[]): string {
    return items
        .map((item) => ({ ...item, text: toOneLine(item.text) }))
        .filter(({ text }) => text !== '')
        .map(({ text, updatedAt, by }) => {
            // 没有时间的是手动写进文件的，方括号不会当成作者，也就不用标
            if (updatedAt === undefined) return `- ${text}`
            const mark = by !== undefined ? `[bot: ${by}] ` : AUTHOR.test(text) || ESCAPED.test(text) ? '[user] ' : ''
            return `- ${formatTime(updatedAt)} ${mark}${text}`
        })
        .join('\n')
}

/** formatMemory 反过来。用户可能直接编辑文件，所以每个不是空的行都算一条，没有 "- " 和时间也可以 */
export function parseMemory(text: string): Memory[] {
    return text
        .split(/[\r\n\u2028\u2029]+/)
        .map((line) => line.trim().replace(/^[-*]\s+/, ''))
        .filter((line) => line !== '' && line !== '-' && line !== '*')
        .map((line) => {
            const [, time, rest] = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s+(.+)$/.exec(line) ?? []
            const updatedAt = time === undefined ? undefined : parseTime(time)
            if (rest === undefined || updatedAt === undefined) return { text: line }
            const [, by, text] = AUTHOR.exec(rest) ?? []
            if (by === undefined || text === undefined) return { text: ESCAPED.exec(rest)?.[1] ?? rest, updatedAt }
            return { text, updatedAt, by: toAuthor(by) }
        })
}

const pad = (value: number, length = 2): string => String(value).padStart(length, '0')

/** 本地时间，精确到分钟，比如 "2026-12-24 15:30"。exact 时精确到毫秒，后面多出 ":07.042" */
export function formatTime(ms: number, exact = false): string {
    const date = new Date(ms)
    return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}${exact ? `:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}` : ''}`
}

/** 不存在的时间（比如 2 月 30 日）返回 undefined，否则 Date 会把它换算成另一天 */
function parseTime(time: string): number | undefined {
    const ms = new Date(time.replace(' ', 'T')).getTime()
    return Number.isNaN(ms) || formatTime(ms) !== time ? undefined : ms
}
