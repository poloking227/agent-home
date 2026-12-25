import assert from 'node:assert/strict'
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { formatSkills } from '../src/skill.ts'
import { SKILL_FOLDERS } from '../src/skillFile.ts'
import { isNameList, SkillStore } from '../src/skillStore.ts'
import { createProject, createWorkspace, putFiles, type Workspace } from './helpers.ts'

type SkillWorkspace = Workspace & {
    projectId: string
    store: SkillStore
    /** 相当于用户目录 */
    home: string
    /** 选用了哪些存在这里 */
    file: string
}

async function openSkills(t: TestContext): Promise<SkillWorkspace> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const home = path.join(workspace.root, 'home')
    return { ...workspace, projectId, home, store: new SkillStore(workspace.projects, home), file: path.join(workspace.dataDir, 'projects', projectId, 'skills.json') }
}

/** 放一个 skill，返回 SKILL.md 的路径。folder 是它所在的目录，比如 ~/.agents/skills */
async function putSkill(folder: string, name: string, description = `Does ${name}.`): Promise<string> {
    await putFiles(path.join(folder, name), { 'SKILL.md': `---\nname: ${name}\ndescription: ${description}\n---\n` })
    return path.join(folder, name, 'SKILL.md')
}

const names = (skills: { name: string }[]): string[] => skills.map(({ name }) => name)

test('the skills of every agent are listed together, sorted, each once', async (t) => {
    const { store, projectId, home } = await openSkills(t)
    assert.deepEqual(await store.list(projectId), { chosen: [], installed: [], fromFolders: [], searched: SKILL_FOLDERS })

    await putSkill(path.join(home, '.agents', 'skills'), 'polish')
    await putSkill(path.join(home, '.codex', 'skills'), 'Notes')
    await putSkill(path.join(home, '.claude', 'skills'), 'commit')
    // 同名的用前面目录里的
    await putSkill(path.join(home, '.claude', 'skills'), 'polish', 'Another one.')
    const { installed } = await store.list(projectId)
    assert.deepEqual(installed, [
        { name: 'commit', description: 'Does commit.', from: '~/.claude/skills' },
        { name: 'Notes', description: 'Does Notes.', from: '~/.codex/skills' },
        { name: 'polish', description: 'Does polish.', from: '~/.agents/skills' },
    ])
})

test('a skill linked into the folder of another agent is listed once', { skip: process.platform === 'win32' && 'links need extra rights on Windows' }, async (t) => {
    const { store, projectId, home } = await openSkills(t)
    const real = path.join(home, '.agents', 'skills')
    await putSkill(real, 'polish')
    await putFiles(path.join(home, '.claude', 'skills'), {})
    // 链接的名字不同也是同一个
    await symlink(path.join(real, 'polish'), path.join(home, '.claude', 'skills', 'polish-link'))
    assert.deepEqual((await store.list(projectId)).installed, [{ name: 'polish', description: 'Does polish.', from: '~/.agents/skills' }])
    // 没写名字的，名字来自文件夹，两边就不一样了
    await writeFile(path.join(real, 'polish', 'SKILL.md'), '---\ndescription: Does it.\n---\n')
    assert.deepEqual(names((await store.list(projectId)).installed), ['polish'])
})

test('a skill that is a link is named in the steps by both of its paths', { skip: process.platform === 'win32' && 'links need extra rights on Windows' }, async (t) => {
    const { store, projectId, home, root, app } = await openSkills(t)
    const folder = path.join(home, '.agents', 'skills')
    await putSkill(path.join(root, 'shared'), 'polish')
    await putFiles(folder, {})
    await symlink(path.join(root, 'shared', 'polish'), path.join(folder, 'polish'))
    await store.save(projectId, ['polish', 'linked'])
    // agent 用的是列表里的路径，报告的可能是真实路径
    assert.deepEqual((await store.forAgent(projectId, [app])).folders, [
        { folder: path.join(folder, 'polish'), name: 'Skills/polish' },
        { folder: path.join(root, 'shared', 'polish'), name: 'Skills/polish' },
    ])

    // 项目就是放 skill 的仓库，本机的目录里是指向它的链接：同一个 skill 不说两遍
    await putFiles(path.join(app, '.agents', 'skills', 'own'), { 'SKILL.md': '---\ndescription: Does it.\n---\n' })
    await symlink(path.join(app, '.agents', 'skills', 'own'), path.join(folder, 'linked'))
    assert.deepEqual((await store.forAgent(projectId, [app])).list.match(/^- [\w-]+/gm), ['- own', '- polish'])
})

test('what was chosen is kept, even when it is not on this computer any more', async (t) => {
    const { store, projectId, home, file } = await openSkills(t)
    await putSkill(path.join(home, '.agents', 'skills'), 'polish')
    assert.deepEqual(await store.save(projectId, ['polish', 'gone', 'polish']), { ok: true, chosen: ['gone', 'polish'] })
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { skills: ['gone', 'polish'] })
    assert.deepEqual((await store.list(projectId)).chosen, ['gone', 'polish'])
    // agent 只知道真的有的
    assert.match((await store.forAgent(projectId, [])).list, /^- polish: Does polish\. \(file: [^\n]*\)$/)
    assert.deepEqual(await store.save(projectId, []), { ok: true, chosen: [] })
    assert.equal((await store.forAgent(projectId, [])).list, '')
})

test('the agent gets the chosen ones and the ones of the folders, with where they are', async (t) => {
    const { store, projectId, home, root, app } = await openSkills(t)
    const api = path.join(root, 'api')
    const polish = await putSkill(path.join(home, '.agents', 'skills'), 'polish')
    await putSkill(path.join(home, '.agents', 'skills'), 'not-chosen')
    const endpoint = await putSkill(path.join(api, '.agents', 'skills'), 'add-endpoint')
    await store.save(projectId, ['polish'])
    const { list, folders } = await store.forAgent(projectId, [app, api])
    assert.equal(list, `- add-endpoint: Does add-endpoint. (file: ${endpoint})\n- polish: Does polish. (file: ${polish})`)
    // 文件夹自带的路径本来就短，不用换
    assert.deepEqual(folders, [{ folder: path.dirname(polish), name: 'Skills/polish' }])
    // 会话用自己的文件夹，和项目现在的无关
    assert.doesNotMatch((await store.forAgent(projectId, [app])).list, /add-endpoint/)
})

test('a folder reached through a link gives the same list as the folder itself', { skip: process.platform === 'win32' && 'links need extra rights on Windows' }, async (t) => {
    const { store, projectId, root, app } = await openSkills(t)
    await putSkill(path.join(app, '.agents', 'skills'), 'add-endpoint')
    await symlink(app, path.join(root, 'link'))
    // 启动会话时用的是项目里的路径，之后用的是真实路径。写法不同的话，agent 会以为列表变了
    assert.equal((await store.forAgent(projectId, [path.join(root, 'link')])).list, (await store.forAgent(projectId, [app])).list)
})

test('the agent is told where the scripts of a skill are', async (t) => {
    const { store, projectId, home, app } = await openSkills(t)
    const notes = await putSkill(path.join(home, '.agents', 'skills'), 'notes')
    const own = await putSkill(path.join(app, '.agents', 'skills'), 'own')
    for (const file of [notes, own]) await putFiles(path.join(path.dirname(file), 'scripts'), { 'run.sh': 'echo hi' })
    await store.save(projectId, ['notes'])
    // 只说 SKILL.md 在哪的话，agent 常常去项目的文件夹里找脚本
    assert.equal(
        (await store.forAgent(projectId, [app])).list,
        `- notes: Does notes. (file: ${notes}, scripts: ${path.join(path.dirname(notes), 'scripts')})\n- own: Does own. (file: ${own}, scripts: ${path.join(path.dirname(own), 'scripts')})`,
    )
    // 界面用不着路径
    assert.deepEqual((await store.list(projectId)).installed, [{ name: 'notes', description: 'Does notes.', from: '~/.agents/skills' }])
})

test('the page shows the ones of the project folders apart, named after the folder', async (t) => {
    const { store, projectId, home, app } = await openSkills(t)
    await putSkill(path.join(app, '.agents', 'skills'), 'add-endpoint')
    // 专门写给 Claude Code 的，不自动算
    await putSkill(path.join(app, '.claude', 'skills'), 'for-claude')
    await putSkill(path.join(home, '.agents', 'skills'), 'polish')
    const { installed, fromFolders } = await store.list(projectId)
    assert.deepEqual(fromFolders, [{ name: 'add-endpoint', description: 'Does add-endpoint.', from: 'app' }])
    assert.deepEqual(names(installed), ['polish'])
})

test('a skill of the folder replaces a chosen one with the same name', async (t) => {
    const { store, projectId, home, app } = await openSkills(t)
    await putSkill(path.join(home, '.agents', 'skills'), 'polish')
    const own = await putSkill(path.join(app, '.agents', 'skills'), 'polish', 'The one for this code.')
    await store.save(projectId, ['polish'])
    assert.deepEqual(await store.forAgent(projectId, [app]), { list: `- polish: The one for this code. (file: ${own})`, folders: [] })
})

test('a chat does not depend on folders it needs nothing from', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs a folder that cannot be opened' }, async (t) => {
    const { store, projectId, home, app } = await openSkills(t)
    await putSkill(path.join(app, '.agents', 'skills'), 'add-endpoint')
    const locked = path.join(home, '.codex', 'skills')
    await mkdir(locked, { recursive: true })
    await chmod(locked, 0)
    // 没有选用本机的，本机的目录打不开也没关系，文件夹自带的照样能用
    assert.match((await store.forAgent(projectId, [app])).list, /^- add-endpoint: /)
    // 选了就不能当成没有
    await store.save(projectId, ['polish'])
    await assert.rejects(store.forAgent(projectId, [app]), /EACCES/)
})

test('a file that makes no sense is an error, not an empty list', async (t) => {
    const { store, projectId, file } = await openSkills(t)
    for (const text of ['', '{', '[]', '{"skills": "polish"}', '{"skills": [1]}']) {
        await writeFile(file, text)
        await assert.rejects(store.list(projectId), text)
        await assert.rejects(store.forAgent(projectId, []), text)
    }
    // 不是没有，而是读不出来
    await rm(file)
    await mkdir(file)
    await assert.rejects(store.list(projectId))
    await rm(file, { recursive: true })
    // 用户自己写的，可以没有排好，也可以重复
    await writeFile(file, '{"skills": ["b", "a", "b"]}')
    assert.deepEqual((await store.list(projectId)).chosen, ['a', 'b'])
})

test('a project that is gone has no skills to read or save', async (t) => {
    const { store, projectId, projects } = await openSkills(t)
    await projects.delete(projectId)
    await assert.rejects(store.list(projectId), /no longer exists/)
    await assert.rejects(store.forAgent(projectId, []), /no longer exists/)
    assert.deepEqual(await store.save(projectId, ['a']), { ok: false, error: 'This project no longer exists.' })
    await assert.rejects(store.list('../..'), /no longer exists/)
})

test('names from the page are checked', () => {
    assert.ok(isNameList([]) && isNameList(['a']))
    for (const value of [undefined, 'a', [1], [''], [undefined], new Array(1)]) assert.equal(isNameList(value), false)
})

test('a very long description is cut for the agent', () => {
    const line = formatSkills([{ name: 'a', description: 'x'.repeat(2_000), from: '', file: '/a/SKILL.md' }])
    assert.equal(line, `- a: ${'x'.repeat(1_024)}… (file: /a/SKILL.md)`)
})
