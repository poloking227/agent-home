import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import fs, { chmod, mkdir, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { DocInfo, DocRef, SaveDocResult } from '../src/doc.ts'
import { DocStore, isDoc, isDocRef } from '../src/docStore.ts'
import { ProjectStore } from '../src/projectStore.ts'
import { readDocs, show } from './docHelpers.ts'
import { openRepository } from './gitHelpers.ts'
import { applyFsMocks, createProject, createWorkspace, muteConsole, openSharedDocs, putFiles, type SharedDocWorkspace } from './helpers.ts'

/** 和团队共享的项目的文档。挪动时每一步出错见 sharedDocFaults.test.ts，bot 的工具见 projectTools.test.ts */

const GBK = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
const CONFLICT = 'Amounts:\n<<<<<<< HEAD\nin cents\n=======\nin euros\n>>>>>>> main\n'
const inConflict = (next: string): string => `This doc has a merge conflict. Resolve it in your editor first, then ${next} again.`
const RULES = { title: 'Rules' }
const TEAM_RULES = { title: 'Rules', shared: true } as const
const BOT = { bot: 'Frontend', note: 'Kept it right' }

/** 文件的修改时间，秒。和现在差得远，看得出是不是保持住了 */
const setTime = (folder: string, title: string, seconds: number): Promise<void> => utimes(path.join(folder, `${title}.md`), seconds, seconds)

function done(result: SaveDocResult): DocInfo {
    assert.ok(result.ok, JSON.stringify(result))
    return result.doc
}
const errorOf = (result: { ok: true } | { ok: false; error: string }): string => (result.ok ? '' : result.error)

/** 列出来的，比如 "team: Rules" */
async function listed({ store, projectId }: SharedDocWorkspace): Promise<string[]> {
    return (await store.list(projectId)).items.map(({ title, shared }) => `${shared ? 'team' : 'me'}: ${title}`).sort()
}

const showHistory = async (opened: SharedDocWorkspace, doc: DocRef): Promise<string[]> => show(opened, await opened.store.readHistory(opened.projectId, doc))
const idOf = async ({ store, projectId }: SharedDocWorkspace, doc: DocRef): Promise<string> => (await store.readHistory(projectId, doc)).id
/** 删掉了的，比如 "team: Rules (deleted)"。不知道什么时候删的，后面没有 (deleted) */
async function deleted({ store, projectId }: SharedDocWorkspace): Promise<string[]> {
    return (await store.listDeleted(projectId)).map(({ versions, shared, deletedAt }) => `${shared ? 'team' : 'me'}: ${versions[0]?.title}${deletedAt === undefined ? '' : ' (deleted)'}`).sort()
}

const share = ({ projects, projectId, app }: SharedDocWorkspace, shared: boolean, main = app): Promise<unknown> => projects.save({ id: projectId, name: 'Shop', folders: [main], shared })

/* ---------- 两边都能写 ---------- */

test('a doc of the team can be created, read, changed, renamed and deleted', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team, folder } = opened
    const created = done(await store.save(projectId, { title: ' Rules ', text: '# One\n', shared: true }))
    assert.deepEqual(created, { ...TEAM_RULES, updatedAt: created.updatedAt })
    assert.deepEqual(await store.list(projectId), { items: [created], sharing: true })
    // 就是正文，前面没有加别的
    assert.deepEqual(await readDocs(team), { Rules: '# One\n' })
    assert.equal(await store.read(projectId, TEAM_RULES), '# One\n')

    const changed = done(await store.save(projectId, { ...TEAM_RULES, title: 'Coupon rules', text: 'two' }, { ...TEAM_RULES, text: '# One\n' }))
    assert.deepEqual((await store.list(projectId)).items, [changed])
    assert.deepEqual(await readDocs(team), { 'Coupon rules': 'two' })
    assert.deepEqual(await showHistory(opened, changed), ['2 user Coupon rules: two', '1 user Rules: # One\n'])
    // 自己的那边什么也没有
    assert.equal(existsSync(folder), false)
    await assert.rejects(store.read(projectId, { title: 'Coupon rules' }), /no longer exists/)
    await store.delete(projectId, { title: 'Coupon rules' })
    assert.deepEqual(await readDocs(team), { 'Coupon rules': 'two' })

    await store.delete(projectId, changed)
    assert.deepEqual(await readDocs(team), {})
    const [gone] = await store.listDeleted(projectId)
    assert.ok(gone?.shared && gone.deletedAt !== undefined)
    const restored = done(await store.restore(projectId, gone.id, 1))
    assert.deepEqual([restored.title, restored.shared], ['Coupon rules', true])
    assert.deepEqual(await readDocs(team), { 'Coupon rules': '# One\n' })
    await store.delete(projectId, changed)
    // 已经没有了，再删一次不是错误
    await store.delete(projectId, changed)
    await store.deleteForever(projectId, gone.id)
    assert.deepEqual(await store.listDeleted(projectId), [])
})

test('the history stays on this computer and says where the doc of the team is', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, app, historyFolder } = opened
    await store.save(projectId, { ...TEAM_RULES, text: 'one' })
    await store.save(projectId, { title: 'Mine', text: 'one' })
    const stored = async (doc: DocRef): Promise<{ sharedIn?: string }> => JSON.parse(await readFile(path.join(historyFolder, await idOf(opened, doc), 'history.json'), 'utf8')) as { sharedIn?: string }
    assert.equal((await stored(TEAM_RULES)).sharedIn, app)
    assert.equal('sharedIn' in (await stored({ title: 'Mine' })), false)
    assert.deepEqual(await readdir(path.join(app, '.agents', 'agent-home')), ['docs'])
})

test('files in the repository have the usual permissions, and nothing else is left there', { skip: process.platform === 'win32' }, async (t) => {
    const { store, projectId, team, app, folder } = await openSharedDocs(t)
    await store.save(projectId, { ...TEAM_RULES, text: '' })
    await store.save(projectId, { title: 'Mine', text: '' })
    await store.move(projectId, { title: 'Mine' })
    const usual = path.join(app, 'usual')
    await mkdir(usual)
    await writeFile(path.join(usual, 'file'), '')
    const modeOf = async (...parts: string[]): Promise<number> => (await stat(path.join(...parts))).mode & 0o777
    for (const name of ['Rules.md', 'Mine.md']) assert.equal(await modeOf(team, name), await modeOf(usual, 'file'))
    assert.equal(await modeOf(team), await modeOf(usual))
    assert.deepEqual((await readdir(team)).sort(), ['Mine.md', 'Rules.md'])
    // 挪回自己的那边，又只有自己能打开了
    await store.move(projectId, TEAM_RULES)
    assert.deepEqual([await modeOf(folder), await modeOf(folder, 'Rules.md')], [0o700, 0o600])
})

/* ---------- 没有共享 ---------- */

test('a project that is not shared never touches the repository', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, app, team } = opened
    await store.save(projectId, { ...TEAM_RULES, text: 'ours' })
    const ours = await idOf(opened, TEAM_RULES)
    await share(opened, false)

    const touched: string[] = []
    for (const name of ['readFile', 'writeFile', 'readdir', 'rename', 'mkdir', 'rm', 'stat', 'lstat', 'realpath', 'utimes'] as const) {
        const original = fs[name] as (...args: unknown[]) => Promise<unknown>
        const watched = (...args: unknown[]): Promise<unknown> => {
            if (args.some((arg) => typeof arg === 'string' && arg.startsWith(app))) touched.push(`${name} ${String(args[0])}`)
            return original(...args)
        }
        t.mock.method(fs, name, watched as never)
    }
    applyFsMocks(t)

    const created = done(await store.save(projectId, { ...RULES, text: 'one' }))
    assert.deepEqual(created, { title: 'Rules', updatedAt: created.updatedAt })
    done(await store.save(projectId, { title: 'Plan', text: 'two' }, { ...RULES, text: 'one' }))
    assert.ok((await store.edit(projectId, 'Plan', 'two', 'three', BOT, { mainFolder: app, for: 'team' })).ok)
    const mine = await store.create(projectId, { ...RULES, text: 'a' }, BOT, { mainFolder: app, for: 'team' })
    assert.ok(mine.ok && !mine.sharing && !mine.doc.shared)
    await store.read(projectId, RULES)
    const id = await idOf(opened, RULES)
    await store.delete(projectId, RULES)
    assert.deepEqual(await store.find(projectId, id), { title: 'Rules', deleted: true })
    done(await store.restore(projectId, id, 1))
    // 团队的那些都看不到，也动不了
    assert.deepEqual((await store.list(projectId)).sharing, false)
    assert.deepEqual(await listed(opened), ['me: Plan', 'me: Rules'])
    assert.match((await store.forAgent(projectId)).text, /^- [^\n]*Plan\.md\n- [^\n]*Rules\.md$/)
    assert.deepEqual(await store.listDeleted(projectId), [])
    assert.deepEqual(await store.find(projectId, ours), { title: 'Rules', shared: true, deleted: false, hidden: 'not-sharing' })
    await assert.rejects(store.read(projectId, TEAM_RULES), /not shared with a team any more/)
    await assert.rejects(store.readHistory(projectId, TEAM_RULES), /not shared with a team any more/)
    await assert.rejects(store.delete(projectId, TEAM_RULES), /not shared with a team any more/)
    await assert.rejects(store.deleteForever(projectId, ours), /not shared with a team any more/)
    assert.match(errorOf(await store.restore(projectId, ours, 1)), /not shared with a team any more, so this version was not restored/)
    assert.equal(errorOf(await store.save(projectId, { ...TEAM_RULES, text: 'x' })), 'This project is not shared with a team any more, so this doc was not saved.')
    assert.equal(errorOf(await store.save(projectId, { ...TEAM_RULES, text: 'x' }, { ...TEAM_RULES, text: 'ours' })), 'This project is not shared with a team any more, so this doc was not saved.')
    for (const doc of [RULES, TEAM_RULES]) assert.equal(errorOf(await store.move(projectId, doc)), 'This project is not shared with a team any more, so this doc was not moved.')
    assert.deepEqual(touched, [])

    // 仓库里的都还在，再打开就恢复。自己的那些不会自动搬
    t.mock.restoreAll()
    assert.deepEqual(await readDocs(team), { Rules: 'ours' })
    await share(opened, true)
    assert.deepEqual(await listed(opened), ['me: Plan', 'me: Rules', 'team: Rules'])
    assert.deepEqual(await store.find(projectId, ours), { title: 'Rules', shared: true, deleted: false })
})

test('docs and histories from before sharing are your own', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, folder, team } = opened
    await share(opened, false)
    done(await store.save(projectId, { ...RULES, text: 'one' }))
    const id = await idOf(opened, RULES)
    await share(opened, true)
    assert.deepEqual(await listed(opened), ['me: Rules'])
    assert.equal(existsSync(team), false)
    assert.equal(await idOf(opened, RULES), id)
    done(await store.save(projectId, { ...RULES, text: 'two' }, { ...RULES, text: 'one' }))
    assert.deepEqual(await readDocs(folder), { Rules: 'two' })
    assert.deepEqual(await showHistory(opened, RULES), ['2 user Rules: two', '1 user Rules: one'])
})

/* ---------- 标题 ---------- */

test('a title is used only once in both groups, whatever the case', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'team' }))
    done(await store.save(projectId, { title: 'Notes', text: 'mine' }))
    const taken = { ok: false, error: 'Another doc already has this title.' }
    assert.deepEqual(await store.save(projectId, { title: 'RULES', text: 'x' }), taken)
    assert.deepEqual(await store.save(projectId, { title: 'notes', text: 'x', shared: true }), taken)
    assert.deepEqual(await store.save(projectId, { title: 'rules', text: 'x' }, { title: 'Notes', text: 'mine' }), taken)
    assert.deepEqual(await store.save(projectId, { title: 'NOTES', text: 'x', shared: true }, { ...TEAM_RULES, text: 'team' }), taken)
    assert.equal(errorOf(await store.create(projectId, { title: 'Notes', text: 'x' }, BOT, { mainFolder: opened.app, for: 'team' })), taken.error)
    assert.deepEqual(await listed(opened), ['me: Notes', 'team: Rules'])

    // 找回时也一样，两个方向都是
    for (const [gone, other] of [[RULES, TEAM_RULES], [TEAM_RULES, RULES]] as const) {
        await store.delete(projectId, TEAM_RULES)
        await store.delete(projectId, RULES)
        done(await store.save(projectId, { ...gone, text: 'first' }))
        const id = await idOf(opened, gone)
        await store.delete(projectId, gone)
        done(await store.save(projectId, { ...other, text: 'second' }))
        assert.equal(errorOf(await store.restore(projectId, id, 1)), 'Another doc is called “Rules” now. Rename that one first, then restore this one.')
        await store.delete(projectId, other)
        assert.equal(done(await store.restore(projectId, id, 1)).shared, gone === TEAM_RULES ? true : undefined)
    }
})

test('a doc cannot change its group by saving it', async (t) => {
    const { store, projectId, team, folder } = await openSharedDocs(t)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    assert.equal((await store.save(projectId, { ...RULES, text: 'two' }, { ...TEAM_RULES, text: 'one' })).ok, false)
    assert.deepEqual(await readDocs(team), { Rules: 'one' })
    assert.equal(existsSync(folder), false)
})

test('a doc that was pulled with the title of your own: both are there and work, but cannot be moved', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team, folder } = opened
    done(await store.save(projectId, { ...RULES, text: 'mine' }))
    await putFiles(team, { 'Rules.md': 'theirs' })
    assert.deepEqual(await listed(opened), ['me: Rules', 'team: Rules'])
    assert.deepEqual([await store.read(projectId, RULES), await store.read(projectId, TEAM_RULES)], ['mine', 'theirs'])
    done(await store.save(projectId, { ...RULES, text: 'mine 2' }, { ...RULES, text: 'mine' }))
    done(await store.save(projectId, { ...TEAM_RULES, text: 'theirs 2' }, { ...TEAM_RULES, text: 'theirs' }))
    assert.deepEqual([await readDocs(folder), await readDocs(team)], [{ Rules: 'mine 2' }, { Rules: 'theirs 2' }])
    // 各有各的历史，也能恢复
    assert.deepEqual(await showHistory(opened, RULES), ['2 user Rules: mine 2', '1 user Rules: mine'])
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['2 user Rules: theirs 2', '1 outside Rules: theirs'])
    done(await store.restore(projectId, await idOf(opened, TEAM_RULES), 1))
    done(await store.restore(projectId, await idOf(opened, RULES), 1))

    assert.deepEqual(await store.move(projectId, RULES), { ok: false, error: 'Shared already has a doc called “Rules”. Rename one of them first.' })
    assert.deepEqual(await store.move(projectId, TEAM_RULES), { ok: false, error: 'Only you already has a doc called “Rules”. Rename one of them first.' })
    // 改了名就可以挪了
    done(await store.save(projectId, { title: 'My rules', text: 'mine' }, { ...RULES, text: 'mine' }))
    done(await store.move(projectId, { title: 'My rules' }))
    assert.deepEqual(await readDocs(team), { Rules: 'theirs', 'My rules': 'mine' })
    await store.delete(projectId, TEAM_RULES)
    assert.deepEqual(await listed(opened), ['team: My rules'])
})

test('both groups are in one list, the latest change first', async (t) => {
    const { store, projectId, team, folder } = await openSharedDocs(t)
    for (const [place, title, seconds] of [[team, 'A', 100], [folder, 'B', 300], [team, 'C', 400], [folder, 'D', 200]] as const) {
        await putFiles(place, { [`${title}.md`]: title })
        await setTime(place, title, seconds)
    }
    assert.deepEqual((await store.list(projectId)).items, [
        { title: 'C', shared: true, updatedAt: 400_000 },
        { title: 'B', updatedAt: 300_000 },
        { title: 'D', updatedAt: 200_000 },
        { title: 'A', shared: true, updatedAt: 100_000 },
    ])
})

/* ---------- 切换分支 ---------- */

test('switching branches with git: the doc leaves the list and comes back with its time and its history', async (t) => {
    const opened = await openSharedDocs(t)
    const repository = await openRepository(t, opened)
    if (!repository) return t.skip('git is not installed.')
    const { projectId, team, projects } = opened
    const { git, commit } = repository
    // 这里问真的 git
    const store = new DocStore(projects)
    const real = { ...opened, store }
    await putFiles(opened.app, { 'code.ts': '' })
    commit('start')
    git('checkout', '-b', 'feature')
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    done(await store.save(projectId, { ...TEAM_RULES, text: 'two' }, { ...TEAM_RULES, text: 'one' }))
    const before = await store.forAgent(projectId)
    const id = await idOf(real, TEAM_RULES)
    commit('rules')

    git('checkout', 'main')
    assert.equal((await store.forAgent(projectId)).text, '')
    assert.deepEqual(await deleted(real), ['team: Rules'])
    assert.deepEqual(await store.find(projectId, id), { title: 'Rules', shared: true, deleted: true })
    // 文件不在，历史还能看
    assert.deepEqual(await showHistory(real, TEAM_RULES), ['2 user Rules: two', '1 user Rules: one'])

    git('checkout', 'feature')
    // git 重写了文件，时间是新的，内容没变，就还是原来的时间
    await setTime(team, 'Rules', 1_000)
    assert.deepEqual(await store.forAgent(projectId), before)
    assert.deepEqual(await deleted(real), [])
    assert.equal(await store.read(projectId, TEAM_RULES), 'two')
    assert.equal((await store.readHistory(projectId, TEAM_RULES)).versions.length, 2)

    // 两边都改了同一行，合并时冲突，解决并且 git add 以后恢复
    git('checkout', '-b', 'other')
    done(await store.save(projectId, { ...TEAM_RULES, text: 'theirs' }, { ...TEAM_RULES, text: 'two' }))
    commit('theirs')
    git('checkout', 'feature')
    done(await store.save(projectId, { ...TEAM_RULES, text: 'mine' }, { ...TEAM_RULES, text: 'two' }))
    commit('mine')
    assert.throws(() => git('merge', 'other'))
    const problemNow = async (): Promise<unknown> => (await store.list(projectId)).items.map(({ problem }) => problem)
    assert.deepEqual(await problemNow(), ['conflict'])
    await writeFile(path.join(team, 'Rules.md'), 'both')
    assert.deepEqual(await problemNow(), [undefined])
    git('add', '--all')
    // 合并完了，正文里又写着标记当例子
    await writeFile(path.join(team, 'Rules.md'), CONFLICT)
    assert.deepEqual(await problemNow(), [undefined])
})

test('the time of a doc of the team goes by its text', async (t) => {
    const { store, projectId, team, projects } = await openSharedDocs(t)
    const file = path.join(team, 'Rules.md')
    const timeNow = async (): Promise<number | undefined> => (await store.list(projectId)).items[0]?.updatedAt
    const write = async (text: string, seconds: number): Promise<number | undefined> => {
        await putFiles(team, { 'Rules.md': text })
        await utimes(file, seconds, seconds)
        return timeNow()
    }
    assert.equal(await write('one\ntwo', 1_000), 1_000_000)
    // 只有换行或者 BOM 不同的是同一份
    for (const same of ['one\ntwo', 'one\r\ntwo', '\ufeffone\ntwo']) assert.equal(await write(same, 2_000), 1_000_000)
    assert.equal(await write('three', 3_000), 3_000_000)
    assert.equal(await write('one\ntwo', 4_000), 1_000_000)
    assert.equal(await write('three', 5_000), 3_000_000)
    // 不是文字的也一样
    await writeFile(file, GBK)
    await utimes(file, 6_000, 6_000)
    assert.equal(await timeNow(), 6_000_000)
    await utimes(file, 7_000, 7_000)
    assert.equal(await timeNow(), 6_000_000)

    // App 自己写的，用写完以后的时间，就算以前有过一样的内容
    await write('three', 8_000)
    const saved = done(await store.save(projectId, { ...TEAM_RULES, text: 'one\ntwo' }, { ...TEAM_RULES, text: 'three' }))
    assert.ok(saved.updatedAt > 8_000_000)
    assert.equal(await timeNow(), saved.updatedAt)
    const restored = done(await store.restore(projectId, (await store.readHistory(projectId, TEAM_RULES)).id, 1))
    assert.equal(await timeNow(), restored.updatedAt)

    // 只在内存里：App 重新打开以后，从文件的时间开始算
    await utimes(file, 9_000, 9_000)
    assert.equal((await new DocStore(projects).list(projectId)).items[0]?.updatedAt, 9_000_000)
    assert.equal(await timeNow(), restored.updatedAt)
})

test('what replaced the text says when that text was written, in the same way as the list', async (t) => {
    const { store, projectId, team, app } = await openSharedDocs(t)
    await putFiles(team, { 'Rules.md': 'one' })
    await setTime(team, 'Rules', 1_000)
    const [before] = (await store.list(projectId)).items
    await setTime(team, 'Rules', 2_000)
    const edited = await store.edit(projectId, 'Rules', 'one', 'two', BOT, { mainFolder: app, for: 'team' })
    assert.ok(edited.ok)
    assert.deepEqual([edited.replacedAt, edited.sharing, edited.doc.shared], [before?.updatedAt, true, true])
    assert.deepEqual((await store.list(projectId)).items, [edited.doc])
})

test('what teammates changed is a change outside the app, from when it came to this computer', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    await putFiles(team, { 'Rules.md': 'theirs' })
    await setTime(team, 'Rules', 1_000)
    await store.list(projectId)
    // 列表里仍然是第一次看到时的，历史里是文件的
    await setTime(team, 'Rules', 2_000)
    const [version] = (await store.readHistory(projectId, TEAM_RULES)).versions
    assert.deepEqual([version?.by, version?.savedAt], ['outside', 2_000_000])
    assert.equal((await store.list(projectId)).items[0]?.updatedAt, 1_000_000)
})

test('a doc deleted in the app that is still on another branch comes back with its history', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    done(await store.save(projectId, { ...TEAM_RULES, text: 'two' }, { ...TEAM_RULES, text: 'one' }))
    const id = await idOf(opened, TEAM_RULES)
    await store.delete(projectId, TEAM_RULES)
    assert.deepEqual(await deleted(opened), ['team: Rules (deleted)'])

    // 从来没有过这样的内容，是另一篇
    await putFiles(team, { 'Rules.md': 'three' })
    assert.deepEqual(await deleted(opened), ['team: Rules (deleted)'])
    assert.deepEqual(await store.find(projectId, id), { title: 'Rules', shared: true, deleted: true })
    // 是以前的某一版，比如删之前改过、没有提交，又用 git 找回来了
    await putFiles(team, { 'Rules.md': 'one' })
    assert.deepEqual(await deleted(opened), [])
    // 和最后一版一样。还没有打开过它，也要说它还在，不能让人彻底删掉，也不能再找回一篇
    await putFiles(team, { 'Rules.md': '\ufefftwo' })
    assert.deepEqual(await deleted(opened), [])
    assert.deepEqual(await store.find(projectId, id), { title: 'Rules', shared: true, deleted: false })
    await assert.rejects(store.deleteForever(projectId, id), /still there/)
    assert.equal(await idOf(opened, TEAM_RULES), id)
    assert.deepEqual(await deleted(opened), [])
    done(await store.restore(projectId, id, 1))
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['3 user Rules: one (version 1)', '2 user Rules: two', '1 user Rules: one'])
    // 接上以后就是它的了，再在外面改也还是同一份
    await store.delete(projectId, TEAM_RULES)
    await putFiles(team, { 'Rules.md': 'one' })
    await store.read(projectId, TEAM_RULES)
    await putFiles(team, { 'Rules.md': 'theirs' })
    assert.equal(await idOf(opened, TEAM_RULES), id)
    done(await store.restore(projectId, id, 1))

    // 没有打开过就直接恢复以前的，也接得上
    await store.delete(projectId, TEAM_RULES)
    await putFiles(team, { 'Rules.md': 'one' })
    done(await store.restore(projectId, id, 2))
    assert.deepEqual(await deleted(opened), [])
    assert.equal(await idOf(opened, TEAM_RULES), id)
})

test('a new doc with the title and the text of one deleted in the app is another doc', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, app } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    const id = await idOf(opened, TEAM_RULES)
    await store.delete(projectId, TEAM_RULES)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['1 user Rules: one'])
    assert.notEqual(await idOf(opened, TEAM_RULES), id)
    assert.deepEqual(await deleted(opened), ['team: Rules (deleted)'])

    // bot 新建的也一样
    await store.delete(projectId, TEAM_RULES)
    assert.ok((await store.create(projectId, { title: 'Rules', text: 'one' }, BOT, { mainFolder: app, for: 'team' })).ok)
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['1 bot Rules: one'])
    assert.deepEqual(await deleted(opened), ['team: Rules (deleted)', 'team: Rules (deleted)'])
})

test('your own doc with the title and the text of a deleted one of the team has nothing to do with it', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    const id = await idOf(opened, TEAM_RULES)
    await store.delete(projectId, TEAM_RULES)
    done(await store.save(projectId, { ...RULES, text: 'one' }))
    assert.notEqual(await idOf(opened, RULES), id)
    assert.deepEqual(await deleted(opened), ['team: Rules (deleted)'])
})

test('a doc that is not in the present code can be restored into it', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    const id = await idOf(opened, TEAM_RULES)
    await rm(team, { recursive: true })
    const [away] = await store.listDeleted(projectId)
    assert.ok(away?.shared && !('deletedAt' in away))
    assert.equal(done(await store.restore(projectId, id, 1)).shared, true)
    assert.deepEqual(await readDocs(team), { Rules: 'one' })
    // 彻底删除只删这台电脑上的
    await rm(team, { recursive: true })
    await store.deleteForever(projectId, id)
    assert.deepEqual(await store.listDeleted(projectId), [])
})

/* ---------- 合并冲突 ---------- */

test('a doc with a conflict is marked, and nothing in the app touches it', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team, app, historyFolder, setUnmerged } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    done(await store.save(projectId, { title: 'Other', shared: true, text: 'fine' }))
    const id = await idOf(opened, TEAM_RULES)
    await putFiles(team, { 'Rules.md': CONFLICT })
    setUnmerged(['Rules.md'])
    const { items } = await store.list(projectId)
    assert.deepEqual(items.map(({ title, problem }) => [title, problem]).sort(), [['Other', undefined], ['Rules', 'conflict']])
    const { text } = await store.forAgent(projectId)
    assert.match(text, /Other\.md/)
    assert.doesNotMatch(text, /Rules/)

    await assert.rejects(store.read(projectId, TEAM_RULES), { message: inConflict('try') })
    await assert.rejects(store.delete(projectId, TEAM_RULES), { message: inConflict('try') })
    for (const title of ['Rules', 'Renamed']) assert.deepEqual(await store.save(projectId, { title, shared: true, text: 'x' }, { ...TEAM_RULES, text: 'one' }), { ok: false, error: inConflict('save') })
    assert.deepEqual(await store.move(projectId, TEAM_RULES), { ok: false, error: inConflict('try') })
    assert.deepEqual(await store.restore(projectId, id, 1), { ok: false, error: inConflict('try') })
    assert.match(errorOf(await store.edit(projectId, 'Rules', 'in cents', 'x', BOT, { mainFolder: app, for: 'team' })), /merge conflict[^]*Tell the user/)
    assert.equal(errorOf(await store.create(projectId, { ...RULES, text: 'x' }, BOT, { mainFolder: app, for: 'team' })), 'Another doc already has this title.')
    // 最新的一版是冲突之前的样子，没有把冲突记进去；也不能说成已经删掉了
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['1 user Rules: one'])
    assert.deepEqual(await deleted(opened), [])
    assert.deepEqual(await store.find(projectId, id), { title: 'Rules', shared: true, deleted: false })
    await assert.rejects(store.deleteForever(projectId, id), /still there/)
    assert.equal(await readFile(path.join(team, 'Rules.md'), 'utf8'), CONFLICT)
    assert.equal((await readdir(historyFolder)).length, 2)

    // 在编辑器里解决了，git add 之前就能用了
    await putFiles(team, { 'Rules.md': 'one or two' })
    assert.equal(await store.read(projectId, TEAM_RULES), 'one or two')
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['2 outside Rules: one or two', '1 user Rules: one'])
})

test('a doc with a conflict that was never opened has no history to show', async (t) => {
    const { store, projectId, team, historyFolder, setUnmerged } = await openSharedDocs(t)
    await putFiles(team, { 'Rules.md': CONFLICT })
    setUnmerged(['Rules.md'])
    await assert.rejects(store.readHistory(projectId, TEAM_RULES), { message: inConflict('try') })
    assert.equal(existsSync(historyFolder), false)
})

test('marks in the text are a conflict only when git agrees, or cannot be asked', async (t) => {
    const { store, projectId, team, folder, asked, setUnmerged } = await openSharedDocs(t)
    const problems = async (): Promise<unknown> => (await store.list(projectId)).items.filter(({ problem }) => problem).map(({ title }) => title).sort()
    await putFiles(team, { 'Plain.md': 'one', 'Gbk.md': GBK })
    assert.deepEqual(await problems(), [])
    await store.read(projectId, { title: 'Plain', shared: true })
    assert.equal(asked(), 0)

    // 几篇都有标记，列一次也只问一次
    const inGbk = Buffer.concat([GBK, Buffer.from(`\n${CONFLICT}`), GBK])
    await putFiles(team, { 'Rules.md': CONFLICT, 'Example.md': CONFLICT, 'Half gbk.md': inGbk })
    setUnmerged(['Rules.md', 'Half gbk.md', 'Plain.md', 'sub/Example.md'])
    assert.deepEqual(await problems(), ['Half gbk', 'Rules'])
    assert.equal(asked(), 1)
    assert.equal(await store.read(projectId, { title: 'Example', shared: true }), CONFLICT)
    setUnmerged(undefined)
    assert.deepEqual(await problems(), ['Example', 'Half gbk', 'Rules'])

    // 自己的写什么都不算
    const before = asked()
    await putFiles(folder, { 'Mine.md': CONFLICT })
    assert.equal(await store.read(projectId, { title: 'Mine' }), CONFLICT)
    assert.equal(asked(), before)
})

test('a file of the team that is not UTF-8 is listed, and stays as it is', async (t) => {
    const { store, projectId, team, folder } = await openSharedDocs(t)
    await putFiles(team, { 'Rules.md': GBK })
    const { items } = await store.list(projectId)
    assert.deepEqual(items, [{ ...TEAM_RULES, updatedAt: items[0]?.updatedAt }])
    await assert.rejects(store.read(projectId, TEAM_RULES), /not UTF-8/)
    // 挪过去也是一个字节都不变
    done(await store.move(projectId, TEAM_RULES))
    assert.deepEqual(await readFile(path.join(folder, 'Rules.md')), GBK)
})

/* ---------- 读不出来，和链接 ---------- */

test('when the docs of the team cannot be read, your own still work', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, app, root, folder } = opened
    done(await store.save(projectId, { title: 'Mine', text: 'one' }))
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    const id = await idOf(opened, TEAM_RULES)
    muteConsole(t, 'warn')
    // 换成一个指到仓库外面的链接，那里也有文档
    await rename(path.join(app, '.agents'), path.join(root, 'agents'))
    await symlink(path.join(root, 'agents'), path.join(app, '.agents'), 'junction')
    const outside = path.join(root, 'agents', 'agent-home', 'docs')

    const { items, ...rest } = await store.list(projectId)
    assert.deepEqual([items.map(({ title }) => title), rest], [['Mine'], { sharing: true, sharedFailed: true }])
    const forAgent = await store.forAgent(projectId)
    assert.match(forAgent.text, /^Only for this user, in the folder [^\n]*:\n- [^\n]*Mine\.md$/)
    assert.deepEqual([forAgent.sharedFailed, 'teamFolder' in forAgent], [true, false])

    done(await store.save(projectId, { title: 'Mine', text: 'two' }, { title: 'Mine', text: 'one' }))
    // 查不了标题，照样让存
    done(await store.save(projectId, { ...RULES, text: 'mine' }))
    assert.ok((await store.create(projectId, { title: 'New', text: 'a' }, BOT, { mainFolder: app, for: 'me' })).ok)
    assert.ok((await store.edit(projectId, 'New', 'a', 'b', BOT, { mainFolder: app, for: 'team' })).ok)
    await store.delete(projectId, { title: 'New' })
    assert.deepEqual(await deleted(opened), ['me: New (deleted)'])
    assert.deepEqual(await readDocs(folder), { Mine: 'two', Rules: 'mine' })

    // 团队的都做不了，不能说成没有或者已经做好了
    await assert.rejects(store.read(projectId, TEAM_RULES), /leads outside/)
    await assert.rejects(store.readHistory(projectId, TEAM_RULES), /leads outside/)
    await assert.rejects(store.delete(projectId, TEAM_RULES), /leads outside/)
    await assert.rejects(store.save(projectId, { title: 'X', text: 'x', shared: true }), /leads outside/)
    for (const doc of [TEAM_RULES, { title: 'Mine' }]) await assert.rejects(store.move(projectId, doc), /leads outside/)
    await assert.rejects(store.restore(projectId, id, 1), /leads outside/)
    await assert.rejects(store.find(projectId, id), /leads outside/)
    await assert.rejects(store.deleteForever(projectId, id), /leads outside/)
    assert.match(errorOf(await store.create(projectId, { title: 'X', text: 'x' }, BOT, { mainFolder: app, for: 'team' })), /could not be read, so nothing was saved/)
    assert.match(errorOf(await store.edit(projectId, 'Gone', 'a', 'b', BOT, { mainFolder: app, for: 'me' })), /could not be read, so nothing was saved/)
    assert.deepEqual(await readDocs(outside), { Rules: 'one' })
})

test('a folder without permission counts as unreadable, one file does not', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team, app, projects } = opened
    muteConsole(t, 'warn')
    await putFiles(team, { 'Locked.md': 'x', 'Rules.md': 'one' })
    done(await store.save(projectId, { title: 'Mine', text: 'one' }))
    await chmod(path.join(team, 'Locked.md'), 0)
    assert.deepEqual(await listed(opened), ['me: Mine', 'team: Locked', 'team: Rules'])
    await assert.rejects(store.read(projectId, { title: 'Locked', shared: true }), /EACCES/)
    await chmod(path.join(team, 'Locked.md'), 0o600)

    // 没有点过那个勾、只是跟着团队的项目也一样，不能当成没有共享
    const follower = await projects.save({ name: 'Follower', folders: [app] })
    assert.ok(follower.ok)
    await chmod(team, 0)
    const results = [await store.list(projectId), await store.list(follower.project.id), await store.edit(projectId, 'Mine', 'one', 'two', BOT, { mainFolder: app, for: 'me' }), await store.save(projectId, { title: 'New', text: '' })]
    // 改回来，否则测试结束时删不掉
    await chmod(team, 0o700)
    const [mine, theirs, edited, saved] = results
    assert.ok(mine && 'items' in mine && mine.sharedFailed && mine.items.length === 1)
    assert.deepEqual(theirs, { items: [], sharing: true, sharedFailed: true })
    assert.ok(edited && 'ok' in edited && edited.ok && saved && 'ok' in saved && saved.ok)
})

test('a file of the team that is a link is neither read nor replaced', { skip: process.platform === 'win32' }, async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team, root } = opened
    const secret = path.join(root, 'secret.md')
    await writeFile(secret, 'secret')
    await mkdir(team, { recursive: true })
    await symlink(secret, path.join(team, 'Rules.md'))
    assert.deepEqual(await listed(opened), [])
    await assert.rejects(store.read(projectId, TEAM_RULES), /no longer exists/)
    assert.equal((await store.save(projectId, { ...TEAM_RULES, text: 'x' })).ok, false)
    done(await store.save(projectId, { title: 'Mine', text: 'x' }))
    await rename(path.join(opened.folder, 'Mine.md'), path.join(opened.folder, 'Rules.md'))
    assert.match(errorOf(await store.move(projectId, RULES)), /^Shared already has a doc called “Rules”/)
    assert.equal(await readFile(secret, 'utf8'), 'secret')
})

/* ---------- 换主文件夹 ---------- */

test('after the main folder was changed, histories of the old repository are kept but not shown', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, root, app, team } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    done(await store.save(projectId, { ...TEAM_RULES, text: 'two' }, { ...TEAM_RULES, text: 'one' }))
    done(await store.save(projectId, { title: 'Gone', text: 'gone', shared: true }))
    const [id, gone] = [await idOf(opened, TEAM_RULES), await idOf(opened, { title: 'Gone', shared: true })]
    await store.delete(projectId, { title: 'Gone', shared: true })

    const other = path.join(root, 'other')
    const otherTeam = path.join(other, '.agents', 'agent-home', 'docs')
    // 同一个仓库的另一份，里面有一样的文档
    await putFiles(otherTeam, { 'Rules.md': 'two' })
    await share(opened, true, other)
    assert.deepEqual(await listed(opened), ['team: Rules'])
    assert.deepEqual(await deleted(opened), [])
    for (const [historyId, title] of [[id, 'Rules'], [gone, 'Gone']] as const) {
        assert.deepEqual(await store.find(projectId, historyId), { title, shared: true, deleted: false, hidden: 'other-folder' })
        assert.match(errorOf(await store.restore(projectId, historyId, 1)), /another repository/)
        // 看不到它还在不在，不能把历史删掉
        await assert.rejects(store.deleteForever(projectId, historyId), /another repository/)
    }
    // 旧的那一份还在，历史要留给它：在这里改了，换回去以后不能接不上
    const here = await idOf(opened, TEAM_RULES)
    assert.notEqual(here, id)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'three' }, { ...TEAM_RULES, text: 'two' }))
    assert.deepEqual([await readDocs(team), await readDocs(otherTeam)], [{ Rules: 'two' }, { Rules: 'three' }])

    await share(opened, true, app)
    assert.equal(await idOf(opened, TEAM_RULES), id)
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['2 user Rules: two', '1 user Rules: one'])
    assert.deepEqual(await deleted(opened), ['team: Gone (deleted)'])
    assert.deepEqual(await store.find(projectId, here), { title: 'Rules', shared: true, deleted: false, hidden: 'other-folder' })
})

test('when the folder of the repository was renamed, the histories go on', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, root, app } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    done(await store.save(projectId, { title: 'Plan', text: 'one', shared: true }))
    const [rules, plan] = [await idOf(opened, TEAM_RULES), await idOf(opened, { title: 'Plan', shared: true })]
    const renamed = path.join(root, 'shop-web')
    await rename(app, renamed)
    await share(opened, true, renamed)
    // 还没有打开过，也知道就是它
    assert.deepEqual(await store.find(projectId, rules), { title: 'Rules', shared: true, deleted: false })
    assert.equal(await idOf(opened, TEAM_RULES), rules)
    // 接上以后，在外面改了也还是同一份
    await putFiles(path.join(renamed, '.agents', 'agent-home', 'docs'), { 'Rules.md': 'one more' })
    assert.equal(await idOf(opened, TEAM_RULES), rules)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }, { ...TEAM_RULES, text: 'one more' }))
    // 改过名以后、打开之前内容就变了的，说不准是不是同一篇
    await putFiles(path.join(renamed, '.agents', 'agent-home', 'docs'), { 'Plan.md': 'two' })
    assert.notEqual(await idOf(opened, { title: 'Plan', shared: true }), plan)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'two' }, { ...TEAM_RULES, text: 'one' }))
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['4 user Rules: two', '3 user Rules: one', '2 outside Rules: one more', '1 user Rules: one'])
})

test('after the folder of the repository was renamed, what was deleted can still be restored or deleted forever', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, root, app } = opened
    const ids: string[] = []
    for (const title of ['Gone', 'Secret', 'Away']) {
        done(await store.save(projectId, { title, text: title, shared: true }))
        ids.push(await idOf(opened, { title, shared: true }))
        if (title === 'Away') await rm(path.join(opened.team, 'Away.md'))
        else await store.delete(projectId, { title, shared: true })
    }
    const [gone = '', secret = '', away = ''] = ids
    const renamed = path.join(root, 'shop-web')
    await rename(app, renamed)
    await share(opened, true, renamed)
    assert.deepEqual(await deleted(opened), ['team: Away', 'team: Gone (deleted)', 'team: Secret (deleted)'])
    assert.deepEqual(await store.find(projectId, gone), { title: 'Gone', shared: true, deleted: true })
    await store.deleteForever(projectId, secret)
    for (const id of [gone, away]) done(await store.restore(projectId, id, 1))
    assert.deepEqual(await readDocs(path.join(renamed, '.agents', 'agent-home', 'docs')), { Away: 'Away', Gone: 'Gone' })
    // 以后就是新的文件夹的了，用的还是原来的历史
    assert.deepEqual([await idOf(opened, { title: 'Gone', shared: true }), await idOf(opened, { title: 'Away', shared: true })], [gone, away])
    assert.deepEqual(await deleted(opened), [])
})

test('when several earlier histories fit, the one of this folder goes on, then the latest', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, root, app, team } = opened
    const make = async (): Promise<string> => {
        done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
        return idOf(opened, TEAM_RULES)
    }
    await make()
    await store.delete(projectId, TEAM_RULES)
    // 在 App 里删掉以后又新建同名的，算两篇
    done(await store.save(projectId, { ...TEAM_RULES, text: 'other' }))
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }, { ...TEAM_RULES, text: 'other' }))
    const latest = await idOf(opened, TEAM_RULES)
    await store.delete(projectId, TEAM_RULES)
    await putFiles(team, { 'Rules.md': 'one' })
    assert.equal(await idOf(opened, TEAM_RULES), latest)

    // 文件夹改了名，在新的里又有一份更早的
    await store.delete(projectId, TEAM_RULES)
    const renamed = path.join(root, 'shop-web')
    await rename(app, renamed)
    await share(opened, true, renamed)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'here' }))
    const here = await idOf(opened, TEAM_RULES)
    assert.notEqual(here, latest)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }, { ...TEAM_RULES, text: 'here' }))
    await store.delete(projectId, TEAM_RULES)
    await putFiles(path.join(renamed, '.agents', 'agent-home', 'docs'), { 'Rules.md': 'one' })
    assert.equal(await idOf(opened, TEAM_RULES), here)
})

test('the main folder can be a link: the histories and the bots go by the real path', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, root, app, team } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    const id = await idOf(opened, TEAM_RULES)
    const link = path.join(root, 'link')
    await symlink(app, link, 'junction')
    await share(opened, true, link)
    assert.equal(await idOf(opened, TEAM_RULES), id)
    // 恢复的会话拿到的是真实路径
    for (const [index, mainFolder] of [app, link].entries()) {
        const created = await store.create(projectId, { title: `New ${index}`, text: 'a' }, BOT, { mainFolder, for: 'team' })
        assert.ok(created.ok && created.doc.shared, mainFolder)
        assert.ok((await store.edit(projectId, `New ${index}`, 'a', 'b', BOT, { mainFolder, for: 'team' })).ok)
    }
    assert.deepEqual(await readDocs(team), { Rules: 'one', 'New 0': 'b', 'New 1': 'b' })
    assert.equal((await store.forAgent(projectId)).teamFolder, team)
})

/* ---------- 挪动 ---------- */

test('moving a doc keeps its time, its history and every byte, and moving it again undoes it', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, folder, team } = opened
    const raw = '\ufeffone\r\ntwo\r\n'
    await putFiles(folder, { 'Rules.md': raw })
    // 换算成秒以后有误差的一个时间，看得出有没有少一毫秒。文件的时间常常还有不到一毫秒的部分
    const time = 1_766_561_407_001
    await utimes(path.join(folder, 'Rules.md'), (time + 0.3) / 1000, (time + 0.3) / 1000)
    const id = await idOf(opened, RULES)
    const history = await store.readHistory(projectId, RULES)
    const { items } = await store.list(projectId)

    for (let round = 1; round <= 2; round++) {
        const shared = done(await store.move(projectId, RULES))
        assert.deepEqual(shared, { ...TEAM_RULES, updatedAt: time })
        assert.deepEqual([await readDocs(team), await readDocs(folder)], [{ Rules: raw }, {}])
        assert.deepEqual((await store.list(projectId)).items, [shared])
        // 文件自己的时间也是，App 重新打开以后也不变
        assert.equal(Math.floor((await stat(path.join(team, 'Rules.md'))).mtimeMs), time)
        assert.deepEqual(await store.readHistory(projectId, TEAM_RULES), history)
        assert.deepEqual(await store.find(projectId, id), { title: 'Rules', shared: true, deleted: false })
        await assert.rejects(store.readHistory(projectId, RULES), /no longer exists/)
        assert.deepEqual(await deleted(opened), [])

        assert.deepEqual(done(await store.move(projectId, TEAM_RULES)), { title: 'Rules', updatedAt: time })
        assert.deepEqual([await readDocs(team), await readDocs(folder)], [{}, { Rules: raw }])
        assert.deepEqual((await store.list(projectId)).items, items)
        assert.deepEqual(await store.readHistory(projectId, RULES), history)
        assert.deepEqual(await store.find(projectId, id), { title: 'Rules', deleted: false })
    }
})

test('saving a doc of the team keeps the line ends and the mark at the start that it had, so git shows only what changed', async (t) => {
    const { store, projectId, team, folder } = await openSharedDocs(t)
    const save = async (doc: DocRef, before: string, text: string): Promise<void> => void done(await store.save(projectId, { ...doc, text }, { ...doc, text: before }))
    await putFiles(team, { 'Rules.md': '\ufeffone\r\ntwo\r\n', 'Mixed.md': 'one\r\ntwo\nthree', 'Plain.md': 'one\ntwo' })
    await save(TEAM_RULES, 'one\ntwo\n', 'one\n2\nthree\n')
    await save({ title: 'Mixed', shared: true }, 'one\ntwo\nthree', 'one\n2\nthree')
    await save({ title: 'Plain', shared: true }, 'one\ntwo', 'one\n2')
    assert.deepEqual(await readDocs(team), { Rules: '\ufeffone\r\n2\r\nthree\r\n', Mixed: 'one\n2\nthree', Plain: 'one\n2' })
    // bot 改的也一样，再保存一次不会说在别处改过
    assert.ok((await store.edit(projectId, 'Rules', '2\nthree', '2\n3', BOT, { mainFolder: path.dirname(path.dirname(path.dirname(team))), for: 'team' })).ok)
    await save(TEAM_RULES, 'one\n2\n3\n', 'one\n')
    assert.equal((await readDocs(team)).Rules, '\ufeffone\r\n')
    // 自己的和以前一样，都换成 \n
    await putFiles(folder, { 'Mine.md': '\ufeffone\r\ntwo' })
    await save({ title: 'Mine' }, 'one\ntwo', 'one\n2')
    assert.equal((await readDocs(folder)).Mine, 'one\n2')
})

test('a doc whose name Windows cannot have does not get into the repository', { skip: process.platform === 'win32' }, async (t) => {
    const { store, projectId, team, folder } = await openSharedDocs(t)
    // 用户自己放进来的，在 App 里起不出这样的名字
    await putFiles(folder, { 'What?.md': 'one', 'con.md': 'two' })
    assert.equal(errorOf(await store.move(projectId, { title: 'What?' })), 'A title cannot contain / \\ : * ? " < > or |. Rename this doc first.')
    assert.equal(errorOf(await store.move(projectId, { title: 'con' })), 'This title cannot be used as a file name. Rename this doc first.')
    assert.deepEqual(await readDocs(folder), { 'What?': 'one', con: 'two' })
    assert.equal(existsSync(team), false)
    // 队友放进来的能拿出来
    await putFiles(team, { 'Why?.md': 'three' })
    done(await store.move(projectId, { title: 'Why?', shared: true }))
    assert.deepEqual(await readDocs(team), {})
})

test('a doc of the team whose file has a newer time keeps the time of its text when it is moved', async (t) => {
    const { store, projectId, team } = await openSharedDocs(t)
    await putFiles(team, { 'Rules.md': 'one' })
    await setTime(team, 'Rules', 1_000)
    await store.list(projectId)
    await setTime(team, 'Rules', 2_000)
    assert.equal(done(await store.move(projectId, TEAM_RULES)).updatedAt, 1_000_000)
    assert.equal((await store.list(projectId)).items[0]?.updatedAt, 1_000_000)
})

test('what was changed outside is kept in the history before a doc is moved', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, folder } = opened
    done(await store.save(projectId, { ...RULES, text: 'one' }))
    await putFiles(folder, { 'Rules.md': 'two' })
    done(await store.move(projectId, RULES))
    assert.deepEqual(await showHistory(opened, TEAM_RULES), ['2 outside Rules: two', '1 user Rules: one'])
    assert.equal(errorOf(await store.move(projectId, RULES)), 'This doc no longer exists.')
    for (const title of ['../../project', '..', '']) for (const shared of [undefined, true] as const) assert.equal((await store.move(projectId, { title, shared })).ok, false)
})

test('a title that belonged to a doc that is away is taken over by the one that is moved there', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team } = opened
    done(await store.save(projectId, { ...TEAM_RULES, text: 'old' }))
    const old = await idOf(opened, TEAM_RULES)
    await rm(path.join(team, 'Rules.md'))
    done(await store.save(projectId, { ...RULES, text: 'mine' }))
    const mine = await idOf(opened, RULES)
    done(await store.move(projectId, RULES))
    assert.equal(await idOf(opened, TEAM_RULES), mine)
    assert.deepEqual(await deleted(opened), ['team: Rules'])
    assert.deepEqual(await store.find(projectId, old), { title: 'Rules', shared: true, deleted: true })
})

test('a history that cannot be written keeps the doc where it is', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, folder, team, historyFolder } = opened
    done(await store.save(projectId, { ...RULES, text: 'one' }))
    await rename(historyFolder, `${historyFolder}-away`)
    await writeFile(historyFolder, 'not a folder')
    const warnings = muteConsole(t, 'warn')
    assert.deepEqual(await store.move(projectId, RULES), {
        ok: false,
        error: 'This doc could not be moved, because its history could not be saved first. Check that you can open the .agent-home folder in your home folder, then try again.',
    })
    assert.ok(warnings() > 0)
    assert.deepEqual(await readDocs(folder), { Rules: 'one' })
    assert.equal(existsSync(team), false)
})

/** 每次读完 target 以后马上做一件事，就像别的程序正好在这时候写了东西。一共做一次 */
function rightAfterReading(t: TestContext, name: 'readFile' | 'readdir', target: string, act: () => Promise<void>): void {
    const original = fs[name] as (...args: unknown[]) => Promise<unknown>
    let isDone = false
    const followed = async (...args: unknown[]): Promise<unknown> => {
        const result = await original(...args)
        if (args[0] === target && !isDone) {
            isDone = true
            await act()
        }
        return result
    }
    t.mock.method(fs, name, followed as never)
    applyFsMocks(t)
}

/** 第一次换上 target 这个文件以后，马上做 act */
function rightAfterReplacing(t: TestContext, target: string, act: () => Promise<void>): void {
    const original = fs.rename
    let isDone = false
    t.mock.method(fs, 'rename', async (from: string, to: string) => {
        await original(from, to)
        if (to !== target || isDone) return
        isDone = true
        await act()
    })
    applyFsMocks(t)
}

test('what another program writes while a doc is moved is not lost', async (t) => {
    await t.test('into the doc itself', async (t) => {
        const opened = await openSharedDocs(t)
        const { store, projectId, folder, team } = opened
        done(await store.save(projectId, { ...RULES, text: 'one' }))
        rightAfterReading(t, 'readFile', path.join(folder, 'Rules.md'), () => writeFile(path.join(folder, 'Rules.md'), 'theirs'))
        done(await store.move(projectId, RULES))
        assert.deepEqual([await readDocs(folder), await readDocs(team)], [{}, { Rules: 'theirs' }])
        assert.deepEqual(await showHistory(opened, TEAM_RULES), ['2 outside Rules: theirs', '1 user Rules: one'])
    })
    await t.test('into the place it is moved to', async (t) => {
        const { store, projectId, folder, team } = await openSharedDocs(t)
        await mkdir(team, { recursive: true })
        done(await store.save(projectId, { ...RULES, text: 'one' }))
        rightAfterReading(t, 'readdir', team, () => writeFile(path.join(team, 'Rules.md'), 'theirs'))
        assert.match(errorOf(await store.move(projectId, RULES)), /^Shared already has/)
        assert.deepEqual([await readDocs(folder), await readDocs(team)], [{ Rules: 'one' }, { Rules: 'theirs' }])
    })
    await t.test('into the doc after its copy was written', async (t) => {
        const opened = await openSharedDocs(t)
        const { store, projectId, folder, team } = opened
        done(await store.save(projectId, { ...RULES, text: 'one' }))
        rightAfterReplacing(t, path.join(team, 'Rules.md'), () => writeFile(path.join(folder, 'Rules.md'), 'theirs'))
        done(await store.move(projectId, RULES))
        assert.deepEqual([await readDocs(folder), await readDocs(team)], [{}, { Rules: 'theirs' }])
        assert.deepEqual(await showHistory(opened, TEAM_RULES), ['2 outside Rules: theirs', '1 user Rules: one'])
    })
    await t.test('into the copy that was just written', async (t) => {
        const opened = await openSharedDocs(t)
        const { store, projectId, folder, team } = opened
        done(await store.save(projectId, { ...RULES, text: 'one' }))
        rightAfterReplacing(t, path.join(team, 'Rules.md'), () => writeFile(path.join(team, 'Rules.md'), 'theirs'))
        // 那一份已经不是这一篇了，所以原来的不能删
        assert.match(errorOf(await store.move(projectId, RULES)), /^Shared already has/)
        assert.deepEqual([await readDocs(folder), await readDocs(team)], [{ Rules: 'one' }, { Rules: 'theirs' }])
        assert.deepEqual(await showHistory(opened, RULES), ['1 user Rules: one'])
        assert.deepEqual(await showHistory(opened, TEAM_RULES), ['1 outside Rules: theirs'])
    })
})

test('a disk that cannot change the time of a file does not stop a doc from being moved', async (t) => {
    const { store, projectId, team, folder } = await openSharedDocs(t)
    await putFiles(folder, { 'Rules.md': 'one' })
    await setTime(folder, 'Rules', 1_000)
    t.mock.method(fs, 'utimes', () => Promise.reject(new Error('Not supported.')))
    applyFsMocks(t)
    const warnings = muteConsole(t, 'warn')
    assert.equal(done(await store.move(projectId, RULES)).updatedAt, 1_000_000)
    assert.equal(warnings(), 1)
    assert.deepEqual(await readDocs(team), { Rules: 'one' })
    // 自己的只有文件的时间可以用，返回的要和列表里的一样
    assert.deepEqual([done(await store.move(projectId, TEAM_RULES))], (await store.list(projectId)).items)
})

/* ---------- 跟着团队的项目 ---------- */

test('a project that only followed the team keeps sharing after its last shared doc is gone', async (t) => {
    const acts: Record<string, (store: DocStore, projectId: string) => Promise<unknown>> = {
        moving: (store, projectId) => store.move(projectId, TEAM_RULES),
        deleting: (store, projectId) => store.delete(projectId, TEAM_RULES),
        changing: async (store, projectId) => done(await store.save(projectId, { ...TEAM_RULES, text: 'two' }, { ...TEAM_RULES, text: 'one' })),
    }
    for (const [what, act] of Object.entries(acts)) {
        const workspace = await createWorkspace(t)
        const projectId = await createProject(workspace)
        const { app, projects } = workspace
        const team = path.join(app, '.agents', 'agent-home', 'docs')
        await putFiles(team, { 'Rules.md': 'one' })
        const store = new DocStore(projects, async () => [])
        // 只是看，或者只改自己的，不算选过
        await store.read(projectId, TEAM_RULES)
        done(await store.save(projectId, { title: 'Mine', text: '' }))
        assert.equal((await store.edit(projectId, 'Rules', 'one', 'x', BOT, { mainFolder: app, for: 'me' })).ok, false)
        await rename(path.join(app, '.agents'), path.join(app, 'away'))
        assert.equal((await store.list(projectId)).sharing, false, what)
        await rename(path.join(app, 'away'), path.join(app, '.agents'))

        await act(store, projectId)
        await rm(team, { recursive: true })
        assert.equal((await store.list(projectId)).sharing, true, what)
        assert.equal((await new ProjectStore(workspace.dataDir).get(projectId))?.shared, true, what)
    }
})

/* ---------- 给 agent 的列表 ---------- */

test('the agent gets one part for each place, with the folder, and nothing for an empty place', async (t) => {
    const opened = await openSharedDocs(t)
    const { store, projectId, team, folder, app } = opened
    assert.deepEqual(await store.forAgent(projectId), { text: '', sharing: true, teamFolder: team })
    const at = (ms: number): number => new Date(2026, 11, 24, 15, 30, 7, ms).getTime() / 1000
    const files: [string, string, number][] = [[team, 'Rules', at(42)], [team, 'Checklist', at(0)], [folder, 'Zebra', at(1)], [folder, 'Rules', at(2)]]
    for (const [place, title, time] of files) {
        await putFiles(place, { [`${title}.md`]: title })
        await utimes(path.join(place, `${title}.md`), time + 0.0005, time + 0.0005)
    }
    const ours = `Shared with the team, in the folder ${team}:\n- 2026-12-24 15:30:07.000 Checklist.md\n- 2026-12-24 15:30:07.042 Rules.md`
    const mine = `Only for this user, in the folder ${folder}:\n- 2026-12-24 15:30:07.002 Rules.md\n- 2026-12-24 15:30:07.001 Zebra.md`
    assert.equal((await store.forAgent(projectId)).text, `${ours}\n\n${mine}`)
    await rm(folder, { recursive: true })
    assert.equal((await store.forAgent(projectId)).text, ours)
    // 挪过去以后，文字就不一样了
    done(await store.move(projectId, TEAM_RULES))
    assert.equal(
        (await store.forAgent(projectId)).text,
        `Shared with the team, in the folder ${team}:\n- 2026-12-24 15:30:07.000 Checklist.md\n\nOnly for this user, in the folder ${folder}:\n- 2026-12-24 15:30:07.042 Rules.md`,
    )
    await share(opened, false)
    assert.deepEqual(await store.forAgent(projectId), { text: '- 2026-12-24 15:30:07.042 Rules.md', sharing: false })
    assert.deepEqual(await readDocs(path.join(app, '.agents', 'agent-home', 'docs')), { Checklist: 'Checklist' })
})

test('the docs and their folder are read together, even when the main folder is changed right then', async (t) => {
    const { store, projects, projectId, team, root } = await openSharedDocs(t)
    done(await store.save(projectId, { ...TEAM_RULES, text: 'one' }))
    const other = path.join(root, 'other')
    await mkdir(other)
    const reading = store.forAgent(projectId)
    // 紧跟在后面排队。再去问一次项目的话，问到的是换了以后的
    const changing = projects.withProject(projectId, (_folder, project) => projects.keepSharing({ ...project, folders: [other] }))
    const { get } = projects
    t.mock.method(projects, 'get', async (id: string) => {
        await changing
        return get.call(projects, id)
    })
    const { text, teamFolder } = await reading
    assert.equal(teamFolder, team)
    assert.match(text, /^Shared with the team, in the folder [^\n]*:\n- [^\n]* Rules\.md$/)
    assert.ok(text.includes(`in the folder ${team}:`))
    await changing
    assert.deepEqual(await store.forAgent(projectId), { text: '', sharing: true, teamFolder: path.join(other, '.agents', 'agent-home', 'docs') })
})

test('isDocRef and isDoc reject what the page should never send', () => {
    assert.equal(isDocRef({ title: '' }), true)
    assert.equal(isDocRef({ title: 'Rules', shared: true }), true)
    assert.equal(isDocRef({ title: 'Rules', shared: undefined }), true)
    assert.equal(isDoc({ title: 'Rules', shared: true, text: '' }), true)
    for (const bad of [undefined, null, 'Rules', [], {}, { title: 1 }, { title: 'Rules', shared: false }, { title: 'Rules', shared: 'yes' }, { shared: true }]) {
        assert.equal(isDocRef(bad), false)
        assert.equal(isDoc(typeof bad === 'object' && bad ? { ...bad, text: '' } : bad), false)
    }
})
