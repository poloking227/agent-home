import assert from 'node:assert/strict'
import { cpSync, existsSync } from 'node:fs'
import fs, { readdir, readFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { DocHistory } from '../src/doc.ts'
import { DocStore } from '../src/docStore.ts'
import { ProjectStore } from '../src/projectStore.ts'
import { readDocs, removeOutside, save, showDeleted } from './docHelpers.ts'
import { muteConsole, openProject, putFiles, type DocWorkspace } from './helpers.ts'

/**
 * 文档和它的历史，不管在哪一步出错都不能丢东西：让每一种操作的每一次读写依次失败，再看原来的内容是不是都还找得到。
 * 步数很多，要跑好几秒，所以单独一个文件，和 docHistory.test.ts 同时跑。
 */

/** 会改动磁盘的函数，和只读的函数 */
const WRITES = ['writeFile', 'rename', 'mkdir', 'rm'] as const
const READS = ['readFile', 'readdir', 'stat'] as const

/**
 * 让 names 里的函数第 failing 次调用时失败。返回换回来的函数，它告诉你一共调用了几次。
 * @param crash 后面的也全部失败，就像 App 在那一刻被强制退出了，连清理都来不及
 */
function breakDisk(t: TestContext, names: typeof WRITES | typeof READS, failing: number, crash: boolean): () => number {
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

/** 下面这些测试开始时的样子：Plan 在 App 外面改过，还没有发现；Old 有两篇，一篇在 App 里删的，一篇在外面删的；Gone 是在外面删的 */
type Prepared = DocWorkspace & { plan: string; old: string; gone: string }
const DOCS_BEFORE = { Plan: 'plan, changed outside' }
const TEXTS_BEFORE = ['plan', 'plan, changed outside', 'old 1', 'old 2', 'another old', 'gone']

/** 准备一次要存好几遍，所以只准备一次。每调用一次返回的函数，就得到新的一份 */
async function prepareCopies(t: TestContext): Promise<() => Promise<Prepared>> {
    const opened = await openProject(t)
    const { store, projectId } = opened
    const idOf = async (title: string): Promise<string> => (await store.readHistory(projectId, title)).id
    await save(opened, 'Old', 'old 1')
    await save(opened, 'Old', 'old 2')
    const old = await idOf('Old')
    await store.delete(projectId, 'Old')
    await save(opened, 'Old', 'another old')
    await removeOutside(opened, 'Old')
    await save(opened, 'Gone', 'gone')
    const gone = await idOf('Gone')
    await removeOutside(opened, 'Gone')
    await save(opened, 'Plan', 'plan')
    const plan = await idOf('Plan')
    await putFiles(opened.folder, { 'Plan.md': DOCS_BEFORE.Plan })

    let count = 0
    return async () => {
        const dataDir = path.join(opened.root, `copy-${++count}`)
        // 每一步都要复制一份，加起来几百次。fs/promises 的 cp 慢四五倍
        cpSync(opened.dataDir, dataDir, { recursive: true })
        const projects = new ProjectStore(dataDir)
        const projectFolder = path.join(dataDir, 'projects', projectId)
        return {
            ...opened,
            dataDir,
            projects,
            store: new DocStore(projects),
            folder: path.join(projectFolder, 'docs'),
            historyFolder: path.join(projectFolder, 'doc-history'),
            plan,
            old,
            gone,
        }
    }
}

const BOT = { bot: 'Frontend', note: 'Kept it right' }
const PLAN = { title: 'Plan', text: DOCS_BEFORE.Plan }
/** 每一种操作，和做成以后有哪些文档 */
const ACTIONS: Record<string, { run: (prepared: Prepared) => Promise<unknown>; docs: Record<string, string> }> = {
    'saving a doc': { run: ({ store, projectId }) => store.save(projectId, { title: 'Plan', text: 'mine' }, PLAN), docs: { Plan: 'mine' } },
    'renaming a doc': { run: ({ store, projectId }) => store.save(projectId, { title: 'New plan', text: 'mine' }, PLAN), docs: { 'New plan': 'mine' } },
    'giving a doc the title of one deleted outside': { run: ({ store, projectId }) => store.save(projectId, { title: 'Gone', text: 'mine' }, PLAN), docs: { Gone: 'mine' } },
    'changing the case of a title': { run: ({ store, projectId }) => store.save(projectId, { title: 'PLAN', text: 'mine' }, PLAN), docs: { PLAN: 'mine' } },
    'creating a doc': { run: ({ store, projectId }) => store.save(projectId, { title: 'New', text: 'mine' }), docs: { ...DOCS_BEFORE, New: 'mine' } },
    'creating a doc that was deleted outside': { run: ({ store, projectId }) => store.save(projectId, { title: 'Gone', text: 'mine' }), docs: { ...DOCS_BEFORE, Gone: 'mine' } },
    'deleting a doc': { run: ({ store, projectId }) => store.delete(projectId, 'Plan'), docs: {} },
    'a bot creates a doc': { run: ({ store, projectId }) => store.create(projectId, { title: 'New', text: 'mine' }, BOT), docs: { ...DOCS_BEFORE, New: 'mine' } },
    'a bot changes a doc': { run: ({ store, projectId }) => store.edit(projectId, 'Plan', DOCS_BEFORE.Plan, 'mine', BOT), docs: { Plan: 'mine' } },
    'reading a doc': { run: ({ store, projectId }) => store.read(projectId, 'Plan'), docs: DOCS_BEFORE },
    'reading a history': { run: ({ store, projectId }) => store.readHistory(projectId, 'Plan'), docs: DOCS_BEFORE },
    'restoring an earlier version': { run: ({ store, projectId, plan }) => store.restore(projectId, plan, 1), docs: { Plan: 'plan' } },
    'restoring a doc deleted in the app': { run: ({ store, projectId, old }) => store.restore(projectId, old, 2), docs: { ...DOCS_BEFORE, Old: 'old 2' } },
    'restoring an earlier version of a deleted doc': { run: ({ store, projectId, old }) => store.restore(projectId, old, 1), docs: { ...DOCS_BEFORE, Old: 'old 1' } },
    'restoring a doc deleted outside': { run: ({ store, projectId, gone }) => store.restore(projectId, gone, 1), docs: { ...DOCS_BEFORE, Gone: 'gone' } },
}

/** 在 App 里能找到的全部内容：每一篇文档的每一版，和删掉的那些的每一版。顺便检查每一篇最新的一版就是它现在的样子 */
async function findTexts({ store, projectId, historyFolder }: DocWorkspace): Promise<Set<string>> {
    const histories: DocHistory[] = []
    for (const { title } of await store.list(projectId)) {
        const text = await store.read(projectId, title)
        const history = await store.readHistory(projectId, title)
        const newest = await readFile(path.join(historyFolder, history.id, `${history.versions[0]?.number}.md`), 'utf8')
        assert.deepEqual([history.versions[0]?.title, newest], [title, text])
        histories.push(history)
    }
    histories.push(...(await store.listDeleted(projectId)))
    assert.equal(new Set(histories.map((history) => history.id)).size, histories.length, 'one history belongs to two docs')
    const files = histories.flatMap(({ id, versions }) => versions.map(({ number }) => path.join(historyFolder, id, `${number}.md`)))
    return new Set(await Promise.all(files.map((file) => readFile(file, 'utf8'))))
}

/**
 * 从第一步开始，让每一步都失败一次，最后一次什么也不失败。
 * @param attempt 准备好，做一次，返回一共走了几步
 */
async function failEachStep(attempt: (failing: number) => Promise<number>): Promise<void> {
    let failing = 1
    while ((await attempt(failing)) >= failing) failing++
    assert.ok(failing > 1)
}

/** 做成了没有。没做成的有两种：抛出错误，或者返回 ok: false */
async function succeeds(work: Promise<unknown>): Promise<boolean> {
    try {
        const result = await work
        return !(typeof result === 'object' && result !== null && 'ok' in result && result.ok === false)
    } catch {
        return false
    }
}

for (const [what, { run, docs }] of Object.entries(ACTIONS)) {
    test(`nothing is lost whatever step fails while ${what}`, async (t) => {
        const prepare = await prepareCopies(t)
        muteConsole(t, 'warn')
        const deletedBefore = await showDeleted(await prepare())
        await failEachStep(async (failing) => {
            const prepared = await prepare()
            const repair = breakDisk(t, WRITES, failing, false)
            const done = await succeeds(run(prepared))
            const calls = repair()
            const when = `when step ${failing} fails`
            // 要么做成了，要么什么都没变，没有写到一半的
            assert.deepEqual(await readDocs(prepared.folder), done ? docs : DOCS_BEFORE, when)
            if (!done) assert.deepEqual(await showDeleted(prepared), deletedBefore, when)
            for (const id of await readdir(prepared.historyFolder)) {
                const files = await readdir(path.join(prepared.historyFolder, id))
                assert.ok(files.includes('history.json') && !files.some((name) => name.endsWith('.tmp')), `${files.join()} ${when}`)
            }
            const texts = await findTexts(prepared)
            for (const text of [...TEXTS_BEFORE, ...(done ? Object.values(docs) : [])]) assert.ok(texts.has(text), `“${text}” is lost ${when}`)
            // 没做成的，再试一次就行
            if (!done) assert.ok(await succeeds(run(prepared)), when)
            assert.deepEqual(await readDocs(prepared.folder), docs, when)
            return calls
        })
    })

    test(`nothing is lost when the app is killed while ${what}`, async (t) => {
        const prepare = await prepareCopies(t)
        muteConsole(t, 'warn')
        await failEachStep(async (failing) => {
            const prepared = await prepare()
            const repair = breakDisk(t, WRITES, failing, true)
            await succeeds(run(prepared))
            const calls = repair()
            const texts = await findTexts(prepared)
            for (const text of TEXTS_BEFORE) assert.ok(texts.has(text), `“${text}” is lost when killed at step ${failing}`)
            return calls
        })
    })

    test(`nothing is lost when a file cannot be read while ${what}`, async (t) => {
        const prepare = await prepareCopies(t)
        muteConsole(t, 'warn')
        const deletedBefore = await showDeleted(await prepare())
        await failEachStep(async (failing) => {
            const prepared = await prepare()
            const repair = breakDisk(t, READS, failing, false)
            const done = await succeeds(run(prepared))
            const calls = repair()
            const when = `when reading fails at step ${failing}`
            // 要么做成了，要么什么都没变。不能文件已经换好了，却说没做成
            assert.deepEqual(await readDocs(prepared.folder), done ? docs : DOCS_BEFORE, when)
            if (!done) assert.deepEqual(await showDeleted(prepared), deletedBefore, when)
            const texts = await findTexts(prepared)
            for (const text of TEXTS_BEFORE) assert.ok(texts.has(text), `“${text}” is lost ${when}`)
            return calls
        })
    })
}

test('a doc that was only partly deleted forever can be deleted again', async (t) => {
    const prepare = await prepareCopies(t)
    await failEachStep(async (failing) => {
        const prepared = await prepare()
        const { store, projectId, old, historyFolder } = prepared
        const repair = breakDisk(t, WRITES, failing, true)
        const done = await succeeds(store.deleteForever(projectId, old))
        const calls = repair()
        if (!done) {
            // 要还在列表里。剩下的内容要是找不到了，就再也删不掉
            assert.ok(
                (await store.listDeleted(projectId)).some((doc) => doc.id === old),
                `not in the list after step ${failing}`,
            )
            await store.deleteForever(projectId, old)
        }
        assert.equal(existsSync(path.join(historyFolder, old)), false)
        const texts = await findTexts(prepared)
        for (const text of TEXTS_BEFORE) assert.equal(texts.has(text), !text.startsWith('old'), text)
        return calls
    })
})

test('nothing but its own draft is lost whatever step fails while a bot changes a doc again in the same turn', async (t) => {
    const prepare = await prepareCopies(t)
    muteConsole(t, 'warn')
    for (const crash of [false, true]) {
        await failEachStep(async (failing) => {
            const prepared = await prepare()
            const { store, projectId, folder } = prepared
            const first = await store.edit(projectId, 'Plan', DOCS_BEFORE.Plan, 'draft', BOT)
            assert.ok(first.ok && first.historyId && first.version)
            const repair = breakDisk(t, WRITES, failing, crash)
            const done = await succeeds(store.edit(projectId, 'Plan', 'draft', 'mine', { ...BOT, merge: { historyId: first.historyId, number: first.version.number } }))
            const calls = repair()
            const when = `when step ${failing} fails`
            const now = (await readDocs(folder)).Plan
            if (!crash) assert.equal(now, done ? 'mine' : 'draft', when)
            // 顺便检查最新的一版就是文档现在的样子
            const texts = await findTexts(prepared)
            for (const text of [...TEXTS_BEFORE, now ?? '']) assert.ok(texts.has(text), `“${text}” is lost ${when}`)
            return calls
        })
    }
})
