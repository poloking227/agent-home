import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { PullRequestReader } from '../src/pullRequestReader.ts'
import { SessionStore } from '../src/sessionStore.ts'
import type { HistoryEntry } from '../src/savedSession.ts'
import { openRepository } from './gitHelpers.ts'
import { createProject, muteConsole } from './helpers.ts'
import { checkRun, fakeGithub, node, rules } from './pullRequestHelpers.ts'

const CHAT = '11111111-1111-1111-1111-111111111111'
const OTHER = '22222222-2222-2222-2222-222222222222'

/** 一个项目，文件夹是 GitHub 上的 acme/web */
async function open(t: TestContext) {
    const opened = await openRepository(t)
    if (!opened) {
        t.skip('git is not installed.')
        return undefined
    }
    const { app, git, projects, dataDir } = opened
    git('commit', '--allow-empty', '-m', 'first')
    git('remote', 'add', 'origin', 'git@github.com:acme/web.git')
    const projectId = await createProject(opened)
    const sessions = new SessionStore(projects)
    const github = fakeGithub({ 'acme/web': { nodes: [] } })
    const create = () => new PullRequestReader({ projects, sessions, gh: github.gh })
    return {
        ...opened,
        projectId,
        github: github.state,
        reader: create(),
        /** 相当于关掉 App 再打开 */
        reopen: create,
        file: path.join(dataDir, 'projects', projectId, 'pull-requests.json'),
        /** 一个会话和它做过的事 */
        chat: async (id: string, updatedAt: number, ...entries: HistoryEntry[]) => {
            await sessions.create(projectId, { id, botId: 'general', agentId: 'codex', title: 'hi', folders: [app], permissionMode: 'ask', updatedAt, agentSessionId: id }, { type: 'user', text: 'hi' })
            const recorder = sessions.recorder(projectId, id)
            for (const entry of entries) recorder.add(entry)
            return recorder
        },
        worked: (branch: string, at = Date.UTC(2026, 11, 21)): HistoryEntry => ({ type: 'branches_worked', folder: app, branches: [branch], at }),
    }
}

test('lists the open ones, and matches them with chats', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, app, chat, worked, git } = opened
    github.repositories['acme/web'] = { nodes: [node(7, { headRefName: 'louder', checks: [checkRun('lint', 'FAILURE')] }), node(8, { author: { login: 'li' } }), node(5, { state: 'MERGED' })] }
    await chat(CHAT, 1, worked('louder'))
    await chat(OTHER, 2, worked('main'), worked('louder'))
    assert.deepEqual(await reader.read(projectId), { items: [], listed: [], more: [], hidden: [], chats: [], onGithub: true, several: false })
    assert.equal(github.asked.length, 0)
    const { items, listed, chats, listedAt, problem } = await reader.refresh(projectId, { list: true })
    assert.deepEqual(items.map(({ number, by }) => [number, by]), [[7, undefined], [8, 'li']])
    assert.deepEqual(listed, ['acme/web#7', 'acme/web#8'])
    // 最近聊过的在前。大家共用的分支上的提交不算
    assert.deepEqual(chats, [OTHER, CHAT].map((sessionId) => ({ sessionId, key: 'acme/web#7', folder: app, branch: 'main' })))
    assert.ok(listedAt !== undefined && problem === undefined)
    git('checkout', '-q', '-b', 'louder')
    assert.equal((await reader.read(projectId)).chats[0]?.branch, 'louder')
})

test('keeps what it read last time when GitHub cannot be reached, also after a restart', async (t) => {
    const opened = await open(t)
    if (!opened) return
    muteConsole(t, 'warn')
    const { reader, projectId, github, reopen, file } = opened
    github.repositories['acme/web'] = { nodes: [node(7)] }
    const first = await reader.refresh(projectId, { list: true })
    for (const [down, problem] of [['offline', 'failed'], ['signed-out', 'signed-out'], ['no-gh', 'no-gh']] as const) {
        github.down = down
        assert.deepEqual(await reader.refresh(projectId, { list: true }), { ...first, problem, listProblem: problem })
    }
    assert.deepEqual(await reopen().read(projectId), first)
    // 坏了就当作没有读过
    const saved = JSON.parse(await readFile(file, 'utf8')) as { items: object[] }
    for (const text of ['{', JSON.stringify({ ...saved, version: 0 }), JSON.stringify({ ...saved, items: [{ ...saved.items[0], checks: null }] }), JSON.stringify({ ...saved, items: [{ ...saved.items[0], reviews: [{ who: 'li', said: 'nonsense' }] }] }), JSON.stringify({ ...saved, folders: [['/app', { repository: 7 }]] })]) {
        await writeFile(file, text)
        assert.deepEqual((await reopen().read(projectId)).items, [])
    }
    github.down = undefined
    assert.equal((await reader.refresh(projectId, { list: true })).problem, undefined)
})

test('a chat finds the pull request opened later, and keeps it after it is merged', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, chat, worked, app } = opened
    const recorder = await chat(CHAT, 1, worked('louder'))
    assert.deepEqual((await reader.refresh(projectId, { chat: CHAT })).chats, [])
    const thread = { isResolved: false, path: 'a.ts', line: 1, comments: { nodes: [{ author: { login: 'li' }, bodyText: 'Trim it.', url: 'https://github.com/acme/web/pull/7#r1' }] } }
    const pr = node(7, { headRefName: 'louder', threads: [thread] })
    github.repositories['acme/web'] = { nodes: [pr] }
    const found = await reader.refresh(projectId, { chat: CHAT })
    assert.deepEqual(found.chats.map(({ key }) => key), ['acme/web#7'])
    // 按分支找到的没有评论的内容，要再按编号问一次
    assert.equal(found.items[0]?.comments?.[0]?.text, 'Trim it.')
    // 读列表时没有问，条数没变就接着用
    assert.equal((await reader.refresh(projectId, { list: true })).items[0]?.comments?.length, 1)
    // 别的会话里没有
    await chat(OTHER, 2, worked('quieter'))
    assert.deepEqual((await reader.refresh(projectId, { list: true })).chats.map(({ sessionId }) => sessionId), [CHAT])

    // 列表里没有了，再问一次才知道是合并了
    Object.assign(pr, { state: 'MERGED', closedAt: '2026-12-24T12:00:00Z' })
    const merged = await reader.refresh(projectId, { list: true })
    assert.deepEqual([merged.listed, merged.items.map(({ state, closedBy }) => [state, closedBy]), merged.chats.length], [[], [['merged', 'li']], 1])
    // 合并了的不用再问
    github.asked.length = 0
    await reader.refresh(projectId, { chat: CHAT })
    assert.equal(github.asked.length, 0)
    // 又往同一个分支上提交，是下一个 PR 的
    recorder.add(worked('louder', Date.UTC(2026, 11, 25)))
    github.repositories['acme/web'].nodes.push(node(9, { headRefName: 'louder', createdAt: '2026-12-26T10:00:00Z' }))
    assert.deepEqual((await reader.refresh(projectId, { chat: CHAT })).chats, [7, 9].map((number) => ({ sessionId: CHAT, key: `acme/web#${number}`, folder: app, branch: 'main' })))
})

test('one that was read later is not replaced by an older answer', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { projects, projectId, github, chat, worked } = opened
    await chat(CHAT, 1, worked('louder'))
    const pr = node(7, { headRefName: 'louder' })
    github.repositories['acme/web'] = { nodes: [pr] }
    const { gh } = fakeGithub(github.repositories)
    let release = (): void => {}
    // 列表先问、后到：答案是合并之前的
    const slow = new PullRequestReader({
        projects,
        sessions: new SessionStore(projects),
        gh: async (args, timeout) => {
            const answer = await gh(args, timeout)
            if (args.some((arg) => arg.startsWith('mine='))) await new Promise<void>((resolve) => (release = resolve))
            return answer
        },
    })
    const listing = slow.refresh(projectId, { list: true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    Object.assign(pr, { state: 'MERGED', closedAt: '2026-12-24T12:00:00Z' })
    await slow.refresh(projectId, { chat: CHAT })
    release()
    assert.deepEqual((await listing).items.map(({ state }) => state), ['merged'])
})

test('a list that could not be read stays marked when one pull request can be', async (t) => {
    const opened = await open(t)
    if (!opened) return
    muteConsole(t, 'warn')
    const { reader, projectId, github, chat, worked } = opened
    github.repositories['acme/web'] = { nodes: [node(7, { headRefName: 'louder' })] }
    await chat(CHAT, 1, worked('louder'))
    await reader.refresh(projectId, { list: true })
    github.down = 'offline'
    await reader.refresh(projectId, { list: true })
    // 没有什么要问的，不知道连上了没有
    assert.deepEqual([(await reader.refresh(projectId, { chat: OTHER })).problem], ['failed'])
    github.down = undefined
    const { problem, listProblem } = await reader.refresh(projectId, { keys: ['acme/web#7'] })
    assert.deepEqual([problem, listProblem], [undefined, 'failed'])
    assert.equal((await reader.refresh(projectId, { list: true })).listProblem, undefined)
})

test('a pull request opened in the app is known by its number, wherever the folder goes', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, chat, app, reopen } = opened
    github.repositories['acme/web'] = { nodes: [node(7, { headRefName: 'dev' })] }
    await chat(CHAT, 1, { type: 'git_done', id: '1', folder: app, branch: 'dev', did: 'pull_request', url: 'https://github.com/acme/web/pull/7', into: 'main' })
    assert.deepEqual((await reader.refresh(projectId, { chat: CHAT })).chats, [{ sessionId: CHAT, key: 'acme/web#7', folder: app, branch: 'main' }])
    await rm(path.join(app, '.git'), { recursive: true, force: true })
    const { chats, onGithub } = await reopen().read(projectId)
    assert.deepEqual([chats, onGithub], [[{ sessionId: CHAT, key: 'acme/web#7', folder: app }], false])
})

test('a pull request stays in the repository it was opened in when the remote changes', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, chat, app, git } = opened
    github.repositories['acme/web'] = { nodes: [node(7, { title: 'Right' })] }
    github.repositories['other/web'] = { nodes: [node(7, { title: 'Wrong' })] }
    await chat(CHAT, 1, { type: 'git_done', id: '1', folder: app, branch: 'louder', did: 'pull_request', url: 'https://github.com/acme/web/pull/7', into: 'main' })
    git('remote', 'set-url', 'origin', 'git@github.com:other/web.git')
    const { items, chats, several } = await reader.refresh(projectId, { chat: CHAT })
    assert.deepEqual([items.map(({ title }) => title), chats.map(({ key }) => key), several], [['Right'], ['acme/web#7'], true])
})

test('a closed one can be opened again', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, chat, worked } = opened
    const pr = node(7, { headRefName: 'louder', state: 'CLOSED', closedAt: '2026-12-24T12:00:00Z' })
    github.repositories['acme/web'] = { nodes: [pr] }
    await chat(CHAT, 1, worked('louder'))
    assert.equal((await reader.refresh(projectId, { chat: CHAT })).items[0]?.state, 'closed')
    Object.assign(pr, { state: 'OPEN', closedAt: null })
    assert.equal((await reader.refresh(projectId, { chat: CHAT })).items[0]?.state, undefined)
})

test('forgets the closed ones no chat needs, and only asks about ones it knows', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github } = opened
    const pr = node(7)
    github.repositories['acme/web'] = { nodes: [pr, node(8)] }
    await reader.refresh(projectId, { list: true })
    pr.state = 'CLOSED'
    assert.deepEqual((await reader.refresh(projectId, { keys: ['acme/web#7', 'evil/repo#1'] })).items.map(({ state }) => state), ['closed', undefined])
    assert.ok(!github.asked.flat().some((arg) => arg.includes('evil')))
    assert.deepEqual((await reader.refresh(projectId, { list: true })).items.map(({ number }) => number), [8])
})

test('says which repositories have nothing to show', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, git } = opened
    const hidden = async () => (await reader.refresh(projectId, { list: true })).hidden
    github.repositories['acme/web'] = { nodes: [], denied: true }
    assert.deepEqual(await hidden(), [{ repo: 'web', why: 'denied' }])
    github.repositories['acme/web'] = { nodes: [], parent: 'upstream/web' }
    assert.deepEqual(await hidden(), [{ repo: 'web', why: 'fork', where: 'upstream/web' }])
    github.repositories['acme/web'] = { nodes: [], total: 0 }
    assert.deepEqual(await hidden(), [])
    git('remote', 'set-url', 'origin', 'git@git.example.com:acme/web.git')
    const elsewhere = await reader.refresh(projectId, { list: true })
    assert.deepEqual([elsewhere.hidden, elsewhere.onGithub], [[{ repo: 'app', why: 'elsewhere', where: 'git.example.com' }], false])
})

test('knows whether an opened one can be merged, also after the list is read again', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, chat, worked } = opened
    const pr = node(7, { headRefName: 'louder' })
    github.repositories['acme/web'] = { nodes: [pr] }
    await chat(CHAT, 1, worked('louder'))
    // 列表里不问，会话里刚按分支找到的，接着问一次
    assert.equal((await reader.refresh(projectId, { list: true })).items[0]?.merge, undefined)
    const merge = { commits: 1, methods: ['merge'] }
    assert.deepEqual((await reader.refresh(projectId, { chat: CHAT })).items[0]?.merge, merge)
    assert.deepEqual((await reader.refresh(projectId, { list: true })).items[0]?.merge, merge)
    // 又推了新的，原来问到的不算了
    pr.headRefOid = 'newer'
    const [item] = (await reader.refresh(projectId, { list: true })).items
    assert.deepEqual([item?.head, item?.merge], ['newer', undefined])
})

test('knows which branches other pull requests still use, without asking every time', async (t) => {
    const opened = await open(t)
    if (!opened) return
    muteConsole(t, 'warn')
    const { reader, projectId, github, reopen } = opened
    github.repositories['acme/web'] = { nodes: [node(7, { headRefName: 'staging' }), node(8, { baseRefName: 'staging', state: 'MERGED' }), node(9), node(10, { headRefName: 'twice' }), node(11, { headRefName: 'twice', baseRefName: 'release' })] }
    await reader.refresh(projectId, { list: true })
    const keys = ['acme/web#7', 'acme/web#9', 'acme/web#10']
    const read = async () => (await reader.refresh(projectId, { keys })).items.map(({ lasting }) => lasting).slice(0, 3)
    const asked = () => github.asked.filter((args) => args.some((arg) => arg.includes('u0:'))).length
    assert.deepEqual([await read(), asked()], [['used', undefined, 'open'], 1])
    assert.deepEqual([await read(), asked()], [['used', undefined, 'open'], 1])
    assert.deepEqual((await reopen().read(projectId)).items.map(({ lasting }) => lasting), ['used', undefined, 'open', undefined])
    // 问不到的时候留着以前知道的，也不会等两次
    github.usesDenied = true
    const again = reopen()
    assert.deepEqual((await again.refresh(projectId, { keys })).items.map(({ lasting }) => lasting).slice(0, 3), ['used', undefined, 'open'])
    assert.equal(asked(), 2)
})

test('finds the folders and chats of a pull request, and never shows a merged one as open again', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, chat, worked, app, reopen } = opened
    github.repositories['acme/web'] = { nodes: [node(7, { headRefName: 'louder' })] }
    await chat(CHAT, 1, worked('louder'))
    const { items } = await reader.refresh(projectId, { list: true })
    const found = await reader.find(projectId, 'acme/web#7')
    assert.deepEqual([found?.folders.map(({ root, branch }) => [root, branch]), found?.chats.map(({ sessionId }) => sessionId)], [[[app, 'main']], [CHAT]])
    assert.equal(await reader.find(projectId, 'acme/web#8'), undefined)
    const [pr] = items
    assert.ok(pr)
    const after = await reader.put(projectId, { ...pr, state: 'merged', closedBy: '', readAt: Date.now() })
    assert.equal(after.items[0]?.state, 'merged')
    // GitHub 有时要过一会儿才改过来
    assert.equal((await reader.refresh(projectId, { keys: ['acme/web#7'] })).items[0]?.state, 'merged')
    assert.equal((await reopen().read(projectId)).items[0]?.state, 'merged')
})

test('reads all of a merged one that a chat finds by its branch, so that shared branches are known', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { reader, projectId, github, chat, worked } = opened
    github.repositories['acme/web'] = { nodes: [node(7, { headRefName: 'staging', state: 'MERGED', closedAt: '2026-12-25T10:00:00Z', ...rules({ head: { rules: { nodes: [{ type: 'DELETION' }] } } }) })] }
    await chat(CHAT, 1, worked('staging'))
    const [item] = (await reader.refresh(projectId, { chat: CHAT })).items
    assert.deepEqual([item?.state, item?.head, item?.lasting], ['merged', 'head-7', 'shared'])
})
