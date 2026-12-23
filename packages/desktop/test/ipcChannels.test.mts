import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

/**
 * 频道名在 preload 和主进程里各写一遍，都是字符串，写得不一样时 typecheck 发现不了，要到用的时候才报错。
 * 这里直接在源码里找频道名来比较，不启动 Electron。只管名字，参数和返回值的类型对不对查不出来。
 *
 * 文件名用 .mts：desktop 的 package.json 没有写 "type": "module"，用 .ts 的话 Node 会给出警告。
 */
const src = path.join(import.meta.dirname, '../src')
const preload = readFileSync(path.join(src, 'preload/index.ts'), 'utf8')
const main = readdirSync(path.join(src, 'main'), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => readFileSync(path.join(src, 'main', file), 'utf8'))
    .join('\n')

/** 找出 call(…) 里的频道名。频道名没有直接写成字符串的话找不到，要报错，不能当作没有这个频道 */
function channels(source: string, call: string): string[] {
    const calls = source.split(`${call}(`).slice(1)
    return calls.map((rest) => {
        const name = /^\s*'([^']+)'/.exec(rest)?.[1]
        assert.ok(name, `${call} must be given the channel name as a plain string: ${rest.slice(0, 60)}`)
        return name
    })
}

test('every channel the page calls is handled exactly once', () => {
    const called = channels(preload, 'ipcRenderer.invoke').sort()
    assert.ok(called.length > 0)
    assert.deepEqual(channels(main, 'ipcMain.handle').sort(), called)
})

test('session events are sent and received on the same channel', () => {
    const sent = /SESSION_EVENT_CHANNEL = '([^']+)'/.exec(main)?.[1]
    assert.ok(sent)
    assert.deepEqual(channels(preload, 'ipcRenderer.on'), [sent])
    assert.deepEqual(channels(preload, 'ipcRenderer.removeListener'), [sent])
})
