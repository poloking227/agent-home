import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { hasConflict } from './conflict.ts'
import { formatDocs, type DocInfo } from './doc.ts'
import { nameOf, toText } from './docFile.ts'
import { readTimeIfThere, readTitles, toComparable } from './docFolder.ts'
import { isNotFound } from './storage.ts'

/**
 * 和团队共享的文档，放在主文件夹的 .agents/agent-home/docs/ 里，跟着代码提交。就是普通的 Markdown，文件里不加别的东西。
 * 这里只管它们和自己的不一样的地方：修改时间按内容算，可能有合并冲突。怎么保存、删除和挪动见 docStore.ts。
 */
export class TeamDocs {
    private readonly unmergedIn: (folder: string) => Promise<string[] | undefined>
    /** 每个文件见过哪些内容，和第一次见到时文件的修改时间。只在内存里，App 重新打开以后从头记 */
    private readonly times = new Map<string, Map<string, number>>()

    /** @param unmergedIn 见 listUnmerged，文件里有冲突的标记时才问 */
    constructor(unmergedIn: (folder: string) => Promise<string[] | undefined>) {
        this.unmergedIn = unmergedIn
    }

    /** 文件夹里的全部文档，没有排序。文件夹读不出来时抛出错误；有冲突的带着 problem */
    async list(folder: string): Promise<DocInfo[]> {
        let asked: Promise<string[] | undefined> | undefined
        // 几篇都有标记时也只问一次
        const unmerged = (): Promise<string[] | undefined> => (asked ??= this.unmergedIn(folder))
        const docs: DocInfo[] = []
        // 一个一个读，原因见 TeamMemory.read
        for (const title of await readTitles(folder)) {
            const doc = await this.readInfo(folder, title, unmerged)
            if (doc) docs.push(doc)
        }
        return docs
    }

    /**
     * 这份内容的修改时间：第一次见到它时文件的时间，见 DocInfo.updatedAt。
     * 不能直接用文件的：git 切换分支、rebase 会重写文件，内容又回到以前的样子，时间却是新的，会话会多收到一次列表
     */
    timeOf(file: string, data: Uint8Array, fileTime: number): number {
        const known = this.times.get(file)?.get(toKey(data))
        if (known === undefined) this.wrote(file, data, fileTime)
        return known ?? fileTime
    }

    /** App 自己写好了一个文件，以后这份内容的时间就是 updatedAt */
    wrote(file: string, data: Uint8Array, updatedAt: number): void {
        const times = this.times.get(file) ?? new Map<string, number>()
        this.times.set(file, times.set(toKey(data), updatedAt))
    }

    /** 有没有还没解决的合并冲突。正文里可能本来就写着标记当例子，所以还要 git 也说没有合并完；问不到 git 时只看标记 */
    async isConflicted(file: string, data: Uint8Array, unmerged = () => this.unmergedIn(path.dirname(file))): Promise<boolean> {
        // 标记都是英文符号，不用管文件是什么编码
        if (!hasConflict(Buffer.from(data).toString('latin1'))) return false
        const name = toComparable(path.basename(file))
        return (await unmerged())?.some((other) => toComparable(other) === name) ?? true
    }

    /** 列出以后刚好被删掉的，比如正在切换分支，返回 undefined */
    private async readInfo(folder: string, title: string, unmerged: () => Promise<string[] | undefined>): Promise<DocInfo | undefined> {
        const file = path.join(folder, nameOf(title))
        const data = await readFile(file).catch((error: unknown) => {
            // 没有权限打开的照样列出来，点开时再说明，和自己的一样
            if (!isNotFound(error)) console.warn('[team-docs] could not read a doc:', error)
            return undefined
        })
        const fileTime = await readTimeIfThere(file)
        if (fileTime === undefined) return undefined
        if (!data) return { title, shared: true, updatedAt: fileTime }
        const isConflicted = await this.isConflicted(file, data, unmerged)
        return { title, shared: true, updatedAt: this.timeOf(file, data, fileTime), ...(isConflicted && { problem: 'conflict' }) }
    }
}

/** 内容的指纹。算不算一样和 isSameContent 相同：只有换行或 BOM 不同的一样 */
const toKey = (data: Uint8Array): string => createHash('sha256').update(toText(data) ?? data).digest('hex')

/** 共享的项目里，两边的文档各在哪个文件夹，都是真实路径。团队的读不出来时没有 */
export type DocFolders = { own: string; team?: string }

/**
 * 把文档的列表写成文字给 agent 看。没有共享的（没有给 folders）就是 formatDocs；共享的分成两段，写明各在哪个文件夹，
 * agent 自己去那里读。挪到了另一边，或者换了主文件夹，写出来的就不一样，会再告诉它。有冲突的不写：内容还没有定下来
 */
export function formatDocsForAgent(docs: DocInfo[], folders?: DocFolders): string {
    if (!folders) return formatDocs(docs)
    const usable = docs.filter(({ problem }) => problem === undefined)
    const describe = (heading: string, items: DocInfo[]): string[] => (items.length === 0 ? [] : [`${heading}:\n${formatDocs(items)}`])
    return [
        ...(folders.team === undefined ? [] : describe(`Shared with the team, in the folder ${folders.team}`, usable.filter(({ shared }) => shared))),
        ...describe(`Only for this user, in the folder ${folders.own}`, usable.filter(({ shared }) => !shared)),
    ].join('\n\n')
}

/** 列表自己写明了在哪个文件夹没有。没有写的，每一行都是一篇 */
export const namesFolders = (docs: string): boolean => docs !== '' && !docs.startsWith('- ')
