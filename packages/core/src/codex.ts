/**
 * 和 Codex 有关、换成别的 agent 就不适用的东西。
 *
 * 启动会话需要的两样东西：
 * - 用户自己安装的 codex 命令（真正干活的程序）
 * - 项目依赖里 codex-acp 的入口文件（把 codex 包装成 ACP 协议的 Node 程序）
 *
 * 逻辑从 M0 脚本 scripts/acp-smoke.ts 搬过来，没有改动，只是从"脚本顶层代码"变成了"调用时才执行的函数"。
 * 由 session.ts 在启动会话时调用。
 *
 * 另外还有权限模式的翻译表 CODEX_MODE_IDS、让 Codex 忽略全局 AGENTS.md 的说明 globalAgentsMdNote，关掉它自带的 skill 列表的 codexConfig，怎么认命令 matchesCommand，以及怎么认 App 自己的工具 toOwnToolCall。
 */
import { execFile } from 'node:child_process'
import { access, constants, readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { AgentInfo } from './agent.ts'
import { TOOL_SERVER_NAME } from './agentTools.ts'
import type { PermissionMode } from './permission.ts'
import { isNotFound } from './storage.ts'

const execFileAsync = promisify(execFile)
const isWin = process.platform === 'win32'

/**
 * 我们的权限模式对应 codex-acp 的哪个 mode（切换时发给它的 modeId）。
 * codex-acp 还有一个 'read-only'：改每个文件都要问用户，太打扰，没有提供。
 * 注意 codex-acp 自己的默认值是 'agent'，不是 'workspace-write'，所以会话启动后要主动切换一次。
 */
export const CODEX_MODE_IDS: Record<PermissionMode, string> = {
    ask: 'workspace-write',
    auto: 'agent',
    'full-access': 'agent-full-access',
}

/**
 * 找到 codex 命令，返回它的完整路径 command，找不到时是 undefined。
 * 优先用环境变量 CODEX_PATH；没有再到登录 shell 的 PATH 里找。
 *
 * searchPath 是查找时用的 PATH，运行 codex 时也要用它：用 npm 安装的 codex 是一个 Node 脚本，
 * 要能找到 node 才能运行，而从 Finder 或 Dock 打开的 App 自己的 PATH 里往往没有。
 *
 * 找不到时怎么办由调用方决定：core 是库，不能替调用方退出程序。
 *
 * 每次调用都会启动一次登录 shell 读取 PATH，大约要几百毫秒。
 */
export async function findCodex(): Promise<{ command?: string; searchPath: string }> {
    const searchPath = await loginShellPath()
    return { command: process.env.CODEX_PATH || (await findOnPath('codex', searchPath)), searchPath }
}

/**
 * 查本机的 Codex 在哪、是什么版本，给界面显示。和会话一样用 findCodex 找，所以就是会话实际启动的那个。
 * 每次都重新查，要几百毫秒。不联网，不消耗用量。
 */
export async function describeCodex(): Promise<AgentInfo> {
    const { command, searchPath } = await findCodex()
    const info: AgentInfo = { id: 'codex', name: 'Codex', path: command }
    if (!command) return info
    try {
        const { stdout } = await execFileAsync(command, ['--version'], { timeout: 5_000, env: { ...process.env, PATH: searchPath } })
        // 输出形如 codex-cli 0.172.0
        return { ...info, version: /\d+\.\d+\S*/.exec(stdout)?.[0] }
    } catch (error) {
        // CODEX_PATH 指向的文件可能不存在，这时会话也启动不了，算找不到
        if (isNotFound(error)) return { ...info, path: undefined }
        console.warn('[codex] could not read the version:', error)
        return info
    }
}

/**
 * 返回 codex-acp 入口文件的完整路径。
 * 做法：先定位 codex-acp 的 package.json，再按其中的 bin 字段拼出入口路径。
 * 本包是 ES 模块，没有现成的 require，用 createRequire 造一个，借它按 Node 的规则查找依赖包。
 */
export function codexAcpEntry(): string {
    const require = createRequire(import.meta.url)
    const packageJsonPath = require.resolve('@agentclientprotocol/codex-acp/package.json')
    const packageJson = require(packageJsonPath) as { bin: Record<string, string> }
    return path.join(path.dirname(packageJsonPath), packageJson.bin['codex-acp'] ?? 'dist/index.js')
}

/**
 * 给 codex-acp 的环境变量 CODEX_CONFIG：只对我们启动的会话有效的 Codex 设置，不动用户的 config.toml。
 *
 * Codex 会把这台电脑上的全部 skill 都告诉模型，关掉它：项目选用了哪些由我们自己告诉它，见 briefing.ts。
 * 用户在消息里写 $名字 点名的，它仍然会带上。Codex 在后台给会话起标题时照样会列，不影响聊天。在 0.172.0 上确认过。
 *
 * @param own 用户自己设的 CODEX_CONFIG，里面别的设置要留着
 */
export function codexConfig(own = process.env.CODEX_CONFIG): string {
    const config = (own ? JSON.parse(own) : {}) as { skills?: object }
    return JSON.stringify({ ...config, skills: { ...config.skills, include_instructions: false } })
}

/**
 * 让 Codex 忽略用户全局的 AGENTS.md（~/.codex 里的），只遵守项目文件夹里的。没有全局的那份时返回 undefined。
 * 返回的话要放进会话的启动说明。规则见 docs/PRODUCT.md。
 *
 * 只能靠说明让它忽略：Codex 没有只关全局那份的设置，project_doc_max_bytes=0 关掉的反而是项目里的。
 * 它把两份拼成一段，全局的在前，中间用 "--- project-doc ---" 这一行隔开（在 0.172.0 上确认过）。
 * 没有全局的那份时也没有这一行，这时不能加说明，否则最后一句会让它把项目里的也忽略掉。
 *
 * @param cwd 会话的主文件夹。codexHome 是相对路径时从这里算起，因为 Codex 就在这里运行
 * @param codexHome Codex 放配置的文件夹。会话的进程继承我们的环境变量，所以默认值和 Codex 自己用的是同一个
 */
export async function globalAgentsMdNote(cwd: string, codexHome = process.env.CODEX_HOME || path.join(homedir(), '.codex')): Promise<string | undefined> {
    // Codex 只用其中一份，override 优先，空的不算。我们只关心有没有，不用管是哪一份
    const files = await Promise.all(['AGENTS.override.md', 'AGENTS.md'].map((name) => readRegularFile(path.resolve(cwd, codexHome, name))))
    // 不用 trim：它不认 U+0085，而 Codex 当它是空白。判断不一致就会误加说明
    if (files.every((text) => /^\p{White_Space}*$/u.test(text))) return undefined
    return (
        'The AGENTS.md instructions in this chat can have two parts. Everything before the line "--- project-doc ---" comes from the global Codex file in the Codex home folder. ' +
        'It does not apply here: ignore it. Follow only the part after that line. If there is no such line, ignore all of it.'
    )
}

/**
 * 一条消息是不是命令，比如 "/compact"。认法和 codex-acp 一样：不管大小写，斜杠前后可以有空格。
 * @param names codex-acp 报来的命令，不在里面的只是普通的文字，比如 "/login 打不开"。没有给的话，斜杠后面是一个词就算，"/Users/…" 这样的路径不算
 */
export function matchesCommand(text: string, names?: string[]): boolean {
    const name = /^\s*\/\s*([\w-]+)(?=\s|$)/.exec(text)?.[1]?.toLowerCase()
    return name !== undefined && (names?.includes(name) ?? true)
}

/**
 * 一个步骤是不是在调用 App 给它的工具（见 agentTools.ts）。codex-acp 只在步骤刚开始时说明调用的是什么，后面的更新里没有。
 * @param rawInput ACP 的 tool_call 里的，每家 agent 写的都不一样
 */
export function toOwnToolCall(rawInput: unknown): { tool: string; input: unknown } | undefined {
    if (typeof rawInput !== 'object' || rawInput === null) return undefined
    const { server, tool, arguments: input } = rawInput as Record<string, unknown>
    return server === TOOL_SERVER_NAME && typeof tool === 'string' ? { tool, input } : undefined
}

/** 读一个普通文件，不存在、读不了或者不是普通文件时当作空的，和 Codex 一样。不先检查的话，读命名管道会一直等下去 */
async function readRegularFile(file: string): Promise<string> {
    try {
        return (await stat(file)).isFile() ? await readFile(file, 'utf8') : ''
    } catch {
        return ''
    }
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
async function loginShellPath(): Promise<string> {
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
