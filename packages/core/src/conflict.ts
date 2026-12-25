import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 团队的文件和代码一起合并，两个人改了同一处就会冲突。没解决之前 App 不能动那个文件，teamMemory.ts 和 teamDocs.ts 都要看 */

/** 有没有还没解决的合并冲突的标记。一般是 7 个符号，仓库可以用 .gitattributes 的 conflict-marker-size 改长，开头和结尾一样长 */
export function hasConflict(text: string): boolean {
    /**
     * 前面出现过的开头，各有几个符号。只从头到尾看一遍：每个开头都往后找一次的话，200 KB 全是开头的文件要好几秒，
     * 这期间整个 App 都不动，而仓库可能是从别处克隆来的
     */
    const started = new Set<number>()
    for (const line of text.split('\n')) {
        const [, marker = ''] = /^(<{7,}|>{7,}) /.exec(line) ?? []
        if (marker.startsWith('<')) started.add(marker.length)
        else if (started.has(marker.length)) return true
    }
    return false
}

/**
 * 问 git 这个文件夹里有哪些文件还没有合并完，返回相对于 folder 的名字。
 * 在编辑器里改好了、但是还没有 git add 的也在里面。不在仓库里、没有装 git 或者太慢时，问不到，是 undefined
 */
export async function listUnmerged(folder: string): Promise<string[] | undefined> {
    try {
        // 用 -C，不用 cwd，原因见 gitUserName。fsmonitor 是仓库里可以设置的一个程序，查看文件时 git 会运行它，要关掉
        const args = ['-C', folder, '-c', 'core.fsmonitor=false', 'ls-files', '--unmerged', '-z']
        const { stdout } = await execFileAsync('git', args, { cwd: path.dirname(process.execPath), timeout: 3_000, windowsHide: true })
        // 每个文件有两三行，比如 "100644 <编号> 1\tCoupon rules.md"。用了 -z，名字里的中文和引号都是原样的
        return [...new Set(stdout.split('\0').flatMap((line) => (line === '' ? [] : [line.slice(line.indexOf('\t') + 1)])))]
    } catch {
        return undefined
    }
}
