import type { Memory } from '@agent-home/core'

/** 正在写、还没保存的一条记忆 */
export type MemoryEdit = {
    /** 改的是第几条。新加的是写的时候的总数 */
    at: number
    /** 这一条原来的文字，新加的没有。列表变了以后靠它找回原来的位置 */
    original?: string
    /** 输入框里现在的文字 */
    text: string
}

/** 全部加起来超过这么多个字符时提醒：每次对话都带着，太长会占掉 agent 的上下文。只是提醒，照样能保存。core 的 memory.ts 里有同样的数字，用来提醒 bot */
export const MEMORY_LIMIT = 4_000

export function memoryLength(items: Memory[]): number {
    return items.reduce((sum, { text }) => sum + text.length, 0)
}

/** 记忆是一行文字。粘贴进来的换行换成空格，和 core 保存时做的一样，这里先换是为了和原来的文字比较 */
function toOneLine(text: string): string {
    return text.replace(/\s*[\r\n\u2028\u2029]\s*/g, ' ').trim()
}

/** 有没有改了还没保存的内容，有的话不能换到别的一条去，否则就丢了 */
export function hasChanges(edit: MemoryEdit): boolean {
    return toOneLine(edit.text) !== (edit.original ?? '')
}

export function canSave(edit: MemoryEdit): boolean {
    return toOneLine(edit.text) !== ''
}

/** 把写好的一条放进列表，时间换成 now，bot 写的也变成用户写的。没有改动时原样返回传入的列表，这样时间不变，也不用保存 */
export function applyEdit(items: Memory[], edit: MemoryEdit, now: number): Memory[] {
    const text = toOneLine(edit.text)
    if (edit.original === undefined) return [...items, { text, updatedAt: now }]
    if (text === edit.original) return items
    return items.map((item, index) => (index === edit.at ? { text, updatedAt: now } : item))
}

/**
 * 列表变了（删掉了别的、重新读了文件），找到正在改的那条现在的位置。
 * 它已经不在了的话，当作新加的一条，写好的文字不能丢。
 */
export function relocate(edit: MemoryEdit, items: Memory[]): MemoryEdit {
    if (edit.original !== undefined) {
        const at = items[edit.at]?.text === edit.original ? edit.at : items.findIndex(({ text }) => text === edit.original)
        if (at >= 0) return { ...edit, at }
    }
    return { at: items.length, text: edit.text }
}

/**
 * 正在写的那条存好了，items 是保存后的列表。保存要等一会儿，期间又打了字的话，接着改刚存好的那一条；
 * 没有的话就写完了，返回 undefined。
 */
export function afterSave(edit: MemoryEdit, items: Memory[]): MemoryEdit | undefined {
    const at = edit.original === undefined ? items.length - 1 : edit.at
    const next = { at, original: items[at]?.text, text: edit.text }
    return hasChanges(next) ? next : undefined
}

/** 第 at 条删掉了，正在写的那条跟着往前挪。不能只用 relocate：有几条文字一样时，它可能找到别的一条 */
export function afterRemove(edit: MemoryEdit, at: number, items: Memory[]): MemoryEdit {
    return relocate({ ...edit, at: edit.at > at ? edit.at - 1 : edit.at }, items)
}

/** 第 at 条放回来了，正在写的那条跟着往后挪 */
export function afterInsert(edit: MemoryEdit, at: number, items: Memory[]): MemoryEdit {
    return relocate({ ...edit, at: edit.at >= at ? edit.at + 1 : edit.at }, items)
}

/** 删掉一条，或者撤销时放回去 */
export function without(items: Memory[], at: number): Memory[] {
    return items.filter((_, index) => index !== at)
}

export function insertAt(items: Memory[], at: number, item: Memory): Memory[] {
    return [...items.slice(0, at), item, ...items.slice(at)]
}

/** 列表里显示的日期，比如 "Dec 24, 2026" */
export function formatDate(ms: number): string {
    return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/** 鼠标停在上面时显示的完整时间，文档的历史里也用它。withSeconds 时精确到秒 */
export function formatDateTime(ms: number, withSeconds = false): string {
    return new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: withSeconds ? '2-digit' : undefined })
}
