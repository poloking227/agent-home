import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { AgentInfo } from './agent.ts'
import { isNotFound } from './storage.ts'

/** 在本机找 agent 的程序，各家都一样 */

const execFileAsync = promisify(execFile)
const isWin = process.platform === 'win32'

/** 一个 agent 的程序怎么找 */
export type AgentProgram = {
    /** 命令的名字，比如 codex */
    command: string
    /** 用户可以用这个环境变量指定程序在哪，比如 CODEX_PATH */
    override: string
}

/** searchPath 是查找时用的 PATH，运行时也要用它，见 loginShellPath。command 是完整路径，找不到时没有 */
export type FoundProgram = { command?: string; searchPath: string }

/**
 * 找到 agent 的程序。优先用环境变量指定的，没有再到登录 shell 的 PATH 里找。
 *
 * 运行时要用同一个 searchPath：用 npm 安装的 codex 是一个 Node 脚本，要能找到 node 才能运行，
 * 而从 Finder 或 Dock 打开的 App 自己的 PATH 里往往没有。
 *
 * 找不到时怎么办由调用方决定：core 是库，不能替调用方退出程序。
 *
 * @param searchPath 已经读过 PATH 时给，省得再读一次：每次要启动一个登录 shell，大约几百毫秒
 */
export async function findProgram({ command, override }: AgentProgram, searchPath?: string): Promise<FoundProgram> {
    const directories = searchPath ?? (await loginShellPath())
    return { command: process.env[override] || (await findOnPath(command, directories)), searchPath: directories }
}

/**
 * 查本机的一个 agent 在哪、是什么版本，给界面显示。和会话用同样的办法找，所以就是会话实际启动的那个。
 * 不联网，不消耗用量。
 */
export async function describeProgram(agent: Pick<AgentInfo, 'id' | 'name'>, program: AgentProgram, sharedPath?: string): Promise<AgentInfo> {
    const { command, searchPath } = await findProgram(program, sharedPath)
    const info: AgentInfo = { ...agent, path: command }
    if (!command) return info
    try {
        const { stdout } = await runProgram(command, ['--version'], searchPath, 5_000)
        // 有的只有版本号，有的前面还有名字，比如 codex-cli 0.172.0
        return { ...info, version: /\d+\.\d+\S*/.exec(stdout)?.[0] }
    } catch (error) {
        // 环境变量指向的文件可能不存在，这时会话也启动不了，算找不到
        if (isNotFound(error)) return { ...info, path: undefined }
        console.warn(`[${agent.id}] could not read the version:`, error)
        return info
    }
}

/** 运行一次就结束的命令，返回它的输出。超过 timeout 毫秒就结束它，抛出错误 */
export function runProgram(command: string, args: string[], searchPath: string, timeout: number): Promise<{ stdout: string }> {
    return execFileAsync(command, args, { timeout, env: { ...process.env, PATH: searchPath } })
}

/**
 * 读取登录 shell 里的 PATH（系统查找命令的目录列表）。
 * 原因：macOS 上从 Finder 或 Dock 打开的 App 拿不到终端里配置的 PATH，
 * 比如 Homebrew 的 /opt/homebrew/bin 不在里面，就会找不到 codex。
 * 做法：用 `zsh -ilc` 启动一个"登录 + 交互"的 shell，让它加载用户的配置后把 PATH 打印出来。
 * 前后加上标记字符串，是为了从可能混进来的其他输出（比如 shell 启动时打印的欢迎语）里准确截出 PATH。
 * 标记和 $PATH 要分开传给 printf：连在一起写时，标记开头的下划线会被 shell 当成变量名的一部分，读到的就是空值。
 * Windows 没有这个问题，直接用当前的 PATH。读取失败（超时等）时也退回当前的 PATH。
 */
export async function loginShellPath(): Promise<string> {
    const current = process.env.PATH ?? ''
    if (isWin) return current
    const marker = '__AGENT_HOME_PATH__'
    try {
        const { stdout } = await execFileAsync(process.env.SHELL || '/bin/zsh', ['-ilc', `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`], {
            timeout: 10_000,
        })
        const found = stdout.split(marker)[1]
        if (found) return `${found}${path.delimiter}${current}`
    } catch {
        // 读取失败就算了，用下面的当前 PATH 兜底
    }
    return current
}

/**
 * 在 searchPath 列出的目录里逐个查找 command，返回第一个找到的完整路径；都没有就返回 undefined。
 * Windows 上命令文件带扩展名（codex.cmd、codex.exe），所以要把 PATHEXT 里的每个扩展名都试一遍。
 */
async function findOnPath(command: string, searchPath: string): Promise<string | undefined> {
    const exts = isWin ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : ['']
    const projectBin = path.join('node_modules', '.bin')
    for (const dir of searchPath.split(path.delimiter)) {
        // 跳过 node_modules/.bin：用 pnpm 运行脚本时，pnpm 会把它放在 PATH 最前面，
        // 里面那个 codex 是 codex-acp 依赖带来的空壳（真正的程序被我们禁止下载了），不能用。
        if (!dir || path.normalize(dir).endsWith(projectBin)) continue
        for (const ext of exts) {
            const candidate = path.join(dir, command + ext)
            try {
                await access(candidate, isWin ? constants.F_OK : constants.X_OK)
                return candidate
            } catch {
                // 这个目录里没有，或者没有执行权限，接着找下一个
            }
        }
    }
    return undefined
}
