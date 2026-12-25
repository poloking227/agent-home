import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { hasConflict, listUnmerged } from '../src/conflict.ts'
import { openRepository, setEnv } from './gitHelpers.ts'
import { createWorkspace, putFiles } from './helpers.ts'

/** 用真的 git 建临时的仓库。没有装 git 的电脑上跳过 */

test('only a start and an end of the same length are a conflict', () => {
    const marked = (start: number, end = start): string => `a\n${'<'.repeat(start)} HEAD\none\n${'='.repeat(start)}\ntwo\n${'>'.repeat(end)} main\nb`
    for (const text of [marked(7), marked(7).replaceAll('\n', '\r\n'), marked(12), `<<<<<<<<< HEAD\n${marked(7)}`]) assert.equal(hasConflict(text), true, text)
    for (const text of ['', marked(6), marked(8, 7), '>>>>>>> main\n<<<<<<< HEAD', '<<<<<<<\n>>>>>>>', 'The marks are <<<<<<< HEAD and >>>>>>> main.']) assert.equal(hasConflict(text), false, text)
})

test('a file full of marks does not hold up the app', () => {
    const startedAt = performance.now()
    assert.equal(hasConflict('<<<<<<< HEAD\n'.repeat(40_000)), false)
    // 每个开头都从头往后找一遍的话，要十几秒
    assert.ok(performance.now() - startedAt < 2_000)
})

test('git says which files are not merged yet, until they are added', async (t) => {
    const repository = await openRepository(t)
    if (!repository) return t.skip('git is not installed.')
    const { app, git, commit } = repository
    const docs = path.join(app, '.agents', 'agent-home', 'docs')
    const [first, second] = ['优惠券 "规则".md', 'Plan.md'].map((name) => (process.platform === 'win32' ? name.replaceAll('"', '') : name)) as [string, string]
    await putFiles(docs, { [first]: 'one\n', [second]: 'one\n', 'Same.md': 'same\n' })
    commit('start')
    git('checkout', '-b', 'other')
    await putFiles(docs, { [first]: 'theirs\n', [second]: 'theirs\n' })
    await putFiles(app, { 'code.ts': 'theirs\n' })
    commit('theirs')
    git('checkout', '-')
    await putFiles(docs, { [first]: 'mine\n', [second]: 'mine\n' })
    await putFiles(app, { 'code.ts': 'mine\n' })
    commit('mine')
    assert.deepEqual(await listUnmerged(docs), [])
    assert.throws(() => git('merge', 'other'))

    // 只有这个文件夹里的，名字是原样的
    assert.deepEqual((await listUnmerged(docs))?.sort(), [first, second].sort())
    // 改好了，但是还没有 add 的，仍然会列出来
    await putFiles(docs, { [first]: 'both\n' })
    assert.equal((await listUnmerged(docs))?.length, 2)
    git('add', path.join('.agents', 'agent-home', 'docs', first))
    assert.deepEqual(await listUnmerged(docs), [second])
})

test('a repository cannot make git run a program', { skip: process.platform === 'win32' }, async (t) => {
    const repository = await openRepository(t)
    if (!repository) return t.skip('git is not installed.')
    const { app, root, git, commit } = repository
    await putFiles(app, { 'Rules.md': 'one\n' })
    commit('start')
    const [script, ran] = [path.join(root, 'monitor.sh'), path.join(root, 'ran')]
    await writeFile(script, `#!/bin/sh\ntouch "${ran}"\n`)
    await chmod(script, 0o755)
    git('config', 'core.fsmonitor', script)
    assert.deepEqual(await listUnmerged(app), [])
    assert.equal(existsSync(ran), false)
})

test('without a repository or without git there is no answer', async (t) => {
    const { root } = await createWorkspace(t)
    const folder = path.join(root, 'plain')
    await mkdir(folder)
    // 临时文件夹的上一级也不能碰巧是仓库
    setEnv(t, { GIT_CEILING_DIRECTORIES: root })
    for (const place of [folder, path.join(root, 'gone')]) assert.equal(await listUnmerged(place), undefined)
    setEnv(t, { PATH: path.join(root, 'empty') })
    assert.equal(await listUnmerged(folder), undefined)
})
