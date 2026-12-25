import assert from 'node:assert/strict'
import { cpSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Memory, MemoryChange } from '../src/memory.ts'
import { MemoryStore, type ChangeMemoryResult } from '../src/memoryStore.ts'
import { ProjectStore } from '../src/projectStore.ts'
import { breakDisk, failEachStep, READS, succeeds, WRITES } from './faultHelpers.ts'
import { muteConsole, openShared, putFiles, YOU, type SharedWorkspace } from './helpers.ts'

/** 记忆在自己的和团队的两边之间改和挪，不管在哪一步出错都不能丢：做法和 docFaults.test.ts 一样，让每一次读写依次失败 */

const HEAD = '---\nupdated: 2026-12-20T09:00+01:00\n'
/** 开始时团队的文件。最后两个有问题，任何时候都不能动 */
const FILES = {
    'a.md': `${HEAD}by: Ann\n---\nours\n`,
    'b.md': `${HEAD}by: Ann\nbot: Reviewer\n---\nours by a bot\n`,
    'y.md': '<<<<<<< HEAD\nOne.\n=======\nTwo.\n>>>>>>> main\n',
    'z.md': Buffer.from([0xbd, 0xf0, 0xb6, 0xee]),
}
const OWN = '- 2026-12-24 15:30 mine\n- 2026-12-24 15:30 [bot: Frontend] mine by a bot\n'

type Action = {
    /** 出错之前先做好的，比如要撤销的那一次修改 */
    prepare?: (opened: SharedWorkspace) => Promise<MemoryChange>
    run: (opened: SharedWorkspace, items: Memory[], made: MemoryChange) => Promise<unknown>
    /** 做成以后有哪些，me 是自己的，team 是团队的 */
    after: string[]
    /** 哪些文字换成了什么，null 是用户要删掉它 */
    replaces?: Record<string, string | null>
}

async function change(result: Promise<ChangeMemoryResult>): Promise<MemoryChange> {
    const made = await result
    assert.ok(made.ok, JSON.stringify(made))
    return made.change
}

async function moved({ store, projectId }: SharedWorkspace, made: MemoryChange): Promise<MemoryChange> {
    const result = await store.move(projectId, made)
    assert.ok(result.ok, JSON.stringify(result))
    return result.change
}

const START = ['me: mine', 'me: mine by a bot', 'team: ours', 'team: ours by a bot']
const [MINE, MINE_BY_BOT, OURS, OURS_BY_BOT] = START as [string, string, string, string]
const toTeam = (item: Memory): Memory => ({ ...item, shared: true })
const toMe = ({ text, updatedAt, by }: Memory): Memory => ({ text, updatedAt, by })
const mapText = (items: Memory[], text: string, change: (item: Memory) => Memory): Memory[] => items.map((item) => (item.text === text ? change(item) : item))

const ACTIONS: Record<string, Action> = {
    'the user moves one to the team': {
        run: ({ store, projectId }, items) => store.save(projectId, mapText(items, 'mine', toTeam), items),
        after: ['team: mine', MINE_BY_BOT, OURS, OURS_BY_BOT],
    },
    'the user moves one out of the team': {
        run: ({ store, projectId }, items) => store.save(projectId, mapText(items, 'ours', toMe), items),
        after: [MINE, MINE_BY_BOT, 'me: ours', OURS_BY_BOT],
    },
    'the user swaps two': {
        run: ({ store, projectId }, items) => store.save(projectId, mapText(mapText(items, 'ours', toMe), 'mine', toTeam), items),
        after: ['team: mine', MINE_BY_BOT, 'me: ours', OURS_BY_BOT],
    },
    'the user changes, adds and deletes on both sides': {
        run: ({ store, projectId }, items) => {
            const kept = items.filter(({ by }) => by === undefined).map((item) => ({ ...item, text: item.problem ? '' : `new ${item.text}` }))
            return store.save(projectId, [...kept, { text: 'added' }, { text: 'added too', shared: true }], items)
        },
        after: ['me: new mine', 'me: added', 'team: new ours', 'team: added too'],
        replaces: { mine: 'new mine', ours: 'new ours', 'mine by a bot': null, 'ours by a bot': null },
    },
    'a bot adds for the team': { run: ({ store, projectId, app }) => store.add(projectId, 'new', 'Frontend', { team: app }), after: [...START, 'team: new'] },
    'a bot adds for the user': { run: ({ store, projectId }) => store.add(projectId, 'new', 'Frontend', 'me'), after: [...START, 'me: new'] },
    'a bot changes one of the team': {
        run: ({ store, projectId }) => store.edit(projectId, 'ours by a bot', 'new', 'Frontend'),
        after: [MINE, MINE_BY_BOT, OURS, 'team: new'],
        replaces: { 'ours by a bot': 'new' },
    },
    'a bot deletes one of the team': { run: ({ store, projectId }) => store.remove(projectId, 'ours by a bot'), after: [MINE, MINE_BY_BOT, OURS] },
    'moving what a bot saved to the team': {
        prepare: ({ store, projectId }) => change(store.edit(projectId, 'mine by a bot', 'new', 'Frontend')),
        run: ({ store, projectId }, _items, made) => store.move(projectId, made),
        after: [MINE, 'team: new', OURS, OURS_BY_BOT],
    },
    'moving what a bot saved out of the team': {
        prepare: ({ store, projectId }) => change(store.edit(projectId, 'ours by a bot', 'new', 'Frontend')),
        run: ({ store, projectId }, _items, made) => store.move(projectId, made),
        after: [MINE, MINE_BY_BOT, OURS, 'me: new'],
    },
    'undoing a change to one of the team': {
        prepare: ({ store, projectId }) => change(store.edit(projectId, 'ours by a bot', 'new', 'Frontend')),
        run: ({ store, projectId }, _items, made) => store.undo(projectId, made),
        after: START,
        replaces: { new: 'ours by a bot' },
    },
    'undoing a deletion of one of the team': {
        prepare: ({ store, projectId }) => change(store.remove(projectId, 'ours by a bot')),
        run: ({ store, projectId }, _items, made) => store.undo(projectId, made),
        after: START,
    },
    'undoing a change that was then moved out of the team': {
        prepare: async (opened) => moved(opened, await change(opened.store.edit(opened.projectId, 'ours by a bot', 'new', 'Frontend'))),
        run: ({ store, projectId }, _items, made) => store.undo(projectId, made),
        after: START,
        replaces: { new: 'ours by a bot' },
    },
    'undoing a change that was then moved to the team': {
        prepare: async (opened) => moved(opened, await change(opened.store.edit(opened.projectId, 'mine by a bot', 'new', 'Frontend'))),
        run: ({ store, projectId }, _items, made) => store.undo(projectId, made),
        after: START,
        replaces: { new: 'mine by a bot' },
    },
}

type Prepared = { opened: SharedWorkspace; items: Memory[]; made: MemoryChange }

/** 只准备一次，每调用一次返回的函数就得到新的一份，仓库和 App 的数据都是 */
async function prepareCopies(t: TestContext, prepare: Action['prepare']): Promise<() => Promise<Prepared>> {
    const first = await openShared(t)
    await writeFile(first.own, OWN)
    await putFiles(first.team, FILES)
    const made = (await prepare?.(first)) ?? { at: 0 }
    const { items } = await first.store.read(first.projectId)
    let count = 0
    return async () => {
        const root = path.join(first.root, `copy-${++count}`)
        const [app, dataDir] = [path.join(root, 'app'), path.join(root, 'data')]
        cpSync(first.app, app, { recursive: true })
        cpSync(first.dataDir, dataDir, { recursive: true })
        const projectFolder = path.join(dataDir, 'projects', first.projectId)
        const file = path.join(projectFolder, 'project.json')
        await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), folders: [app] }))
        const projects = new ProjectStore(dataDir)
        const opened = { ...first, root, app, dataDir, projects, store: new MemoryStore(projects, async () => YOU), own: path.join(projectFolder, 'memory.md'), team: path.join(app, '.agents', 'agent-home', 'memory') }
        return { opened, items, made }
    }
}

/** 现在有哪些，顺便检查有问题的文件一个字节都没有动 */
async function show({ store, projectId, team }: SharedWorkspace, when: string): Promise<string[]> {
    for (const name of ['y.md', 'z.md'] as const) assert.deepEqual(await readFile(path.join(team, name)), Buffer.from(FILES[name]), when)
    const { items, sharedFailed } = await store.read(projectId)
    assert.equal(sharedFailed, undefined)
    return items.filter(({ problem }) => !problem).map(({ text, shared }) => `${shared ? 'team' : 'me'}: ${text}`).sort()
}

const textOf = (shown: string): string => shown.replace(/^\w+: /, '')

for (const [what, { prepare, run, after, replaces = {} }] of Object.entries(ACTIONS)) {
    for (const [how, names, crash] of [['whatever step fails', WRITES, false], ['when the app is killed', WRITES, true], ['when something cannot be read', READS, false]] as const) {
        test(`nothing is lost ${how} while ${what}`, async (t) => {
            const copy = await prepareCopies(t, prepare)
            muteConsole(t, 'warn')
            const start = await show((await copy()).opened, 'at the start')
            await failEachStep(async (failing) => {
                const { opened, items, made } = await copy()
                const repair = breakDisk(t, names, failing, crash)
                const done = await succeeds(run(opened, items, made))
                const calls = repair()
                const when = `at step ${failing}`
                const now = await show(opened, when)
                if (done) assert.deepEqual(now, [...after].sort(), when)
                const texts = new Set(now.map(textOf))
                for (const text of start.map(textOf)) {
                    const next = replaces[text]
                    // 正要删掉的，不管删没删都可以
                    if (next === null || (done && !after.some((item) => textOf(item) === text))) continue
                    assert.ok(texts.has(text) || (next !== undefined && texts.has(next)), `“${text}” is lost ${when}`)
                }
                // 只读不出来的话，要么做成了，要么什么都没变过
                if (!done && names === READS && what.startsWith('a bot')) assert.deepEqual(now, start, when)
                if (!crash) assert.deepEqual((await readdir(opened.team)).filter((name) => !name.endsWith('.md')), [], when)
                return calls
            })
        })
    }
}
