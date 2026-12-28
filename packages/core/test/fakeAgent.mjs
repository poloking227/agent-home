/**
 * 假的 agent，给 session.test.ts 用：通过标准输入输出说 ACP，样子照 agy acp 1.6.2。不联网，什么都不做。
 * 用户的消息就是要它做的事，写成 JSON 的数组：
 *   { permission: {...} }      请求批准这一步，记下得到的回答
 *   { tool: 名字, args: {...} }  通过 HTTP 调用 App 的工具，记下结果
 *   { report: true }           把启动时收到的东西记下来
 *   { later: {...} }           这一轮结束以后才请求批准这一步，回答用下一轮的 { laterAnswer: true } 看
 * 做完以后把记下的写成 JSON，当作回复发出来。
 */
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'

// Windows 上，有程序把一个文件夹当作工作目录时删不掉它：测试收尾时先删临时文件夹，失败后就不会再关会话，一直结束不了
process.chdir(tmpdir())

const SESSION = 'fake-session'
/** 记录还在，但是恢复时内部出错。报错照 codex-acp 的样子 */
const BROKEN = 'broken'
const EFFORTS = { big: ['low', 'high'], small: ['low'] }
const settings = { model: 'big', thought_level: 'high' }
const received = { modes: [] }
let laterAnswer
const waiting = new Map()
let nextId = 1

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const select = (id, options) => ({ id, name: id, category: id, type: 'select', currentValue: settings[id], options: options.map((value) => ({ value, name: value })) })
const configOptions = () => [select('model', Object.keys(EFFORTS)), select('thought_level', EFFORTS[settings.model])]
const ask = (method, params) =>
    new Promise((resolve) => {
        const id = `fake-${nextId++}`
        waiting.set(id, resolve)
        send({ id, method, params })
    })

async function askPermission(toolCall, options = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }]) {
    return (await ask('session/request_permission', { sessionId: SESSION, toolCall: { toolCallId: 't', ...toolCall }, options })).outcome
}

async function callTool(name, args) {
    const [server] = received.start.mcpServers
    const headers = Object.fromEntries(server.headers.map((header) => [header.name, header.value]))
    const response = await fetch(server.url, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    return (await response.json()).result
}

async function run(text) {
    // 命令：什么都不说就做完了，除了让它失败的那个
    if (text === '/compact now') throw new Error('Could not compact')
    if (text.startsWith('/')) return { stopReason: 'end_turn' }
    const log = []
    for (const action of JSON.parse(text)) {
        if (action.permission) log.push(await askPermission(action.permission, action.options))
        if (action.tool) log.push(await callTool(action.tool, action.args))
        if (action.report) log.push(received)
        // 等这一轮的回答先发出去
        if (action.later) laterAnswer = new Promise((resolve) => setTimeout(resolve, 20)).then(() => askPermission(action.later, action.options))
        if (action.laterAnswer) log.push(await laterAnswer)
    }
    send({ method: 'session/update', params: { sessionId: SESSION, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(log) } } } })
    return { stopReason: 'end_turn' }
}

const HANDLERS = {
    initialize: () => ({
        protocolVersion: 1,
        agentCapabilities: {
            sessionCapabilities: { list: {}, resume: {}, additionalDirectories: {} },
            mcpCapabilities: { http: true },
            _meta: process.env.FAKE_NO_PROMPT ? {} : { antigravity: { systemPrompt: { append: true } } },
        },
    }),
    'session/new': (params) => {
        if (process.env.FAKE_SIGNED_OUT) throw { code: -32000, message: 'Authentication required' }
        received.start = params
        return { sessionId: SESSION, configOptions: configOptions() }
    },
    'session/resume': (params) => {
        received.start = params
        if (params.sessionId === BROKEN) throw { code: -32603, message: 'Internal error', data: { details: 'Cannot change this thread\'s model provider from `openai` to `custom` on resume.' } }
        if (params.sessionId !== SESSION) throw { code: -32603, message: 'Failed to read session' }
        return { configOptions: configOptions() }
    },
    'session/list': () => ({ sessions: [SESSION, BROKEN].map((sessionId) => ({ sessionId, cwd: received.start.cwd })) }),
    'session/set_mode': ({ modeId }) => {
        if (!['default', 'auto'].includes(modeId)) throw { code: -32602, message: `Unknown mode: ${modeId}` }
        received.modes.push(modeId)
        return {}
    },
    'session/set_config_option': ({ configId, value }) => {
        settings[configId] = value
        // 和真的一样：换模型以后，强度变成新模型的默认值
        if (configId === 'model') settings.thought_level = EFFORTS[value][0]
        return { configOptions: configOptions() }
    },
    'session/prompt': ({ prompt }) => run(prompt.at(-1).text),
}

createInterface({ input: process.stdin }).on('line', async (line) => {
    const { id, method, params, result } = JSON.parse(line)
    if (method === undefined) return waiting.get(id)?.(result)
    if (id === undefined) return
    try {
        send({ id, result: await HANDLERS[method](params) })
    } catch (error) {
        send({ id, error: error.code ? error : { code: -32603, message: String(error) } })
    }
})
