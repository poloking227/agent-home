/** 项目的一条记忆：用户写的一句事实或约定。概念和规则见 docs/PRODUCT.md */
export type Memory = {
    /** 一行文字，不含换行 */
    text: string
    /** 最后一次修改的时间，毫秒，保存后精确到分钟。手动写进文件、没带时间的没有 */
    updatedAt?: number
}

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
    const { text, updatedAt } = data as Record<string, unknown>
    // 写进文件以后读不回来的时间不行，比如年份超过四位的。用读取时的判断，否则会有读得出来、却存不回去的
    return typeof text === 'string' && (updatedAt === undefined || (typeof updatedAt === 'number' && parseTime(formatTime(updatedAt)) !== undefined))
}

/**
 * 把记忆写成文字，一行一条，比如 "- 2026-12-24 15:30 Amounts are stored in cents."。
 * 文件里和发给 agent 的都是这个格式。时间用本地的，用户直接看文件时也看得懂。
 */
export function formatMemory(items: Memory[]): string {
    return items
        .map(({ text, updatedAt }) => ({ text: text.replace(/\s*[\r\n\u2028\u2029]\s*/g, ' ').trim(), updatedAt }))
        .filter(({ text }) => text !== '')
        .map(({ text, updatedAt }) => (updatedAt === undefined ? `- ${text}` : `- ${formatTime(updatedAt)} ${text}`))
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
            return rest === undefined || updatedAt === undefined ? { text: line } : { text: rest, updatedAt }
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
