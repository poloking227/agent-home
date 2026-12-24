import { formatTime } from './memory.ts'

/** 项目的一篇文档，用户在 App 里写的 Markdown。概念和规则见 docs/PRODUCT.md */
export type Doc = {
    /** 就是去掉 .md 的文件名，同一个项目里不重复，不分大小写 */
    title: string
    /** Markdown 原文，换行都是 \n */
    text: string
}

/** 列表里的一篇，不含正文 */
export type DocInfo = {
    title: string
    /** 文件最后一次修改的时间，毫秒 */
    updatedAt: number
}

/** 保存的结果。成功时 doc 是保存后的样子：标题去掉了首尾的空白 */
export type SaveDocResult =
    | { ok: true; doc: DocInfo }
    /**
     * error 是可以直接显示给用户的说明，比如标题重复了。
     * changed 表示打开以后文件在别处被改过或者删了，这次没有保存，要由用户选留哪一份
     */
    | { ok: false; error: string; changed?: true }

/**
 * 把文档的列表写成文字给 agent 看，一行一篇，比如 "- 2026-12-24 15:30:07.042 Coupon rules.md"。
 * 时间精确到毫秒：内容变没变只能从它看出来，少写一点的话，紧接着又改一次就看不出来了。
 * 按标题排，不按时间：同样的一批文档，写出来的文字要一样，否则会以为变了。
 */
export function formatDocs(docs: DocInfo[]): string {
    return [...docs]
        .sort((a, b) => (a.title < b.title ? -1 : 1))
        .map(({ title, updatedAt }) => `- ${formatTime(updatedAt, true)} ${title}.md`)
        .join('\n')
}
