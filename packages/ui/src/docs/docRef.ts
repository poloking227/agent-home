import type { DocInfo, DocRef } from '@agent-home/core'

/** 只留下指明是哪一篇的部分，去掉正文、日期这些 */
export function refOf({ title, shared }: DocRef): DocRef {
    return { title, ...(shared && { shared }) }
}

/**
 * 每一篇一个键，两边有同名的也分得清。自己的就是标题；团队的前面多一段 shared/，不会和自己的撞上：标题就是文件名，里面不可能有 /。
 */
export function keyOf({ title, shared }: DocRef): string {
    return shared ? `shared/${title}` : title
}

export function isSameDoc(a: DocRef, b: DocRef): boolean {
    return keyOf(a) === keyOf(b)
}

/** 一篇还在原来的那一边，后来也没有改过。docs 是新读到的 */
export function isAsItWas(doc: DocInfo, docs: DocInfo[]): boolean {
    return docs.some((other) => isSameDoc(other, doc) && other.updatedAt === doc.updatedAt)
}

/** 是不是自己的一篇，正好和团队的某一篇重名。在 App 里写不出来，是队友的刚好拉下来了 */
export function hasSharedTwin(doc: DocRef, docs: DocRef[]): boolean {
    return !doc.shared && docs.some((other) => other.shared && toComparable(other.title) === toComparable(doc.title))
}

/** 团队的一篇正在合并冲突，要在编辑器里解决，所以写出是哪个文件 */
export function describeConflict(title: string): string {
    return `.agents/agent-home/docs/${title}.md has a merge conflict. Bots do not get this doc until you resolve it.`
}

/** 比较标题时用，不分大小写。怎样算重名由 core 定，要和它的 docFolder.ts 里的 toComparable 一致 */
function toComparable(title: string): string {
    return title.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC')
}
