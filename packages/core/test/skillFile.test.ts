import assert from 'node:assert/strict'
import fsPromises, { chmod, mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { findSkills, parseSkillHead } from '../src/skillFile.ts'
import { applyFsMocks, createWorkspace, muteConsole, putFiles } from './helpers.ts'

const isWin = process.platform === 'win32'
const head = (...lines: string[]): string => `---\n${lines.join('\n')}\n---\n\n# Steps\n\ndescription: not this one\n`
const namesIn = async (folder: string): Promise<string[]> => (await findSkills(folder, 'x')).map(({ name }) => name).sort()

test('the name and the description are read however they are written', () => {
    const wanted = { name: 'release-notes', description: 'Write release notes. Use for "what is new".' }
    const forms = [
        ['name: release-notes', 'description: Write release notes. Use for "what is new".'],
        ['description: "Write release notes. Use for \\"what is new\\"."', 'license: MIT', "name: 'release-notes'"],
        ['name: "release-notes" # the folder', "description: 'Write release notes. Use for \"what is new\".'"],
        ['name: release-notes', 'description: >', '  Write release notes.', '  Use for "what is new".', 'license: MIT'],
        ['name: release-notes', 'description: >-', '    Write release notes.', '', '    Use for "what is new".'],
        ['name: release-notes', 'description: |', '  Write release notes.', '  Use for "what is new".', 'metadata:', '  description: not this one', '  name: nor this'],
        ['name: release-notes   ', 'description: Write release notes.', '  Use for "what is new".'],
        ['name: release-notes', 'description:', '  Write release notes.', '  Use for "what is new".'],
        ['name: release-notes', 'description: "Write release notes.', '  Use for \\"what is new\\"."'],
    ]
    for (const lines of forms) assert.deepEqual(parseSkillHead(head(...lines)), wanted, lines.join('\n'))
    // Windows 的换行
    assert.deepEqual(parseSkillHead(head(...(forms[3] ?? [])).replaceAll('\n', '\r\n')), wanted)
})

test('details that are easy to get wrong', () => {
    const read = (value: string): string | undefined => parseSkillHead(head(`description: ${value}`)).description
    assert.equal(read("'It''s done'"), "It's done")
    // 冒号和井号是文字的一部分，前面有空格的井号才是注释
    assert.equal(read('For C# code: see issue#12 # a comment'), 'For C# code: see issue#12')
    assert.equal(read('翻译界面上的文字，保留占位符'), '翻译界面上的文字，保留占位符')
    // 用 > 写的，引号和井号都是文字
    assert.equal(read('>\n  "Quick" notes # 1'), '"Quick" notes # 1')
    // 冒号后面只有注释，内容从下一行开始
    assert.equal(read('# what it does\n  Write notes.'), 'Write notes.')
    // 双引号里，行尾的反斜杠表示接着下一行写，不是文字的一部分
    assert.equal(read('"Write \\\n    notes."'), 'Write notes.')
    assert.equal(read('"Write notes. \\\\\n  Then stop."'), 'Write notes. \\ Then stop.')
    // JSON 没有的转义，去掉引号就好，不能读不出来
    assert.equal(read('"a \\x41"'), 'a \\x41')
    assert.equal(read('"not closed'), '"not closed')
})

test('a file without a head has neither', () => {
    for (const text of ['', '# Steps', '---\nname: a\ndescription: b\n', 'text\n---\nname: a\n---\n', '---\n---\n']) {
        const { name, description } = parseSkillHead(text)
        assert.deepEqual([name, description], [undefined, undefined], text)
    }
})

test('skills are found in the folder and one level below, hidden ones are left out', async (t) => {
    const { root } = await createWorkspace(t)
    const folder = path.join(root, 'skills')
    const skill = (name: string): Record<string, string> => ({ 'SKILL.md': head(`name: ${name}`, 'description: Does it.') })
    await putFiles(path.join(folder, 'one'), skill('one'))
    // skill 里面的不算另一个 skill
    await putFiles(path.join(folder, 'one', 'references'), skill('inner'))
    await putFiles(path.join(folder, 'group', 'two'), skill('two'))
    await putFiles(path.join(folder, 'group', 'deeper', 'three'), skill('three'))
    await putFiles(path.join(folder, '.system', 'built-in'), skill('built-in'))
    await putFiles(path.join(folder, 'empty'), {})
    await putFiles(folder, { 'README.md': 'Hi', 'SKILL.md': head('name: loose', 'description: Not in a folder.') })
    assert.deepEqual(await namesIn(folder), ['one', 'two'])

    assert.deepEqual(await findSkills(folder, '~/x').then((all) => all.find(({ name }) => name === 'one')), {
        name: 'one',
        description: 'Does it.',
        from: '~/x',
        file: path.join(folder, 'one', 'SKILL.md'),
        realFile: path.join(folder, 'one', 'SKILL.md'),
        scripts: undefined,
    })
})

test('a skill that comes with scripts says where they are', async (t) => {
    const { root } = await createWorkspace(t)
    const folder = path.join(root, 'skills')
    for (const name of ['with', 'without', 'only-a-file']) await putFiles(path.join(folder, name), { 'SKILL.md': head(`name: ${name}`, 'description: Does it.') })
    await putFiles(path.join(folder, 'with', 'scripts'), { 'run.sh': 'echo hi' })
    await putFiles(path.join(folder, 'only-a-file'), { scripts: 'not a folder' })
    const found = await findSkills(folder, 'x')
    assert.deepEqual(Object.fromEntries(found.map(({ name, scripts }) => [name, scripts])), { with: path.join(folder, 'with', 'scripts'), without: undefined, 'only-a-file': undefined })
})

test('skills come in the order of their folders, whatever order the disk lists them in', async (t) => {
    const { root } = await createWorkspace(t)
    const folder = path.join(root, 'skills')
    for (const name of ['b', 'a', 'c']) await putFiles(path.join(folder, name), { 'SKILL.md': head('name: same', `description: From ${name}.`) })
    const { readdir } = fsPromises
    t.mock.method(fsPromises, 'readdir', async (...args: Parameters<typeof readdir>) => (await readdir(...args)).reverse())
    applyFsMocks(t)
    // 同名的用最前面的，所以顺序不能靠运气
    assert.deepEqual((await findSkills(folder, 'x')).map(({ description }) => description), ['From a.', 'From b.', 'From c.'])
})

test('a skill that is linked in is found with where it really is, a broken link is not', { skip: isWin && 'links need extra rights on Windows' }, async (t) => {
    const { root } = await createWorkspace(t)
    const folder = path.join(root, 'skills')
    await putFiles(path.join(root, 'shared', 'one'), { 'SKILL.md': head('name: one', 'description: Does it.') })
    await mkdir(folder)
    await symlink(path.join(root, 'shared', 'one'), path.join(folder, 'one'))
    await symlink(path.join(root, 'gone'), path.join(folder, 'two'))
    await symlink(folder, path.join(folder, 'loop'))
    const found = await findSkills(folder, 'x')
    assert.deepEqual([...new Set(found.map(({ name }) => name))], ['one'])
    assert.ok(found.every(({ realFile }) => realFile === path.join(root, 'shared', 'one', 'SKILL.md')))
})

test('a skill nobody can use is skipped, the others are not affected', async (t) => {
    const warnings = muteConsole(t, 'warn')
    const { root } = await createWorkspace(t)
    const folder = path.join(root, 'skills')
    await putFiles(path.join(folder, 'good'), { 'SKILL.md': head('description: Does it.') })
    await putFiles(path.join(folder, 'silent'), { 'SKILL.md': head('name: silent') })
    await putFiles(path.join(folder, 'gbk'), { 'SKILL.md': Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xc4, 0xe3]) })
    // 没写名字的，用文件夹的名字
    assert.deepEqual(await namesIn(folder), ['good'])
    assert.equal(warnings(), 2)
})

test('a folder that is not there has no skills, one that cannot be read is an error', async (t) => {
    const { root } = await createWorkspace(t)
    assert.deepEqual(await findSkills(path.join(root, 'nothing'), 'x'), [])
    await writeFile(path.join(root, 'file'), '')
    assert.deepEqual(await findSkills(path.join(root, 'file'), 'x'), [])
    if (isWin || process.getuid?.() === 0) return
    const locked = path.join(root, 'locked')
    await mkdir(locked)
    await chmod(locked, 0)
    await assert.rejects(findSkills(locked, 'x'))
    await chmod(locked, 0o700)
})
