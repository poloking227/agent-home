import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { BOT_ICONS, type BotDraft } from '../src/bot.ts'
import { BotStore, isBotDraft } from '../src/botStore.ts'
import { createProject, createWorkspace, muteConsole } from './helpers.ts'

const DRAFT: BotDraft = { name: 'Reviewer', icon: 'glasses', instructions: 'Review the code.', agentId: 'antigravity', permissionMode: 'auto' }

test('every project starts with General', async (t) => {
    const workspace = await createWorkspace(t)
    const bots = await new BotStore(workspace.projects).list(await createProject(workspace))
    assert.deepEqual(
        bots.map(({ id, icon, builtIn, permissionMode }) => ({ id, icon, builtIn, permissionMode })),
        [{ id: 'general', icon: 'classic', builtIn: true, permissionMode: 'ask' }],
    )
})

test('General runs on the agent that is installed, asked again each time', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects, async () => 'antigravity')
    assert.equal((await store.list(projectId))[0]?.agentId, 'antigravity')
    assert.equal((await store.get(projectId, 'general'))?.agentId, 'antigravity')
})

test('a bot saved before there was a choice of agents runs on Codex', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects)
    const saved = await store.save(projectId, DRAFT)
    assert.ok(saved.ok)
    const file = path.join(workspace.dataDir, 'projects', projectId, 'bots', `${saved.bot.id}.json`)
    const { agentId, ...old } = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    assert.equal(agentId, 'antigravity')
    await writeFile(file, JSON.stringify(old))
    assert.equal((await store.get(projectId, saved.bot.id))?.agentId, 'codex')
    // 网页传来的一定要写明，也只能是支持的
    assert.ok(isBotDraft(DRAFT))
    assert.ok(!isBotDraft({ ...DRAFT, agentId: undefined }))
    assert.ok(!isBotDraft({ ...DRAFT, agentId: 'other' }))
})

test('General cannot be changed or deleted', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects)
    assert.deepEqual(await store.save(projectId, { ...DRAFT, id: 'general' }), { ok: false, error: 'This bot no longer exists.' })
    await store.delete(projectId, 'general')
    assert.equal((await store.list(projectId))[0]?.name, 'General')
})

test('a bot can be saved, changed and deleted', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects)
    const saved = await store.save(projectId, { ...DRAFT, name: ' Reviewer ', modelId: 'm1', effortId: 'low' })
    assert.ok(saved.ok)
    const { id } = saved.bot
    assert.deepEqual((await store.list(projectId))[1], { ...DRAFT, id, modelId: 'm1', effortId: 'low' })

    // 推理强度离开模型没有意义，去掉模型时要一起去掉
    assert.ok((await store.save(projectId, { ...DRAFT, id, modelId: ' ', effortId: 'low' })).ok)
    const changed = await store.get(projectId, id)
    assert.equal(changed?.modelId, undefined)
    assert.equal(changed?.effortId, undefined)

    await store.delete(projectId, id)
    assert.equal(await store.get(projectId, id), undefined)
})

test('a bot needs a name', async (t) => {
    const workspace = await createWorkspace(t)
    const saved = await new BotStore(workspace.projects).save(await createProject(workspace), { ...DRAFT, name: '  ' })
    assert.deepEqual(saved, { ok: false, error: 'Give the bot a name.' })
})

test('a deleted project is an error, not an empty project', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects)
    await workspace.projects.delete(projectId)
    await assert.rejects(store.list(projectId), /no longer exists/)
    assert.deepEqual(await store.save(projectId, DRAFT), { ok: false, error: 'This project no longer exists.' })
    assert.deepEqual(await readdir(path.join(workspace.dataDir, 'projects')), [])
})

test('deleting a bot cannot reach other files of the project', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    // 拼出来正好是 bots/../project.json，项目自己的文件
    await new BotStore(workspace.projects).delete(projectId, '../project')
    assert.ok(await workspace.projects.get(projectId))
})

test('fields added by hand are ignored, a broken file is skipped', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects)
    const [edited, broken] = [await store.save(projectId, DRAFT), await store.save(projectId, DRAFT)]
    assert.ok(edited.ok && broken.ok)
    const fileOf = (id: string) => path.join(workspace.dataDir, 'projects', projectId, 'bots', `${id}.json`)
    // builtIn 会让它变得不能修改和删除，不能从文件里读
    await writeFile(fileOf(edited.bot.id), JSON.stringify({ ...JSON.parse(await readFile(fileOf(edited.bot.id), 'utf8')), builtIn: true }))
    await writeFile(fileOf(broken.bot.id), '{}')

    const warnings = muteConsole(t, 'warn')
    const own = (await store.list(projectId)).slice(1)
    assert.deepEqual(
        own.map((bot) => bot.id),
        [edited.bot.id],
    )
    assert.equal('builtIn' in (own[0] ?? {}), false)
    assert.equal(warnings(), 1)
})

test('bots without a known icon get different ones, and their files stay as they are', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects)
    const fileOf = (id: string) => path.join(workspace.dataDir, 'projects', projectId, 'bots', `${id}.json`)
    const add = async (name: string, change?: object) => {
        const saved = await store.save(projectId, { ...DRAFT, name, icon: 'browser' })
        assert.ok(saved.ok)
        // createdAt 只精确到毫秒，连着建的可能相同，顺序就不一定了，所以写死
        const stored = { ...JSON.parse(await readFile(fileOf(saved.bot.id), 'utf8')), createdAt: `2026-01-01T00:00:0${name}`, ...change }
        await writeFile(fileOf(saved.bot.id), JSON.stringify(stored))
        return saved.bot.id
    }
    // 加图标之前建的没有 icon，JSON 里也就没有这一项
    const old = await add('1', { icon: undefined })
    await add('2')
    await add('3', { icon: 'unicorn' })
    const before = await readFile(fileOf(old), 'utf8')

    const icons = async () => (await store.list(projectId)).slice(1).map((bot) => bot.icon)
    assert.deepEqual(await icons(), ['server', 'browser', 'glasses'])
    assert.equal(await readFile(fileOf(old), 'utf8'), before)

    // 编辑保存以后就固定下来
    assert.ok((await store.save(projectId, { ...DRAFT, id: old, icon: 'fox' })).ok)
    assert.deepEqual(await icons(), ['fox', 'browser', 'server'])
})

test('icons repeat only after all of them are used', async (t) => {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new BotStore(workspace.projects)
    for (let i = 0; i < BOT_ICONS.length + 1; i++) {
        const saved = await store.save(projectId, DRAFT)
        assert.ok(saved.ok)
        const file = path.join(workspace.dataDir, 'projects', projectId, 'bots', `${saved.bot.id}.json`)
        const { icon: _, ...stored } = JSON.parse(await readFile(file, 'utf8'))
        await writeFile(file, JSON.stringify(stored))
    }
    const icons = (await store.list(projectId)).slice(1).map((bot) => bot.icon)
    assert.deepEqual(icons, [...BOT_ICONS, BOT_ICONS[0]])
})

test('isBotDraft rejects what the page should never send', () => {
    assert.equal(isBotDraft(DRAFT), true)
    for (const bad of [null, 'bot', {}, { ...DRAFT, name: 1 }, { ...DRAFT, permissionMode: 'root' }, { ...DRAFT, id: 1 }, { ...DRAFT, modelId: null }, { ...DRAFT, icon: undefined }, { ...DRAFT, icon: 'classic' }])
        assert.equal(isBotDraft(bad), false)
})
