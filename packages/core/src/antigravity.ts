/**
 * 和 Antigravity（Google 的 agy）有关、换成别的 agent 就不适用的东西，合起来是文件最后的 antigravity。
 * 它自己就会说 ACP（agy acp），不用另外的适配程序。下面写的做法都在 1.6.2 上确认过。
 */
import type { ToolCallUpdate } from '@agentclientprotocol/sdk/unstable'
import { lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentDriver } from './agentDriver.ts'
import { runProgram } from './agentProgram.ts'
import { TOOL_SERVER_NAME } from './agentTools.ts'
import { isInside } from './folders.ts'
import type { AgentModel, ModelChoice } from './model.ts'
import type { PermissionMode } from './permission.ts'
import { isNotFound } from './storage.ts'
import { stepFiles } from './translate.ts'

/** 它把我们的工具叫作 mcp_agent_home_add_memory */
const OWN_TOOL_PREFIX = `mcp_${TOOL_SERVER_NAME}_`

/** 问有哪些模型要联网，正常约 5 秒 */
const MODELS_TIMEOUT_MS = 20_000

/**
 * 文件夹里的这几个目录不能直接改，要问用户：团队的记忆和文档在 .agents 里，只能用 App 的工具改；
 * 其余的改了以后，会在用户不知道的时候运行别的命令，比如 .git 里的 hooks。Codex 的沙箱同样不让改。
 */
const PROTECTED = new Set(['.git', '.agents', '.gemini', '.codex'])

/** 推理强度，从低到高。模型的 id 后面带着它，比如 gemini-4-neon-high */
const EFFORTS: ModelChoice[] = [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'Extra' },
]

/**
 * 看懂 agy models 的输出：一行一个，前面是 id，后面是名字，同一个模型的每种强度各占一行，比如
 * "gemini-4-neon-high	Gemini Neon (High)"。合成一个模型，这样 id 和会话里的一样。不能调强度的只有一行，后面不带强度。
 */
export function parseModels(output: string): AgentModel[] {
    const models = new Map<string, { label: string; efforts: Set<string> }>()
    for (const line of output.split('\n')) {
        const [name = '', label = ''] = line.split('\t').map((part) => part.trim())
        if (!name || !label) continue
        const effort = EFFORTS.find(({ id }) => name.endsWith(`-${id}`))
        const id = effort ? name.slice(0, -`-${effort.id}`.length) : name
        const model = models.get(id) ?? { label: effort ? label.replace(/ \([^()]*\)$/, '') : label, efforts: new Set() }
        if (effort) model.efforts.add(effort.id)
        models.set(id, model)
    }
    return [...models].map(([id, { label, efforts }]) => ({ id, label, efforts: EFFORTS.filter((effort) => efforts.has(effort.id)) }))
}

/**
 * 让它忽略用户全局的说明（~/.gemini 里的），只遵守项目文件夹里的，和 Codex 一样，规则见 docs/PRODUCT.md。没有全局的时返回 undefined。
 * 它没有关掉全局那份的办法，只能靠说明。
 */
export async function globalRulesNote(home = path.join(homedir(), '.gemini')): Promise<string | undefined> {
    const found = await Promise.all(['AGENTS.md', 'GEMINI.md', path.join('config', 'rules')].map((name) => stat(path.join(home, name)).then(() => true, () => false)))
    if (!found.includes(true)) return undefined
    return `Some of your rules come from global files in ${home}, such as AGENTS.md, GEMINI.md and config/rules. They do not apply here: ignore them. Follow only the rule files in the folders you work in.`
}

/** 调用的是不是 App 的工具。参数里它自己加的 toolSummary 之类，读参数时会去掉 */
export function toOwnToolCall({ name, rawInput }: Pick<ToolCallUpdate, 'name' | 'rawInput'>): { tool: string; input: unknown } | undefined {
    return name?.startsWith(OWN_TOOL_PREFIX) ? { tool: name.slice(OWN_TOOL_PREFIX.length), input: rawInput } : undefined
}

/**
 * 它在 default 模式下，改每个文件、运行每条命令都来问。哪些不用问用户，由我们按权限模式决定：
 * - App 的工具都不用问，存了什么会显示在聊天里，可以撤销
 * - Full access 全部同意。它没有这一档，所以由我们来
 * - Ask me 时，改项目文件夹里的文件不用问，见 PROTECTED。命令要问：没有沙箱，不知道它会动到哪里
 * - Auto review 时它自己判断过了，还来问的就是要用户决定的
 */
export async function allowsWithoutAsking(mode: PermissionMode, step: ToolCallUpdate, folders: string[]): Promise<boolean> {
    if (toOwnToolCall(step) || mode === 'full-access') return true
    const files = stepFiles(step)
    if (mode !== 'ask' || step.kind !== 'edit' || files.length === 0) return false
    return (await Promise.all(files.map((file) => isOrdinaryFile(file, folders)))).every(Boolean)
}

/** 是不是项目文件夹里可以直接改的文件，还没有的也算。folders 都是真实路径 */
async function isOrdinaryFile(file: string, folders: string[]): Promise<boolean> {
    const real = path.isAbsolute(file) ? await realTarget(file) : undefined
    const folder = real && folders.find((item) => isInside(real, item))
    // macOS 和 Windows 的文件名不分大小写，.GIT 也是 .git
    return folder !== undefined && folder !== '' && !path.relative(folder, real ?? '').split(path.sep).some((part) => PROTECTED.has(part.toLowerCase()))
}

/** 写一个文件实际会写到哪里：路径上可能有符号链接，指到项目外面。还没有的文件，看它放在哪个文件夹。说不准时返回 undefined */
async function realTarget(file: string): Promise<string | undefined> {
    try {
        return await realpath(file)
    } catch (error) {
        if (!isNotFound(error)) return undefined
    }
    // 链接本身在，指向的东西不在：写下去会在别处建一个文件
    if (await lstat(file).then(() => true, () => false)) return undefined
    const parent = path.dirname(file)
    if (parent === file) return undefined
    const real = await realTarget(parent)
    return real && path.join(real, path.basename(file))
}

export const antigravity: AgentDriver = {
    id: 'antigravity',
    name: 'Antigravity',
    program: { command: 'agy', override: 'AGY_PATH' },
    notFound:
        process.platform === 'win32'
            ? 'Antigravity CLI not found. Install it first: run `irm https://antigravity.google/cli/install.ps1 | iex` in PowerShell.'
            : 'Antigravity CLI not found. Install it first (for example `brew install --cask antigravity-cli` or `curl -fsSL https://antigravity.google/cli/install.sh | bash`).',
    signIn: 'Antigravity needs you to sign in. Run `agy login` in a terminal, then try again.',
    launch: (command, searchPath) => ({ command, args: ['acp'], env: { ...process.env, PATH: searchPath } }),
    startNote: () => globalRulesNote(),
    toolTransport: (capabilities) => (capabilities?.mcpCapabilities?.http ? 'http' : undefined),
    sessionExtras: (instructions, capabilities) => {
        // 它不用 ACP 标准的 systemPrompt，用自己的。eagerMcpServers 让它一开始就看得到我们的工具，不然要先去读一份说明才知道怎么用
        const { systemPrompt } = (capabilities?._meta?.antigravity ?? {}) as { systemPrompt?: { append?: boolean } }
        if (instructions && !systemPrompt?.append) return undefined
        return { _meta: { antigravity: { ...(instructions && { systemPrompt: { append: instructions } }), eagerMcpServers: [TOOL_SERVER_NAME] } } }
    },
    modeIds: { ask: 'default', auto: 'auto', 'full-access': 'default' },
    toOwnToolCall,
    allowsWithoutAsking,
    listsEveryModel: true,
    compactsSilently: true,
    listModels: async ({ command, searchPath }) => {
        const models = parseModels((await runProgram(command, ['models'], searchPath, MODELS_TIMEOUT_MS)).stdout)
        if (models.length === 0) throw new Error('Antigravity listed no models')
        return models
    },
}
