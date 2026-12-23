import assert from 'node:assert/strict'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { BotDraft } from '../src/bot.ts'
import { BotStore, isBotDraft } from '../src/botStore.ts'
import { createProject, createWorkspace, muteConsole } from './helpers.ts'

const DRAFT: BotDraft = { name: 'Reviewer', instructions: 'Review the code.', permissionMode: 'auto' }

test('every project starts with General', async (t) => {
    const workspace = await createWorkspace(t)
    const bots = await new BotStore(workspace.projects).list(await createProject(workspace))
    assert.deepEqual(
        bots.map(({ id, builtIn, permissionMode }) => ({ id, builtIn, permissionMode })),
        [{ id: 'general', builtIn: true, permissionMode: 'ask' }],
    )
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
    assert.deepEqual(await store.get(projectId, id), { ...DRAFT, id, modelId: 'm1', effortId: 'low' })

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

test('isBotDraft rejects what the page should never send', () => {
    assert.equal(isBotDraft(DRAFT), true)
    for (const bad of [null, 'bot', {}, { ...DRAFT, name: 1 }, { ...DRAFT, permissionMode: 'root' }, { ...DRAFT, id: 1 }, { ...DRAFT, modelId: null }])
        assert.equal(isBotDraft(bad), false)
})
