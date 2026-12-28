import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { METHOD_NOT_FOUND, SERVER_INFO, type ToolRequestHandler } from './agentTools.ts'

/**
 * 把 App 的工具用 HTTP 给 agent 用（MCP 的 Streamable HTTP），给不能走 ACP 连接的 agent，比如 Antigravity。
 *
 * 这个端口能改用户的记忆和文档，所以：只监听 127.0.0.1，别的电脑连不上；每个会话一个随机的密码，只通过标准输入告诉 agent，
 * 本机的其他程序和浏览器里的网页不知道；会话关闭时端口一起关掉。
 */
export type ToolServer = {
    url: string
    /** 每个请求都要带的请求头 */
    headers: { name: string; value: string }[]
    close: () => void
}

/** 请求最多这么大。文档的正文在里面，正常远远到不了 */
const MAX_BODY_BYTES = 5_000_000

/** JSON-RPC 规定的错误码：内容不是 JSON，或者不是一个请求 */
const INVALID_REQUEST = -32600

/** 启动时对方会先问版本，我们支持它说的那个：用到的只有列出工具和调用工具，各个版本都一样 */
const DEFAULT_PROTOCOL_VERSION = '2025-11-25'

export async function openToolServer(handle: ToolRequestHandler): Promise<ToolServer> {
    const authorization = `Bearer ${randomBytes(32).toString('base64url')}`
    const server = createServer((request, response) => {
        respond(request, response, authorization, handle).catch((error: unknown) => {
            console.error('[tool-server] request failed:', error)
            if (!response.headersSent) response.writeHead(500)
            response.end()
        })
    })
    await new Promise<void>((resolve, reject) => {
        // 打开以后也要一直监听：系统可能接连报错（比如打开的文件太多），没人监听的 error 事件会让整个主进程崩溃
        server.on('error', (error) => {
            console.error('[tool-server] error:', error)
            reject(error)
        })
        server.listen(0, '127.0.0.1', resolve)
    })
    // 不让它单独拖住整个程序，退不出去
    server.unref()
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
        headers: [{ name: 'Authorization', value: authorization }],
        close: () => {
            server.close()
            // agent 可能还连着，不断开的话端口关不掉
            server.closeAllConnections()
        },
    }
}

async function respond(request: IncomingMessage, response: ServerResponse, authorization: string, handle: ToolRequestHandler): Promise<void> {
    if (!isSame(request.headers.authorization, authorization)) return void response.writeHead(401).end()
    // GET 是让我们主动推消息用的，我们不推
    if (request.method !== 'POST') return void response.writeHead(405, { allow: 'POST' }).end()
    const body = await readBody(request)
    if (body === undefined) return void response.writeHead(413).end()
    const message = parseMessage(body)
    if (!message) return sendJson(response, { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'Invalid request' } }, 400)
    const { id, method, params } = message
    // 没有 id 的是通知，不用回答
    if (id === undefined) return void response.writeHead(202).end()
    sendJson(response, { jsonrpc: '2.0', id, ...(await answer(method, params, handle)) })
}

/** 先处理 HTTP 这种走法才有的几个，其余的和走 ACP 时一样 */
async function answer(method: string, params: Record<string, unknown> | undefined, handle: ToolRequestHandler): ReturnType<ToolRequestHandler> {
    const protocolVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION
    if (method === 'initialize') return { result: { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO } }
    if (method === 'ping') return { result: {} }
    // 新版本的协议先发这个，答应了就要照新版本的规矩来。说没有，它会改用 initialize，agy 1.6.2 上确认过
    if (method === 'server/discover') return { error: { code: METHOD_NOT_FOUND, message: 'Method not found' } }
    return handle({ method, params, protocolVersion })
}

/** 读出请求的内容，太大时返回 undefined */
async function readBody(request: IncomingMessage): Promise<string | undefined> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request as AsyncIterable<Buffer>) {
        size += chunk.length
        if (size > MAX_BODY_BYTES) return undefined
        chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
}

/** 内容来自外面，类型不可信 */
function parseMessage(body: string): { id?: string | number; method: string; params?: Record<string, unknown> } | undefined {
    try {
        const { id, method, params } = JSON.parse(body) as Record<string, unknown>
        if (typeof method !== 'string' || (id !== undefined && typeof id !== 'string' && typeof id !== 'number')) return undefined
        return { id, method, params: typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : undefined }
    } catch {
        return undefined
    }
}

function sendJson(response: ServerResponse, value: unknown, status = 200): void {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
}

/** 比较密码。用时和内容无关，不能靠计时一位一位地试出来 */
function isSame(given: string | undefined, expected: string): boolean {
    const [a, b] = [Buffer.from(given ?? ''), Buffer.from(expected)]
    return a.length === b.length && timingSafeEqual(a, b)
}
