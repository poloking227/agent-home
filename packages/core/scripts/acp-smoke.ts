/**
 * M0：用 Codex 验证 ACP 这条路能不能走通。
 *
 * 做的事：启动 codex-acp 进程，通过它的标准输入输出（stdio）和它说话；
 * 建一个会话，发一条消息，把 agent 陆续发回来的每条消息打印到终端，然后退出。
 * 没有界面，也不需要 Electron，只用来证明协议本身是通的。
 *
 * 几个角色的关系：
 * - codex：用户自己装在电脑上的 Codex 命令行，真正干活的是它。
 * - codex-acp：项目依赖里的一个 Node 程序，负责把 Codex 包装成 ACP 协议。
 *   它不自带 Codex（pnpm-workspace.yaml 的 ignoredOptionalDependencies 禁止了下载），
 *   而是通过环境变量 CODEX_PATH 找到用户装的那个。
 * - 本脚本：扮演 ACP 的"客户端"，也就是以后 Agent Home 所处的位置。
 *
 * 用法（在仓库根目录执行）：
 *   pnpm --filter @agent-home/core acp:smoke [选项] [要发的消息]
 *
 * 选项：
 *   --cwd <目录>              会话的工作目录，agent 在这里读写文件（默认：当前目录）
 *   --permission ask|allow|deny
 *                             遇到权限请求时怎么回答：ask 在终端里问你，allow 自动允许，deny 自动拒绝（默认：ask）
 *   --log <文件>              把收到的每条消息另存为 JSON，一行一条，方便事后查看原始数据
 *
 * 环境变量：
 *   CODEX_PATH=<文件>              直接指定 codex 的路径，不再到 PATH 里找
 *   INITIAL_AGENT_MODE=read-only   codex-acp 会读取它：只读模式下 Codex 写文件前要先征求同意，
 *                                  想测试权限请求时用它最方便
 */
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { access, constants } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Readable, Writable } from 'node:stream'
import { parseArgs, promisify } from 'node:util'
import {
    client,
    methods,
    ndJsonStream,
    PROTOCOL_VERSION,
    RequestError,
    type PermissionOption,
    type RequestPermissionRequest,
    type RequestPermissionResponse,
    type SessionUpdate,
} from '@agentclientprotocol/sdk'

const DEFAULT_PROMPT = 'List the files in the current directory, then say in one sentence what this project does.'

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        cwd: { type: 'string' },
        permission: { type: 'string', default: 'ask' },
        log: { type: 'string' },
    },
})

const cwd = path.resolve(values.cwd ?? process.cwd())
const permissionMode = values.permission
if (permissionMode !== 'ask' && permissionMode !== 'allow' && permissionMode !== 'deny') {
    throw new Error(`--permission must be ask, allow or deny, got: ${permissionMode}`)
}
const promptText = positionals.join(' ') || DEFAULT_PROMPT
const logFile = values.log ? path.resolve(values.log) : undefined
if (logFile) writeFileSync(logFile, '')

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`
const info = (s: string) => process.stdout.write(`${dim(`[m0] ${s}`)}\n`)

function log(kind: string, payload: unknown): void {
    if (logFile) appendFileSync(logFile, `${JSON.stringify({ t: Date.now(), kind, payload })}\n`)
}

// --- 第 1 部分：找到用户电脑上的 codex 命令 ----------------------------------

const execFileAsync = promisify(execFile)
const isWin = process.platform === 'win32'

/**
 * 读取登录 shell 里的 PATH（系统查找命令的目录列表）。
 * 原因：macOS 上从 Finder 或 Dock 打开的 App 拿不到终端里配置的 PATH，
 * 比如 Homebrew 的 /opt/homebrew/bin 不在里面，就会找不到 codex。
 * 做法：用 `zsh -ilc` 启动一个"登录 + 交互"的 shell，让它加载用户的配置后把 PATH 打印出来。
 * 前后加上标记字符串，是为了从可能混进来的其他输出（比如 shell 启动时打印的欢迎语）里准确截出 PATH。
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
        // 我们只要用户自己安装的那个。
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

/** 运行 `codex --version`，从输出里取出版本号（如 0.172.0）；失败时返回 undefined */
async function readCodexVersion(codexPath: string): Promise<string | undefined> {
    try {
        const { stdout } = await execFileAsync(codexPath, ['--version'], { timeout: 10_000, shell: isWin })
        return stdout.match(/\d+\.\d+\.\d+/)?.[0]
    } catch {
        return undefined
    }
}

/**
 * 简化版的 npm 版本范围检查，只认 ^x.y.z 这种写法，看不懂的写法一律当作满足。
 * ^ 的含义：主版本号是 0 时，要求次版本号相同；否则要求主版本号相同。补丁号都要不低于范围里的。
 * 用来检查用户装的 Codex 是不是 codex-acp 适配的版本，不满足也只是警告，不阻止运行。
 */
function satisfiesCaret(version: string, range: string): boolean {
    const match = range.match(/^\^(\d+)\.(\d+)\.(\d+)$/)
    if (!match) return true
    const [wMajor, wMinor, wPatch] = match.slice(1).map(Number) as [number, number, number]
    const [major, minor, patch] = version.split('.').map(Number) as [number, number, number]
    const atLeast = major !== wMajor ? major > wMajor : minor !== wMinor ? minor > wMinor : patch >= wPatch
    if (wMajor > 0) return major === wMajor && atLeast
    return major === 0 && minor === wMinor && atLeast
}

const codexPath = process.env.CODEX_PATH || (await findOnPath('codex', await loginShellPath()))
if (!codexPath) {
    process.stderr.write('[m0] Codex CLI not found. Install it first (for example `brew install codex` or `npm install -g @openai/codex`), or set CODEX_PATH.\n')
    process.exit(1)
}

// 找到 codex-acp 的入口文件：先定位它的 package.json，再按其中的 bin 字段拼出入口路径。
// 这个项目是 ES 模块，没有现成的 require，用 createRequire 造一个，借用它按 Node 的规则查找依赖包。
const require = createRequire(import.meta.url)
const acpPackageJsonPath = require.resolve('@agentclientprotocol/codex-acp/package.json')
const acpPackage = require(acpPackageJsonPath) as {
    version: string
    bin: Record<string, string>
    dependencies: Record<string, string>
}
const acpEntry = path.join(path.dirname(acpPackageJsonPath), acpPackage.bin['codex-acp'] ?? 'dist/index.js')

// codex-acp 在自己的 dependencies 里写明了适配的 Codex 版本范围，拿来和用户装的版本对比
const codexVersion = await readCodexVersion(codexPath)
const supportedRange = acpPackage.dependencies['@openai/codex'] ?? ''
info(`codex: ${codexPath} (${codexVersion ?? 'unknown version'})`)
if (codexVersion && supportedRange && !satisfiesCaret(codexVersion, supportedRange)) {
    info(`warning: codex-acp ${acpPackage.version} is built for Codex ${supportedRange}; continuing anyway`)
}

// --- 第 2 部分：启动 codex-acp 进程，建立通信 ---------------------------------

info(`starting codex-acp ${acpPackage.version} (cwd: ${cwd})`)
// codex-acp 是个 Node 程序，就用当前正在运行的 Node（process.execPath）来启动它。
// App 里（src/session.ts）也是这样做，但那时 process.execPath 是 Electron 本身，还要加上 ELECTRON_RUN_AS_NODE=1，
// 它才会像普通的 node 一样运行脚本。这样用户不需要另外装 Node，也不需要联网下载。
// stdio 三个都设成 'pipe'：标准输入、输出、错误都接到本进程，我们才能和它收发消息。
// 通过环境变量 CODEX_PATH 告诉 codex-acp 用户的 codex 在哪。
const child = spawn(process.execPath, [acpEntry], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CODEX_PATH: codexPath },
})

// 把 codex-acp 的错误输出攒起来，出错时一起打印，方便排查。
// 注意：ACP 消息走的是标准输出（stdout），这里的标准错误（stderr）只有日志。
let agentStderr = ''
child.stderr.on('data', (chunk: Buffer) => {
    agentStderr += chunk.toString()
})
child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) {
        process.stderr.write(`\n[m0] codex-acp exited unexpectedly with code ${code} ${signal ?? ''}\n${agentStderr}`)
    }
})

// 把子进程的输入输出包装成 ACP SDK 要的"消息流"。
// ACP 的消息格式是每行一个 JSON（ndJson）；Writable.toWeb / Readable.toWeb 把 Node 的流转成 SDK 要求的 Web 标准流。
const stream = ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)

// --- 第 3 部分：回答权限请求 --------------------------------------------------

// 统计每种消息各收到了多少条，结束时打印出来
const counts = new Map<string, number>()
const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)

/**
 * agent 想做某件事（如写文件）之前会发来权限请求，这个函数决定怎么回答。
 * params.options 是 agent 给的几个选项；回答时选中其中一个（selected + optionId），或者取消（cancelled）。
 * 在 agent 收到回答之前，它会一直等着，这一轮对话也就停在这里。
 * --permission 为 ask 时在终端里问用户，否则按 allow / deny 自动选择。
 */
async function answerPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    bump('permission_request')
    log('permission_request', params)
    const title = params.toolCall.title ?? params.toolCall.toolCallId
    process.stdout.write(`\n${bold('[permission request]')} ${title}\n`)
    params.options.forEach((o, i) => process.stdout.write(`  ${i + 1}. ${o.name} ${dim(`(${o.kind})`)}\n`))

    let chosen: PermissionOption | undefined
    if (permissionMode === 'ask') {
        const rl = createInterface({ input: process.stdin, output: process.stdout })
        const answer = await rl.question('Choose a number (Enter = cancel): ')
        rl.close()
        chosen = params.options[Number(answer) - 1]
    } else {
        const wanted = permissionMode === 'allow' ? 'allow_once' : 'reject_once'
        chosen = params.options.find((o) => o.kind === wanted)
        process.stdout.write(`${dim(`  auto-selected: ${chosen?.name ?? 'cancel'}`)}\n`)
    }

    const response: RequestPermissionResponse = chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } }
    log('permission_response', response)
    return response
}

// --- 第 4 部分：把 agent 发来的消息打印到终端 -----------------------------------

/** 上一条消息的种类，用来判断要不要换行 */
let lastKind = ''

/**
 * 打印 agent 发来的一条 SessionUpdate。按 sessionUpdate 字段区分种类：
 * 回复文字、思考文字原样打印（思考用灰色），工具调用、计划打印成一行摘要，其余种类只打印名字。
 */
function render(update: SessionUpdate): void {
    const kind = update.sessionUpdate
    bump(kind)
    log('session_update', update)

    // 文字是一段段流式打印的，不换行；换成别的种类时先换一行，免得和前面的文字粘在一起
    if (kind !== lastKind && (lastKind === 'agent_message_chunk' || lastKind === 'agent_thought_chunk')) {
        process.stdout.write('\n')
    }
    lastKind = kind

    switch (update.sessionUpdate) {
        case 'agent_message_chunk':
            if (update.content.type === 'text') process.stdout.write(update.content.text)
            break
        case 'agent_thought_chunk':
            if (update.content.type === 'text') process.stdout.write(dim(update.content.text))
            break
        case 'tool_call':
            process.stdout.write(`${bold('[tool call]')} ${update.title} ${dim(`${update.kind ?? ''} ${update.status ?? ''}`)}\n`)
            break
        case 'tool_call_update':
            if (update.status) process.stdout.write(`${dim(`  [tool status] ${update.toolCallId} → ${update.status}`)}\n`)
            break
        case 'plan':
            process.stdout.write(`${bold('[plan]')}\n`)
            for (const entry of update.entries) process.stdout.write(`  - [${entry.status}] ${entry.content}\n`)
            break
        default:
            process.stdout.write(`${dim(`[${kind}]`)}\n`)
    }
}

// --- 第 5 部分：连接、建会话、发一条消息、收完回复 -------------------------------

// 创建 ACP 客户端，并登记：agent 发来权限请求时，交给 answerPermission 处理
const app = client({ name: 'agent-home-m0' }).onRequest(methods.client.session.requestPermission, ({ params }) => answerPermission(params))

const startedAt = Date.now()
try {
    // connectWith：建立连接，执行回调，回调结束后连接自动关闭。适合这种只跑一次的脚本。
    // ctx 用来向 agent 发请求。
    await app.connectWith(stream, async (ctx) => {
        // 第一步必须是 initialize：双方交换协议版本和各自的能力
        const init = await ctx.request(methods.agent.initialize, {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {},
            clientInfo: { name: 'agent-home', version: '0.1.0' },
        })
        log('initialize', init)
        info(`connected: ${init.agentInfo?.name ?? 'unknown agent'} ${init.agentInfo?.version ?? ''} (protocol v${init.protocolVersion})`)
        info(`auth methods: ${init.authMethods?.map((m) => m.id).join(', ') || 'none'}`)

        // 新建一个会话（相当于开一个新对话），cwd 是 agent 的工作目录
        const session = await ctx.buildSession(cwd).start()
        log('session_new', session.newSessionResponse)
        info(`session: ${session.sessionId}`)
        if (session.modes) {
            info(`modes: ${session.modes.availableModes.map((m) => m.id).join(', ')} (current: ${session.modes.currentModeId})`)
        }

        process.stdout.write(`\n${bold('You:')} ${promptText}\n\n`)
        // 发出消息。不 await：prompt 要等整轮结束才兑现，而我们要边等边处理中途的消息。
        // void 表示"故意不等它的结果"。这一轮的结束会以 kind === 'stop' 的形式出现在下面的循环里。
        void session.prompt(promptText)

        // 一条条取出 agent 发来的消息，直到这一轮结束（stop）
        for (;;) {
            const message = await session.nextUpdate()
            if (message.kind === 'stop') {
                log('stop', message.response)
                process.stdout.write(`\n\n${dim(`[m0] turn finished: ${message.stopReason}`)}\n`)
                break
            }
            render(message.update)
        }
        // 不再接收这个会话的消息（并不会在 agent 那边删除会话）
        session.dispose()
    })
} catch (error) {
    // Codex 没登录时，agent 会返回"需要认证"的错误，单独给出提示
    if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
        process.stderr.write('\n[m0] Codex needs you to sign in. Run `codex login` in a terminal, then try again.\n')
    } else {
        process.stderr.write(`\n[m0] failed: ${error instanceof Error ? error.stack : String(error)}\n${agentStderr}`)
    }
    process.exitCode = 1
} finally {
    // 不管成功还是失败，最后都要关掉 codex-acp 进程，否则它会一直留在后台
    child.kill()
}

info(`elapsed: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
info(`updates: ${[...counts].map(([k, n]) => `${k}=${n}`).join(', ') || 'none'}`)
if (logFile) info(`raw log: ${logFile}`)
