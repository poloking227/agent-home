import type { Memory, ProjectMemory } from '@agent-home/core'

/**
 * 和团队共享的项目，Memory 和 Docs 页面都分两组：团队的，和自己的。没有共享的项目都是自己的。
 * 分组只是显示，两组的记忆在同一个数组里，混在一起，先后由 core 定。下面说的"第几条"都是在整个数组里数的，在组里数的会写明。
 */
export type Side = 'shared' | 'own'

export function sideOf({ shared }: { shared?: true }): Side {
    return shared ? 'shared' : 'own'
}

export function otherSide(item: { shared?: true }): Side {
    return item.shared ? 'own' : 'shared'
}

/** 正在写、还没保存的一条记忆 */
export type MemoryEdit = {
    /** 改的是第几条。新加的是写的时候的总数 */
    at: number
    /** 这一条原来的文字，新加的没有。列表变了以后靠它找回原来的位置 */
    original?: string
    /** 输入框里现在的文字 */
    text: string
    /** 写在团队的那一组。没有就是自己的 */
    shared?: true
    /** 改的是团队的哪个文件，新加的没有 */
    file?: string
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

/** 开始写新的一条 */
export function newEdit(items: Memory[], side: Side, text = ''): MemoryEdit {
    return { at: items.length, text, ...(side === 'shared' && { shared: true }) }
}

/** 开始改 item，它是第 at 条 */
export function editOf({ text, shared, file }: Memory, at: number): MemoryEdit {
    return { at, original: text, text, ...(shared && { shared, file }) }
}

/**
 * 把写好的一条放进列表，时间换成 now，bot 或者队友写的也变成用户写的。团队的还在原来的文件里。
 * 没有改动时原样返回传入的列表，这样时间不变，也不用保存
 */
export function applyEdit(items: Memory[], edit: MemoryEdit, now: number): Memory[] {
    const text = toOneLine(edit.text)
    if (edit.original === undefined) return [...items, { text, updatedAt: now, ...(edit.shared && { shared: true }) }]
    if (text === edit.original) return items
    return items.map((item, index) => (index === edit.at ? { text, updatedAt: now, ...(item.shared && { shared: true, file: item.file }) } : item))
}

/**
 * 列表变了，找到正在改的那条现在的位置，只在它原来的那一组里找。团队的只认原来的文件：别的文件里可能有一样的文字，那是另一条。
 * 它已经不在了的话，当作新加的一条，写好的文字不能丢。
 */
export function relocate(edit: MemoryEdit, items: Memory[]): MemoryEdit {
    const isSame = (item: Memory | undefined): boolean => item !== undefined && item.text === edit.original && sideOf(item) === sideOf(edit)
    const isSameFile = (item: Memory): boolean => item.file === edit.file && isSame(item)
    const at = edit.file !== undefined ? items.findIndex(isSameFile) : isSame(items[edit.at]) ? edit.at : items.findIndex(isSame)
    const item = items[at]
    return item ? { ...editOf(item, at), text: edit.text } : newEdit(items, sideOf(edit), edit.text)
}

/** 重新读了一次，正在写的那条跟过去。返回 undefined 是不用再写了 */
export function afterLoad(edit: MemoryEdit, { items, sharing, sharedFailed }: ProjectMemory): MemoryEdit | undefined {
    if (!edit.shared || (sharing && !sharedFailed)) return relocate(edit, items)
    // 团队的这次看不到了，还没动过的就不写了
    if (!hasChanges(edit)) return undefined
    // 只是没读出来的先留着，读出来以后接着写；已经不和团队共享的，写好的文字变成自己的一条
    return sharing ? edit : newEdit(items, 'own', edit.text)
}

/**
 * sent 是交给 saveMemory 的，saved 是存好以后的，找到 sent 里的第 at 条在 saved 里是第几条，没有是 -1。
 * 不能直接用原来的序号：团队的新加了一条，文件名是 core 起的，不一定排在最后，两组的先后也由 core 定。
 */
export function findSaved(sent: Memory[], at: number, saved: Memory[]): number {
    const item = sent[at]
    if (!item) return -1
    if (!item.shared) {
        // 自己的那一组，先后和存之前一样
        const rank = rankOf(sent, at)
        return saved.findIndex((other, index) => !other.shared && rankOf(saved, index) === rank)
    }
    const isSame = (other: Memory): boolean => sideOf(other) === 'shared' && other.text === toOneLine(item.text)
    const kept = item.file === undefined ? -1 : saved.findIndex((other) => other.file === item.file && isSame(other))
    if (kept >= 0) return kept
    // 刚加到团队的，文件名是新起的：存之前没有这个文件
    const before = new Set(sent.map(({ file }) => file))
    return saved.findIndex((other) => !before.has(other.file) && isSame(other))
}

/**
 * 正在写的那条存好了，它是 sent 里的第 at 条。保存要等一会儿，期间又打了字的话，接着改刚存好的那一条；
 * 没有的话就写完了，返回 undefined。
 */
export function afterSave(edit: MemoryEdit, sent: Memory[], at: number, saved: Memory[]): MemoryEdit | undefined {
    const index = findSaved(sent, at, saved)
    const item = saved[index]
    const next = item ? { ...editOf(item, index), text: edit.text } : relocate(edit, saved)
    return toOneLine(edit.text) === (item ?? sent[at])?.text ? undefined : next
}

/**
 * 删、挪或者撤销存好了，正在写的那条跟过去。不能只用 relocate：有几条文字一样时，它可能找到别的一条。
 * before 是改之前的列表，sent 是交给 saveMemory 的，saved 是存好以后的。没动过的那些，before 和 sent 里要是同一个对象，靠它对上。
 * moved 是挪到另一边的那条，它在 sent 里是新的对象，所以要写明从第几条变成了第几条。
 */
export function follow(edit: MemoryEdit, before: Memory[], sent: Memory[], saved: Memory[], moved?: { from: number; to: number }): MemoryEdit {
    // 团队的这次没读出来，正在写的是它的一条：不在列表里，先留着不动，见 afterLoad
    if (edit.file !== undefined && !before.some(({ file }) => file === edit.file)) return edit
    const item = before[edit.at]
    if (edit.original === undefined || item?.text !== edit.original || sideOf(item) !== sideOf(edit)) return relocate(edit, saved)
    const at = findSaved(sent, edit.at === moved?.from ? moved.to : sent.indexOf(item), saved)
    const found = saved[at]
    // 它自己被删掉了的话，写好的文字当作新加的
    return found ? { ...editOf(found, at), text: edit.text } : newEdit(saved, sideOf(edit), edit.text)
}

/** 删掉第 at 条 */
export function without(items: Memory[], at: number): Memory[] {
    return items.filter((_, index) => index !== at)
}

/** 第 at 条在它那一组里是第几条 */
export function rankOf(items: Memory[], at: number): number {
    const item = items[at]
    return item ? items.slice(0, at).filter((other) => sideOf(other) === sideOf(item)).length : -1
}

/** 放回它那一组的第 rank 条，撤销删除和挪动时用。用组里的序号，这期间另一组多了或者少了，也放得回原来的位置 */
export function putBack(items: Memory[], item: Memory, rank: number): Memory[] {
    const at = items.findIndex((other, index) => sideOf(other) === sideOf(item) && rankOf(items, index) === rank)
    return at < 0 ? [...items, item] : [...items.slice(0, at), item, ...items.slice(at)]
}

/** 把第 at 条挪到另一边。时间和是哪个 bot 写的不变；变成自己的，文件名和人的名字就没有了 */
export function moveAt(items: Memory[], at: number): Memory[] {
    return items.map((item, index) => {
        if (index !== at) return item
        const { shared, file: _file, person: _person, ...rest } = item
        return shared ? rest : { ...rest, shared: true }
    })
}

/** 找到和 item 完全一样的那条。没有，或者后来又变过，是 -1 */
export function findSame(items: Memory[], item: Memory): number {
    return items.findIndex(({ text, updatedAt, shared, file }) => text === item.text && updatedAt === item.updatedAt && shared === item.shared && file === item.file)
}

/** 谁写的。person 是别人，by 是哪个 bot；都没有就是用户自己写的，返回 undefined */
export function writerOf({ person, by }: Memory): string | undefined {
    return person !== undefined && by !== undefined ? `${person}’s bot ${by}` : (person ?? by)
}

/** 列表里显示的日期，比如 "Dec 24, 2026" */
export function formatDate(ms: number): string {
    return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/** 鼠标停在上面时显示的完整时间，文档的历史里也用它。withSeconds 时精确到秒 */
export function formatDateTime(ms: number, withSeconds = false): string {
    return new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: withSeconds ? '2-digit' : undefined })
}
