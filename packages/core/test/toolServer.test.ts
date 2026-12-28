import assert from 'node:assert/strict'
import { Server } from 'node:http'
import { test, type TestContext } from 'node:test'
import type { ToolRequestHandler } from '../src/agentTools.ts'
import { openToolServer } from '../src/toolServer.ts'
import { muteConsole } from './helpers.ts'

type Opened = { post: (body: unknown, headers?: Record<string, string>) => Promise<Response>; asked: string[]; url: string; headers: Record<string, string> }

async function open(t: TestContext): Promise<Opened> {
    const asked: string[] = []
    const handle: ToolRequestHandler = async ({ method }) => {
        asked.push(method)
        return { result: { method } }
    }
    const server = await openToolServer(handle)
    t.after(server.close)
    const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]))
    const post: Opened['post'] = (body, own = headers) => fetch(server.url, { method: 'POST', headers: own, body: typeof body === 'string' ? body : JSON.stringify(body) })
    return { post, asked, url: server.url, headers }
}

test('nobody gets in without the secret', async (t) => {
    const { post, asked, headers } = await open(t)
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    const wrongOnes: Record<string, string>[] = [{}, { Authorization: 'Bearer x' }, { Authorization: `${headers.Authorization}x` }]
    for (const wrong of wrongOnes) assert.equal((await post(call, wrong)).status, 401)
    assert.deepEqual(asked, [])
    assert.equal((await post(call)).status, 200)
})

test('every chat has its own secret', async (t) => {
    const [first, second] = [await open(t), await open(t)]
    assert.equal((await first.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, second.headers)).status, 401)
})

test('it answers the handshake itself and passes the rest on', async (t) => {
    const { post, asked } = await open(t)
    const ask = async (method: string, params?: object): Promise<Record<string, unknown>> => (await post({ jsonrpc: '2.0', id: 7, method, params })).json() as Promise<Record<string, unknown>>
    const started = (await ask('initialize', { protocolVersion: '2025-11-25' })) as { id: number; result: { protocolVersion: string } }
    assert.deepEqual([started.id, started.result.protocolVersion], [7, '2025-11-25'])
    assert.deepEqual((await ask('ping')).result, {})
    // 答应了新协议，就要照它的规矩来
    assert.ok('error' in (await ask('server/discover')))
    assert.deepEqual((await ask('tools/call', { name: 'x' })).result, { method: 'tools/call' })
    assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
    assert.deepEqual(asked, ['tools/call'])
})

test('broken requests are refused', async (t) => {
    const { post, asked, url, headers } = await open(t)
    for (const body of ['', 'not json', '[]', '{"id":1}', 'null']) assert.equal((await post(body)).status, 400, body)
    assert.equal((await fetch(url, { headers })).status, 405)
    // 太大的不等它传完，可能连回答都收不到
    const status = await post('x'.repeat(6_000_000)).then((response) => response.status, () => 413)
    assert.equal(status, 413)
    assert.deepEqual(asked, [])
})

test('errors of the system, however many, do not bring down the app', async (t) => {
    const errors = muteConsole(t, 'error')
    const listen = t.mock.method(Server.prototype, 'listen')
    const { post } = await open(t)
    const server = listen.mock.calls[0]?.this as Server
    // 没有人监听的话，emit 会直接抛出错误
    for (let count = 0; count < 3; count++) server.emit('error', new Error('accept EMFILE'))
    assert.equal(errors(), 3)
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200)
})
