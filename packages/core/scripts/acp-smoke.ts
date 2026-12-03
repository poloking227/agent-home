/**
 * M0: ACP smoke test against Codex.
 *
 * Starts codex-acp over stdio, opens one session, sends one prompt and prints every
 * update the agent streams back. No UI, no Electron: it only proves the protocol path.
 *
 * codex-acp runs the Codex CLI already installed on this machine (found on the login
 * shell PATH and passed as CODEX_PATH). Its bundled Codex binary is never downloaded:
 * see ignoredOptionalDependencies in pnpm-workspace.yaml.
 *
 * Usage (from the repo root):
 *   pnpm --filter @agent-home/core acp:smoke [options] [prompt]
 *
 * Options:
 *   --cwd <dir>               Project directory for the session (default: current directory)
 *   --permission ask|allow|deny
 *                             How to answer permission requests (default: ask)
 *   --log <file>              Also write every received update as JSON lines to <file>
 *
 * Environment:
 *   CODEX_PATH=<file>              Use this Codex executable instead of looking it up on PATH.
 *   INITIAL_AGENT_MODE=read-only   Read by codex-acp; makes Codex ask before writing files,
 *                                  which is the easiest way to exercise permission requests.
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

const DEFAULT_PROMPT = '列出当前目录下的文件，然后用一句话说明这个项目是做什么的。'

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

// --- Find the local Codex ------------------------------------------------------

const execFileAsync = promisify(execFile)
const isWin = process.platform === 'win32'

/** Apps launched from Finder/Dock on macOS don't inherit the shell PATH, so ask the login shell. */
async function loginShellPath(): Promise<string> {
    const current = process.env.PATH ?? ''
    if (isWin) return current
    const marker = '__AGENT_HOME_PATH__'
    try {
        const { stdout } = await execFileAsync(process.env.SHELL || '/bin/zsh', ['-ilc', `echo "${marker}$PATH${marker}"`], {
            timeout: 10_000,
        })
        const found = stdout.split(marker)[1]
        if (found) return `${found}${path.delimiter}${current}`
    } catch {
        // Fall back to the inherited PATH.
    }
    return current
}

async function findOnPath(command: string, searchPath: string): Promise<string | undefined> {
    const exts = isWin ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : ['']
    const projectBin = path.join('node_modules', '.bin')
    for (const dir of searchPath.split(path.delimiter)) {
        // pnpm puts node_modules/.bin first on PATH, and the `codex` shim there belongs to
        // codex-acp's dependency whose binary we deliberately skip. Only look at real installs.
        if (!dir || path.normalize(dir).endsWith(projectBin)) continue
        for (const ext of exts) {
            const candidate = path.join(dir, command + ext)
            try {
                await access(candidate, isWin ? constants.F_OK : constants.X_OK)
                return candidate
            } catch {
                // keep looking
            }
        }
    }
    return undefined
}

async function readCodexVersion(codexPath: string): Promise<string | undefined> {
    try {
        const { stdout } = await execFileAsync(codexPath, ['--version'], { timeout: 10_000, shell: isWin })
        return stdout.match(/\d+\.\d+\.\d+/)?.[0]
    } catch {
        return undefined
    }
}

/** Minimal check for npm caret ranges such as ^0.172.0; unknown range formats count as satisfied. */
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
    process.stderr.write('[m0] 没有找到 Codex CLI。请先安装（例如 `brew install codex` 或 `npm install -g @openai/codex`），或用 CODEX_PATH 指定路径。\n')
    process.exit(1)
}

const require = createRequire(import.meta.url)
const acpPackageJsonPath = require.resolve('@agentclientprotocol/codex-acp/package.json')
const acpPackage = require(acpPackageJsonPath) as {
    version: string
    bin: Record<string, string>
    dependencies: Record<string, string>
}
const acpEntry = path.join(path.dirname(acpPackageJsonPath), acpPackage.bin['codex-acp'] ?? 'dist/index.js')

const codexVersion = await readCodexVersion(codexPath)
const supportedRange = acpPackage.dependencies['@openai/codex'] ?? ''
info(`codex: ${codexPath} (${codexVersion ?? 'unknown version'})`)
if (codexVersion && supportedRange && !satisfiesCaret(codexVersion, supportedRange)) {
    info(`warning: codex-acp ${acpPackage.version} is built for Codex ${supportedRange}; continuing anyway`)
}

// --- Start the agent process -------------------------------------------------

info(`starting codex-acp ${acpPackage.version} (cwd: ${cwd})`)
// codex-acp is a Node program; run it with the current Node (inside Electron this
// will be Electron's own Node), so the user needs neither npx nor a network download.
const child = spawn(process.execPath, [acpEntry], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CODEX_PATH: codexPath },
})

let agentStderr = ''
child.stderr.on('data', (chunk: Buffer) => {
    agentStderr += chunk.toString()
})
child.on('exit', (code, signal) => {
    if (code !== 0 && code !== null) {
        process.stderr.write(`\n[m0] agent exited with code ${code} ${signal ?? ''}\n${agentStderr}`)
    }
})

const stream = ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)

// --- Permission requests --------------------------------------------------------

const counts = new Map<string, number>()
const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)

async function answerPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    bump('permission_request')
    log('permission_request', params)
    const title = params.toolCall.title ?? params.toolCall.toolCallId
    process.stdout.write(`\n${bold('[权限请求]')} ${title}\n`)
    params.options.forEach((o, i) => process.stdout.write(`  ${i + 1}. ${o.name} ${dim(`(${o.kind})`)}\n`))

    let chosen: PermissionOption | undefined
    if (permissionMode === 'ask') {
        const rl = createInterface({ input: process.stdin, output: process.stdout })
        const answer = await rl.question('选择编号（直接回车 = 取消）: ')
        rl.close()
        chosen = params.options[Number(answer) - 1]
    } else {
        const wanted = permissionMode === 'allow' ? 'allow_once' : 'reject_once'
        chosen = params.options.find((o) => o.kind === wanted)
        process.stdout.write(`${dim(`  自动选择: ${chosen?.name ?? '取消'}`)}\n`)
    }

    const response: RequestPermissionResponse = chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } }
    log('permission_response', response)
    return response
}

// --- Rendering session updates ----------------------------------------------------

let lastKind = ''

function render(update: SessionUpdate): void {
    const kind = update.sessionUpdate
    bump(kind)
    log('session_update', update)

    // Separate blocks of different kinds with a newline so streamed text stays readable.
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
            process.stdout.write(`${bold('[工具调用]')} ${update.title} ${dim(`${update.kind ?? ''} ${update.status ?? ''}`)}\n`)
            break
        case 'tool_call_update':
            if (update.status) process.stdout.write(`${dim(`  [工具状态] ${update.toolCallId} → ${update.status}`)}\n`)
            break
        case 'plan':
            process.stdout.write(`${bold('[计划]')}\n`)
            for (const entry of update.entries) process.stdout.write(`  - [${entry.status}] ${entry.content}\n`)
            break
        default:
            process.stdout.write(`${dim(`[${kind}]`)}\n`)
    }
}

// --- Run one prompt turn ------------------------------------------------------------

const app = client({ name: 'agent-home-m0' }).onRequest(methods.client.session.requestPermission, ({ params }) => answerPermission(params))

const startedAt = Date.now()
try {
    await app.connectWith(stream, async (ctx) => {
        const init = await ctx.request(methods.agent.initialize, {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {},
            clientInfo: { name: 'agent-home', version: '0.1.0' },
        })
        log('initialize', init)
        info(`connected: ${init.agentInfo?.name ?? 'unknown'} ${init.agentInfo?.version ?? ''} (protocol v${init.protocolVersion})`)
        info(`auth methods: ${init.authMethods?.map((m) => m.id).join(', ') || 'none'}`)

        const session = await ctx.buildSession(cwd).start()
        log('session_new', session.newSessionResponse)
        info(`session: ${session.sessionId}`)
        if (session.modes) {
            info(`modes: ${session.modes.availableModes.map((m) => m.id).join(', ')} (current: ${session.modes.currentModeId})`)
        }

        process.stdout.write(`\n${bold('你:')} ${promptText}\n\n`)
        void session.prompt(promptText)

        for (;;) {
            const message = await session.nextUpdate()
            if (message.kind === 'stop') {
                log('stop', message.response)
                process.stdout.write(`\n\n${dim(`[m0] turn finished: ${message.stopReason}`)}\n`)
                break
            }
            render(message.update)
        }
        session.dispose()
    })
} catch (error) {
    if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
        process.stderr.write('\n[m0] Codex 需要登录：请先在终端运行 `codex login`，再重试。\n')
    } else {
        process.stderr.write(`\n[m0] failed: ${error instanceof Error ? error.stack : String(error)}\n${agentStderr}`)
    }
    process.exitCode = 1
} finally {
    child.kill()
}

info(`elapsed: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
info(`updates: ${[...counts].map(([k, n]) => `${k}=${n}`).join(', ') || 'none'}`)
if (logFile) info(`raw log: ${logFile}`)
