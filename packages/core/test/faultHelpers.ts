import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'

/** 让每一次读写依次失败用的小工具，docFaults.test.ts、sharedDocFaults.test.ts 和 memoryFaults.test.ts 共用。文件名不带 .test，所以不会被当成测试运行 */

/** 会改动磁盘的函数，和只读的函数 */
export const WRITES = ['writeFile', 'rename', 'mkdir', 'rm', 'utimes'] as const
export const READS = ['readFile', 'readdir', 'stat', 'lstat', 'realpath'] as const

/**
 * 让 names 里的函数第 failing 次调用时失败。返回换回来的函数，它告诉你一共调用了几次。
 * @param crash 后面的也全部失败，就像 App 在那一刻被强制退出了，连清理都来不及
 */
export function breakDisk(t: TestContext, names: typeof WRITES | typeof READS, failing: number, crash: boolean): () => number {
    let calls = 0
    const mocks = names.map((name) => {
        const original = fs[name] as (...args: unknown[]) => Promise<unknown>
        const broken = async (...args: unknown[]): Promise<unknown> => {
            calls++
            if (calls < failing || (calls > failing && !crash)) return original(...args)
            // 写到一半才失败
            if (name === 'writeFile' && calls === failing) await original(args[0], 'ha')
            throw new Error('The disk is broken.')
        }
        return t.mock.method(fs, name, broken as never)
    })
    syncBuiltinESMExports()
    return () => {
        for (const mocked of mocks) mocked.mock.restore()
        syncBuiltinESMExports()
        return calls
    }
}

/**
 * 从第一步开始，让每一步都失败一次，最后一次什么也不失败。
 * @param attempt 准备好，做一次，返回一共走了几步
 */
export async function failEachStep(attempt: (failing: number) => Promise<number>): Promise<void> {
    let failing = 1
    while ((await attempt(failing)) >= failing) failing++
    assert.ok(failing > 1)
}

/** 做成了没有。没做成的有两种：抛出错误，或者返回 ok: false */
export async function succeeds(work: Promise<unknown>): Promise<boolean> {
    try {
        const result = await work
        return !(typeof result === 'object' && result !== null && 'ok' in result && result.ok === false)
    } catch {
        return false
    }
}
