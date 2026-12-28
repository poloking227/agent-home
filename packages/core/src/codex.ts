/**
 * 和 Codex 有关、换成别的 agent 就不适用的东西，合起来是文件最后的 codex。
 *
 * 启动会话需要的两样东西：
 * - 用户自己安装的 codex 命令（真正干活的程序）
 * - 项目依赖里 codex-acp 的入口文件（把 codex 包装成 ACP 协议的 Node 程序）
 */
import { readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentDriver, TextRequest } from './agentDriver.ts'
import { TOOL_SERVER_NAME } from './agentTools.ts'
import { runCommand } from './runCommand.ts'

/** 写一小段文字最多等这么久。调用方也会限制，这里是最后的保险 */
const WRITE_LIMIT_MS = 180_000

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
 * 用 codex exec 写一小段文字。--ephemeral 让它不留下聊天记录。
 * 用户的设置照用（比如自己配的模型服务），只关掉用不到的：命令、插件、hooks 和 skill，省一大半用量，也快得多。
 * 参数里不能有空格和引号，见 runCommand。在 0.172.0 上确认过。
 */
async function writeText({ command, searchPath }: { command: string; searchPath: string }, { prompt, fields, modelId, effortId, signal }: TextRequest, folder: string): Promise<string> {
    const schema = { type: 'object', properties: Object.fromEntries(fields.map((name) => [name, { type: 'string' }])), required: fields, additionalProperties: false }
    const env = { ...process.env, PATH: searchPath }
    const [note, servers] = await Promise.all([globalAgentsMdNote(folder), listMcpServers(command, folder, env, signal), writeFile(path.join(folder, 'schema.json'), JSON.stringify(schema))])
    const off = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks'].map((name) => `features.${name}=false`)
    const settings = [...off, ...servers.map((name) => `mcp_servers.${name}.enabled=false`), 'skills.include_instructions=false', 'web_search=disabled', ...(modelId === undefined ? [] : [`model=${modelId}`]), ...(effortId === undefined ? [] : [`model_reasoning_effort=${effortId}`])]
    const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never', ...settings.flatMap((item) => ['-c', item]), '--output-schema', 'schema.json', '--output-last-message', 'answer.json', '-']
    const { code } = await runCommand(command, args, { cwd: folder, env, input: [note, prompt].filter(Boolean).join('\n\n'), signal, timeout: WRITE_LIMIT_MS })
    // 不写它的输出：里面有整段消息，也就是用户的代码，不能记进日志
    if (code !== 0) throw new Error(`codex exec failed with code ${code}`)
    return readFile(path.join(folder, 'answer.json'), 'utf8')
}

/** 用户在 Codex 里设的 MCP 服务，写文字时用不到，要一个个关掉，它没有全部关掉的设置。插件带的不用管，插件已经关了。问不到时当作没有 */
async function listMcpServers(command: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string[]> {
    try {
        const { stdout } = await runCommand(command, ['-c', 'features.plugins=false', '-c', 'features.apps=false', 'mcp', 'list', '--json'], { cwd, env, signal, timeout: 10_000 })
        const names = (JSON.parse(stdout) as { name?: unknown }[]).map(({ name }) => name)
        return names.filter((name) => typeof name === 'string').filter((name) => /^[\w-]+$/.test(name))
    } catch (error) {
        signal.throwIfAborted()
        console.warn('[codex] could not list the MCP servers:', error)
        return []
    }
}

/**
 * Codex 不允许会话中途换模型服务（config.toml 里的 model_provider）：用户换了以后，以前的会话都恢复不了。
 * 不能替用户换回去：那样会把代码发到他已经不用的服务。认的是 0.172.0 的报错，改了措辞就认不出来，用户会看到它的原文。
 */
export function explainGone(details: string): string | undefined {
    const [, before, now] = /Cannot change this thread's model provider from `([^`]+)` to `([^`]+)`/.exec(details) ?? []
    if (!before || !now) return undefined
    return `This chat was started with the model provider \`${before}\`, and Codex now uses \`${now}\`. Codex cannot change the provider of an existing chat. You can still read it here. To continue it, switch Codex back to \`${before}\` and reopen Agent Home.`
}

export const codex: AgentDriver = {
    id: 'codex',
    name: 'Codex',
    program: { command: 'codex', override: 'CODEX_PATH' },
    notFound: 'Codex CLI not found. Install it first (for example `brew install codex` or `npm install -g @openai/codex`).',
    signIn: 'Codex needs you to sign in. Run `codex login` in a terminal, then try again.',
    // codex-acp 是个 Node 程序，用当前正在运行的程序（process.execPath）来启动它，用户不需要另装 Node。
    // 在 Electron 主进程里，process.execPath 是 Electron 本身，直接运行会再打开一个 App；
    // 加上 ELECTRON_RUN_AS_NODE=1，它才会像普通的 node 一样只运行脚本。在普通 Node 里这个变量没有作用。
    launch: (command, searchPath) => ({
        command: process.execPath,
        args: [codexAcpEntry()],
        env: { ...process.env, PATH: searchPath, CODEX_PATH: command, CODEX_CONFIG: codexConfig(), ELECTRON_RUN_AS_NODE: '1' },
    }),
    startNote: (cwd) => globalAgentsMdNote(cwd),
    toolTransport: (capabilities) => (capabilities?.mcpCapabilities?.acp ? 'acp' : undefined),
    sessionExtras: (instructions, capabilities) => {
        if (!instructions) return {}
        return capabilities?.sessionCapabilities?.systemPrompt ? { systemPrompt: { mode: 'append', content: [{ type: 'text', text: instructions }] } } : undefined
    },
    // codex-acp 还有一个 'read-only'：改每个文件都要问用户，太打扰，没有提供。
    // 它自己的默认值是 'agent'，不是 'workspace-write'，所以会话启动后要主动切换一次
    modeIds: { ask: 'workspace-write', auto: 'agent', 'full-access': 'agent-full-access' },
    toOwnToolCall: ({ rawInput }) => toOwnToolCall(rawInput),
    explainGone,
    // CODEX_CONFIG 是给 codex-acp 的，codex exec 不认。用户在里面换过模型服务的话，要用会话来写，不能把代码发到别的服务去
    ...(process.env.CODEX_CONFIG === undefined && { writeText }),
}
