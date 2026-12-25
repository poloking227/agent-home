import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * 用户在这个文件夹里提交代码时用的名字，团队的记忆里用它写明是谁写的。没有设置、没有装 git 或者太慢时是 undefined。
 * 直接用 App 自己的 PATH 找 git，不像找 codex 那样先读登录 shell 的：git 装在系统的目录里，而且用哪个 git 读到的都一样。
 */
export async function gitUserName(folder: string): Promise<string | undefined> {
    try {
        // 用 -C，不用 cwd：Windows 会先在 cwd 里找程序，仓库里放一个 git.exe 就会被运行
        const { stdout } = await execFileAsync('git', ['-C', folder, 'config', 'user.name'], { cwd: path.dirname(process.execPath), timeout: 3_000, windowsHide: true })
        return stdout.trim() || undefined
    } catch {
        // 没有设置时 git 也是用失败来表示的，不用记日志
        return undefined
    }
}
