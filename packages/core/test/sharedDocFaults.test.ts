import assert from 'node:assert/strict'
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Doc, DocHistory, DocRef } from '../src/doc.ts'
import { DocStore } from '../src/docStore.ts'
import { ProjectStore } from '../src/projectStore.ts'
import { readDocs, removeOutside, showDeleted } from './docHelpers.ts'
import { breakDisk, failEachStep, READS, succeeds, WRITES } from './faultHelpers.ts'
import { muteConsole, openSharedDocs, putFiles, type SharedDocWorkspace } from './helpers.ts'

/** 两边的文档之间挪动，以及改团队的那些，不管在哪一步出错都不能丢：做法和 docFaults.test.ts 一样，让每一次读写依次失败 */

/** 每个测试开始时的样子：两边的 Notes 和 Plan 都在 App 外面改过，还没有发现；Away 和 Taken 是团队的，不在现在的代码里；Old 是在 App 里删掉的 */
const MINE = { Notes: 'notes, changed outside', Taken: 'my own' }
const OURS = { Plan: 'plan, changed outside' }
const TEXTS_BEFORE = ['notes', 'plan', 'away', 'taken', 'old', ...Object.values(MINE), ...Object.values(OURS)]
type Prepared = SharedDocWorkspace & { away: string; old: string }

type Action = {
    run: (prepared: Prepared) => Promise<unknown>
    /** 做成以后两边各有哪些 */
    mine?: Record<string, string>
    ours?: Record<string, string>
}

const BOT = { bot: 'Frontend', note: 'Kept it right' }
const inTeam = (title: string): DocRef => ({ title, shared: true })
const PLAN: Doc = { ...inTeam('Plan'), text: OURS.Plan }
const ACTIONS: Record<string, Action> = {
    'moving a doc to the team': { run: ({ store, projectId }) => store.move(projectId, { title: 'Notes' }), mine: { Taken: MINE.Taken }, ours: { ...OURS, Notes: MINE.Notes } },
    'moving a doc out of the team': { run: ({ store, projectId }) => store.move(projectId, inTeam('Plan')), mine: { ...MINE, Plan: OURS.Plan }, ours: {} },
    'moving a doc to a title of one that is away': { run: ({ store, projectId }) => store.move(projectId, { title: 'Taken' }), mine: { Notes: MINE.Notes }, ours: { ...OURS, Taken: MINE.Taken } },
    'saving a doc of the team': { run: ({ store, projectId }) => store.save(projectId, { ...PLAN, text: 'new' }, PLAN), ours: { Plan: 'new' } },
    'renaming a doc of the team': { run: ({ store, projectId }) => store.save(projectId, { ...PLAN, title: 'New plan', text: 'new' }, PLAN), ours: { 'New plan': 'new' } },
    'deleting a doc of the team': { run: ({ store, projectId }) => store.delete(projectId, PLAN), ours: {} },
    'a bot creates a doc for the team': {
        run: ({ store, projectId, app }) => store.create(projectId, { title: 'New', text: 'new' }, BOT, { mainFolder: app, for: 'team' }),
        ours: { ...OURS, New: 'new' },
    },
    'a bot changes a doc of the team': {
        run: ({ store, projectId, app }) => store.edit(projectId, 'Plan', OURS.Plan, 'new', BOT, { mainFolder: app, for: 'team' }),
        ours: { Plan: 'new' },
    },
    'restoring a doc that is away': { run: ({ store, projectId, away }) => store.restore(projectId, away, 1), ours: { ...OURS, Away: 'away' } },
    'restoring a doc of the team deleted in the app': { run: ({ store, projectId, old }) => store.restore(projectId, old, 1), ours: { ...OURS, Old: 'old' } },
}

/** 只准备一次，每调用一次返回的函数就得到新的一份，仓库和 App 的数据都是 */
async function prepareCopies(t: TestContext, hasChosen: boolean): Promise<() => Promise<Prepared>> {
    const first = await openSharedDocs(t)
    const { store, projectId } = first
    const create = async (doc: Doc): Promise<string> => {
        assert.ok((await store.save(projectId, doc)).ok)
        return (await store.readHistory(projectId, doc)).id
    }
    const away = await create({ ...inTeam('Away'), text: 'away' })
    await create({ ...inTeam('Taken'), text: 'taken' })
    const old = await create({ ...inTeam('Old'), text: 'old' })
    await store.delete(projectId, inTeam('Old'))
    for (const title of ['Away', 'Taken']) await rm(path.join(first.team, `${title}.md`))
    await create({ ...PLAN, text: 'plan' })
    for (const [title, text] of [['Notes', 'notes'], ['Taken', MINE.Taken], ['Gone', 'gone']] as const) await create({ title, text })
    await removeOutside(first, 'Gone')
    await putFiles(first.folder, { 'Notes.md': MINE.Notes })
    await putFiles(first.team, { 'Plan.md': OURS.Plan })

    let count = 0
    return async () => {
        const root = path.join(first.root, `copy-${++count}`)
        const [app, dataDir] = [path.join(root, 'app'), path.join(root, 'data')]
        cpSync(first.app, app, { recursive: true })
        cpSync(first.dataDir, dataDir, { recursive: true })
        const projectFolder = path.join(dataDir, 'projects', projectId)
        const historyFolder = path.join(projectFolder, 'doc-history')
        const change = (file: string, part: (data: { sharedIn?: string }) => object): void => {
            const data = JSON.parse(readFileSync(file, 'utf8')) as { sharedIn?: string }
            writeFileSync(file, JSON.stringify({ ...data, ...part(data) }))
        }
        // 没有选过的话，动团队的文件之前还要先写 project.json
        change(path.join(projectFolder, 'project.json'), () => ({ folders: [app], shared: hasChosen ? true : undefined }))
        // 历史里记着团队的在哪个主文件夹，也要换成这一份的
        for (const id of readdirSync(historyFolder)) change(path.join(historyFolder, id, 'history.json'), ({ sharedIn }) => ({ sharedIn: sharedIn && app }))
        const projects = new ProjectStore(dataDir)
        return { ...first, root, app, dataDir, projects, store: new DocStore(projects, async () => []), folder: path.join(projectFolder, 'docs'), historyFolder, team: path.join(app, '.agents', 'agent-home', 'docs'), away, old }
    }
}

const readBoth = async ({ folder, team }: Prepared): Promise<unknown> => ({ mine: await readDocs(folder), ours: await readDocs(team) })

/** 在 App 里能找到的全部内容。顺便检查每一篇最新的一版就是它现在的样子，而且一份历史只属于一篇 */
async function findTexts({ store, projectId, historyFolder }: Prepared, when: string): Promise<Set<string>> {
    const histories: DocHistory[] = []
    for (const doc of (await store.list(projectId)).items) {
        const text = await store.read(projectId, doc)
        const history = await store.readHistory(projectId, doc)
        const newest = await readFile(path.join(historyFolder, history.id, `${history.versions[0]?.number}.md`), 'utf8')
        assert.deepEqual([history.versions[0]?.title, newest], [doc.title, text], when)
        histories.push(history)
    }
    histories.push(...(await store.listDeleted(projectId)))
    assert.equal(new Set(histories.map((history) => history.id)).size, histories.length, `one history belongs to two docs ${when}`)
    const files = histories.flatMap(({ id, versions }) => versions.map(({ number }) => path.join(historyFolder, id, `${number}.md`)))
    return new Set(await Promise.all(files.map((file) => readFile(file, 'utf8'))))
}

const WAYS = [
    ['whatever step fails', WRITES, false],
    ['when the app is killed', WRITES, true],
    ['when something cannot be read', READS, false],
] as const

for (const [what, { run, mine = MINE, ours = OURS }] of Object.entries(ACTIONS)) {
    for (const [how, names, crash] of WAYS) {
        test(`nothing is lost ${how} while ${what}`, async (t) => {
            const prepare = await prepareCopies(t, names === READS)
            muteConsole(t, 'warn')
            const before = await prepare()
            const [filesBefore, deletedBefore] = [await readBoth(before), await showDeleted(before)]
            assert.deepEqual(filesBefore, { mine: MINE, ours: OURS })
            await failEachStep(async (failing) => {
                const prepared = await prepare()
                const repair = breakDisk(t, names, failing, crash)
                const done = await succeeds(run(prepared))
                const calls = repair()
                const when = `at step ${failing}`
                if (!crash) {
                    // 要么做成了，要么什么都没变：没有两边各留一份，也没有写到一半的
                    assert.deepEqual(await readBoth(prepared), done ? { mine, ours } : filesBefore, when)
                    if (!done) assert.deepEqual(await showDeleted(prepared), deletedBefore, when)
                }
                const texts = await findTexts(prepared, when)
                for (const text of [...TEXTS_BEFORE, 'gone', ...(done ? [...Object.values(mine), ...Object.values(ours)] : [])]) assert.ok(texts.has(text), `“${text}” is lost ${when}`)
                if (!crash && !done) {
                    // 没做成的，再试一次就行
                    assert.ok(await succeeds(run(prepared)), when)
                    assert.deepEqual(await readBoth(prepared), { mine, ours }, when)
                    assert.equal((await prepared.store.list(prepared.projectId)).sharing, true, when)
                }
                return calls
            })
        })
    }
}

test('when the app is killed while a doc is moved, it is at least on one side, as it was', async (t) => {
    const prepare = await prepareCopies(t, true)
    muteConsole(t, 'warn')
    for (const [doc, text] of [[{ title: 'Notes' }, MINE.Notes], [inTeam('Plan'), OURS.Plan]] as const) {
        await failEachStep(async (failing) => {
            const prepared = await prepare()
            const repair = breakDisk(t, WRITES, failing, true)
            await succeeds(prepared.store.move(prepared.projectId, doc))
            const calls = repair()
            const copies: string[] = []
            for (const folder of [prepared.folder, prepared.team]) {
                if ((await readdir(folder)).includes(`${doc.title}.md`)) copies.push(await readFile(path.join(folder, `${doc.title}.md`), 'utf8'))
            }
            assert.ok(copies.length > 0 && copies.every((copy) => copy === text), `${copies.join()} at step ${failing}`)
            return calls
        })
    }
})
