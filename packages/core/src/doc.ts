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

/** bot 新建或修改一篇文档的结果 */
export type BotDocResult =
    /**
     * version 是它在历史里的那一版。已经写好了，但是没记进历史时没有，下次读到时才补记。
     * replacedAt 是被换掉的那份的修改时间，新建的没有。和 bot 以为的不一样，就是别人刚改过
     */
    | { ok: true; doc: DocInfo; historyId?: string; version?: DocVersion; replacedAt?: number }
    /** error 是告诉 agent 的话 */
    | { ok: false; error: string }

/** 历史的 id 对应的那一篇现在叫什么，是不是已经删掉了 */
export type FoundDoc = { title: string; deleted: boolean }

/** 一篇文档的一个版本，也就是历史里的一次修改 */
export type DocVersion = {
    /** 第几版，从 1 开始，一个接一个 */
    number: number
    /** 什么时候改的，毫秒。在 App 外面改的是文件的修改时间，可能比前一版还早，比如从备份换回了旧文件，所以先后只看 number */
    savedAt: number
    /** user 是用户在 App 里保存的；bot 是 bot 改的，一轮对话里改几次只算一版；outside 是在 App 外面改的，App 后来读到时才补记 */
    by: 'user' | 'bot' | 'outside'
    /** 哪个 bot 改的，是它改的时候的名字。by 是 bot 时才有 */
    bot?: string
    /** bot 自己写的一句说明，代替 summary 显示 */
    note?: string
    /** 那时的标题。和前一版不一样就是改了名 */
    title: string
    /** 和前一版比，加减了几行，第一版和空白比。两版里有一版不是 UTF-8 的文字时没有，比不了 */
    lines?: { added: number; removed: number }
    /** 改动的第一行，可以直接显示，用来认出是哪一次。正文没变，或者只加减了空行时没有 */
    summary?: string
    /** 恢复出来的才有：恢复的是第几版 */
    restored?: number
}

/** 一篇文档的历史 */
export type DocHistory = {
    /**
     * 比较、恢复时用它指明是哪一篇，不用标题：在 App 里删掉以后可以再建同名的，算两篇，各有各的历史。
     * 在 App 外面删掉，又有了同名的，算同一篇，历史接着用
     */
    id: string
    /** 最新的在前，至少有一个 */
    versions: DocVersion[]
}

/** 删掉了、还能找回的一篇。标题是最后一版的 */
export type DeletedDoc = DocHistory & {
    /** 什么时候删的，毫秒。在 App 外面删的没有，不知道是什么时候 */
    deletedAt?: number
}

/** 两个版本之间的一行 */
export type DiffLine = {
    /** 在旧的那一版里是第几行，从 1 开始。加的行没有 */
    before?: number
    /** 在新的那一版里是第几行。减的行没有。before 和 after 都有的是没改的行 */
    after?: number
    /**
     * 这一行的文字，按改没改切成几段，连起来就是整行。
     * 没改的行只有一段，加减的行找不到差不多的另一行时也是，changed 都是 false：整行都算改了，不用再标出词
     */
    parts: { text: string; changed: boolean }[]
}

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
