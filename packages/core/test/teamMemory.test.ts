import assert from 'node:assert/strict'
import { chmod, mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { isMemoryList, type Memory } from '../src/memory.ts'
import { hasSharedContent } from '../src/teamFolder.ts'
import { TeamMemory } from '../src/teamMemory.ts'
import { createWorkspace, muteConsole, putFiles, YOU } from './helpers.ts'

type Opened = { main: string; root: string; folder: string; team: TeamMemory }

async function openTeam(t: TestContext, you: string | undefined = YOU): Promise<Opened> {
    const { app, root } = await createWorkspace(t)
    return { main: app, root, folder: path.join(app, '.agents', 'agent-home', 'memory'), team: new TeamMemory(app, you) }
}

/** 建一个指向文件夹的链接。Windows 上用 junction，不需要管理员权限 */
const linkFolder = (target: string, link: string): Promise<void> => symlink(target, link, 'junction')

const TIME = Date.UTC(2026, 11, 25, 7, 30)
const CENTS = 'Amounts are stored in cents.'

test('a project without shared memory has none, and reading creates nothing', async (t) => {
    const { team, main } = await openTeam(t)
    assert.deepEqual(await team.read(), [])
    assert.equal(await hasSharedContent(main), false)
    assert.deepEqual(await readdir(main), [])
})

test('each memory is one file that says when it changed and who wrote it', async (t) => {
    const { team, folder, main } = await openTeam(t)
    const written = await team.create({ text: CENTS, updatedAt: TIME, by: 'Frontend' })
    assert.match(written.file, /^\d{4}-\d{2}-\d{2}-[0-9a-f]{6}\.md$/)
    assert.deepEqual(await readdir(folder), [written.file])
    assert.match(await readFile(path.join(folder, written.file), 'utf8'), /^---\nupdated: 2026-12-2\dT\d{2}:\d{2}[+-]\d{2}:\d{2}\nby: poloking\nbot: Frontend\n---\nAmounts are stored in cents\.\n$/)
    // 是你的 bot 写的，不用写 person
    assert.deepEqual(written, { text: CENTS, updatedAt: TIME, by: 'Frontend', shared: true, file: written.file })
    assert.deepEqual(await team.read(), [written])
    assert.equal(await hasSharedContent(main), true)
})

test('files in the repository have the usual permissions, and nothing else is left there', { skip: process.platform === 'win32' }, async (t) => {
    const { team, folder, main } = await openTeam(t)
    const { file } = await team.create({ text: CENTS })
    const usual = path.join(main, 'usual')
    await mkdir(usual)
    await writeFile(path.join(usual, 'file'), '')
    const modeOf = async (item: string): Promise<number> => (await stat(item)).mode
    assert.equal(await modeOf(path.join(folder, file)), await modeOf(path.join(usual, 'file')))
    assert.equal(await modeOf(folder), await modeOf(usual))
    assert.deepEqual(await readdir(folder), [file])
})

test('the time is the same moment for a teammate in another time zone', async (t) => {
    const { team, folder } = await openTeam(t)
    const head = (updated: string): string => `---\nupdated: ${updated}\n---\na\n`
    const same = ['2026-12-25T15:30+08:00', '2026-12-25T02:30-05:00', '2026-12-25T07:30Z', '2026-12-25 13:15:42 +05:45', '"2026-12-25T07:30:59.999Z"', '2026-12-25T15:30+08:00 # by hand']
    await putFiles(folder, Object.fromEntries(same.map((updated, index) => [`${index}.md`, head(updated)])))
    assert.deepEqual((await team.read()).map(({ updatedAt }) => updatedAt), same.map(() => TIME))
    // 没有写时区的，算这台电脑上的
    await putFiles(folder, { '0.md': head('2026-12-25 15:30') })
    assert.equal((await team.read())[0]?.updatedAt, new Date(2026, 11, 25, 15, 30).getTime())
})

test('the time is written with the offset of this computer', { skip: process.platform === 'win32' }, async (t) => {
    const { team, folder } = await openTeam(t)
    const before = process.env.TZ
    t.after(() => {
        if (before === undefined) delete process.env.TZ
        else process.env.TZ = before
    })
    for (const [zone, expected] of [['Asia/Shanghai', '2026-12-25T15:30+08:00'], ['America/St_Johns', '2026-12-25T04:00-03:30'], ['Asia/Kathmandu', '2026-12-25T13:15+05:45'], ['UTC', '2026-12-25T07:30+00:00']] as const) {
        process.env.TZ = zone
        const { file, updatedAt } = await team.create({ text: 'a', updatedAt: TIME + 42_000 })
        assert.ok((await readFile(path.join(folder, file), 'utf8')).includes(`updated: ${expected}\n`), zone)
        assert.equal(updatedAt, TIME)
    }
})

test('a file written by hand needs nothing but its text', async (t) => {
    const { team, folder } = await openTeam(t)
    await putFiles(folder, {
        'a.md': 'Use pnpm.',
        // 记事本存的：开头有 BOM，换行是 CRLF
        'b.md': '\ufeff---\r\nby: Ann\r\nupdated: 2026-12-25T07:30Z\r\ntags: [build]\r\n---\r\n\r\nFirst line\r\n  second line.\r\n',
        'c.md': '---\nby: Ann\n---\n \n',
        'd.md': '',
        'e.md': '---\nnot closed',
        'f.md': '---\nupdated: 2026-02-30T10:00Z\nby:\nbot: "  "\n---\nNo such day.',
        '.hidden.md': 'x',
        'notes.txt': 'x',
    })
    await mkdir(path.join(folder, 'folder.md'))
    assert.deepEqual(await team.read(), [
        { text: 'Use pnpm.', shared: true, file: 'a.md' },
        { text: 'First line second line.', updatedAt: TIME, shared: true, file: 'b.md', person: 'Ann' },
        { text: '--- not closed', shared: true, file: 'e.md' },
        { text: 'No such day.', shared: true, file: 'f.md' },
    ])
})

test('whatever a text or a name looks like, it is read back as it was written', async (t) => {
    const texts = ['---', '--- a', 'by: Ann', '"quoted"', "it's: #1", '<<<<<<< HEAD', '>>>>>>> main', '- 2026-12-24 15:30 [bot: x] y', '[bot: x] y', '# Title', '金额用分存', '\\n', 'a  b\tc', '~']
    const names = ['poloking', 'Ann Lee', '---', 'a: b', 'a #b', '"Ann"', "O'Neil", '#1', '>', '|', '- x', '{x}', '刘备', '🤖', '\\', 'x\\', 'null', "''", '~', '@ann']
    for (const name of names) {
        const { team, folder } = await openTeam(t, name)
        for (const text of name === 'poloking' ? texts : ['a']) {
            const item: Memory = { text, updatedAt: TIME, by: name }
            const { file } = await team.create(item)
            const read = (await team.read()).find((other) => other.file === file)
            assert.deepEqual(read, { ...item, shared: true, file }, `${name} ${text}`)
            // 在队友的电脑上，是这个人写的
            const theirs = (await new TeamMemory(path.join(folder, '..', '..', '..'), 'Someone').read()).find((other) => other.file === file)
            assert.deepEqual(theirs, { ...read, person: name })
            assert.ok(isMemoryList([read, theirs]))
        }
    }
})

test('a name cannot break out of its line, neither when written nor when read', async (t) => {
    const { team, folder } = await openTeam(t, 'Ann\n---\n[bot: x]\u0007')
    const { file } = await team.create({ text: 'a', by: 'Front]\r\nend' })
    assert.equal(await readFile(path.join(folder, file), 'utf8'), '---\nby: "Ann --- bot: x"\nbot: Front end\n---\na\n')
    assert.equal((await team.read())[0]?.person, undefined)
    await putFiles(folder, { [file]: '---\nby: "Bob\\n[bot: \\u0007y]"\nbot: "[]"\n---\na' })
    assert.deepEqual(await team.read(), [{ text: 'a', shared: true, file, person: 'Bob bot: y' }])
})

test('without a git name nobody is named', async (t) => {
    for (const you of [undefined, ' [] ']) {
        const { app } = await createWorkspace(t)
        const team = new TeamMemory(app, you)
        const { file } = await team.create({ text: 'a' })
        assert.equal(await readFile(path.join(app, '.agents', 'agent-home', 'memory', file), 'utf8'), '---\n---\na\n')
        assert.deepEqual(await team.read(), [{ text: 'a', shared: true, file }])
    }
})

test('a file with a conflict or that cannot be read is a problem of its own', async (t) => {
    const { team, folder, main } = await openTeam(t)
    const gbk = Buffer.from([0xbd, 0xf0, 0xb6, 0xee])
    await putFiles(folder, {
        'a.md': '---\nby: Ann\n---\n<<<<<<< HEAD\nOne.\n=======\nTwo.\n>>>>>>> main\n',
        // 两边都改了的话，开头那几行也会冲突；Windows 上换行是 CRLF
        'b.md': '---\r\n<<<<<<< HEAD\r\nby: Ann\r\n=======\r\nby: Bob\r\n>>>>>>> main\r\n---\r\nSame.\r\n',
        'c.md': gbk,
        'd.md': 'Fine.',
        // 只提到了标记，不是冲突
        'e.md': '>>>>>>> main\ncomes after\n<<<<<<< HEAD',
    })
    assert.deepEqual(await team.read(), [
        { text: '', shared: true, file: 'a.md', problem: 'conflict' },
        { text: '', shared: true, file: 'b.md', problem: 'conflict' },
        { text: '', shared: true, file: 'c.md', problem: 'unreadable' },
        { text: 'Fine.', shared: true, file: 'd.md' },
        { text: '>>>>>>> main comes after <<<<<<< HEAD', shared: true, file: 'e.md' },
    ])
    assert.equal(await hasSharedContent(main), true)
})

test('one file without permission does not hide the others', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
    const { team, folder } = await openTeam(t)
    const warnings = muteConsole(t, 'warn')
    await putFiles(folder, { 'a.md': 'One.', 'b.md': 'Two.' })
    await chmod(path.join(folder, 'a.md'), 0)
    assert.deepEqual(await team.read(), [
        { text: '', shared: true, file: 'a.md', problem: 'unreadable' },
        { text: 'Two.', shared: true, file: 'b.md' },
    ])
    assert.equal(warnings(), 1)
})

test('a new file never takes the name of one that is there', async (t) => {
    const { team, folder } = await openTeam(t)
    await putFiles(folder, { 'a.md': '' })
    assert.notEqual((await team.create({ text: 'New.', shared: true, file: 'a.md' })).file, 'a.md')
    assert.equal((await team.create({ text: 'Back.', shared: true, file: 'b.md' })).file, 'b.md')
    assert.equal(await readFile(path.join(folder, 'a.md'), 'utf8'), '')
})

test('a folder that leads out of the repository is never read or written', async (t) => {
    for (const levels of [['.agents'], ['.agents', 'agent-home'], ['.agents', 'agent-home', 'memory']]) {
        const { team, main, root } = await openTeam(t)
        const outside = path.join(root, 'outside')
        const inside = path.join(outside, ...['.agents', 'agent-home', 'memory'].slice(levels.length))
        await putFiles(inside, { 'a.md': 'A secret.' })
        await mkdir(path.join(main, ...levels.slice(0, -1)), { recursive: true })
        await linkFolder(outside, path.join(main, ...levels))
        assert.equal(await hasSharedContent(main), false)
        await assert.rejects(team.read(), /leads outside the project folder/)
        await assert.rejects(team.create({ text: 'x' }), /leads outside/)
        await assert.rejects(team.replace({ text: 'x', shared: true, file: 'a.md' }), /leads outside/)
        await assert.rejects(team.remove('a.md'), /leads outside/)
        assert.deepEqual(await readdir(inside), ['a.md'])
        assert.equal(await readFile(path.join(inside, 'a.md'), 'utf8'), 'A secret.')
    }
})

test('a link to nowhere is a problem, not an empty folder', async (t) => {
    const { team, main, root } = await openTeam(t)
    await linkFolder(path.join(root, 'later'), path.join(main, '.agents'))
    await assert.rejects(team.read())
    await assert.rejects(team.create({ text: 'x' }))
    assert.deepEqual(await readdir(root), ['app'])
})

test('links that stay inside the repository are fine, also when the repository itself is one', async (t) => {
    const { main, root } = await openTeam(t)
    await mkdir(path.join(main, 'tools', 'agents'), { recursive: true })
    await linkFolder(path.join(main, 'tools', 'agents'), path.join(main, '.agents'))
    await linkFolder(main, path.join(root, 'link'))
    const { file } = await new TeamMemory(path.join(root, 'link'), YOU).create({ text: 'x' })
    assert.deepEqual(await readdir(path.join(main, 'tools', 'agents', 'agent-home', 'memory')), [file])
    assert.equal(await hasSharedContent(main), true)
})

test('a file that is a link is skipped', async (t) => {
    const { team, main, root, folder } = await openTeam(t)
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(root, 'secret.md'), 'A secret.')
    try {
        await symlink(path.join(root, 'secret.md'), path.join(folder, 'a.md'))
    } catch {
        t.skip('This computer does not allow links to files.')
        return
    }
    assert.deepEqual(await team.read(), [])
    assert.equal(await hasSharedContent(main), false)
    assert.notEqual((await team.create({ text: 'x', shared: true, file: 'a.md' })).file, 'a.md')
    assert.equal(await readFile(path.join(root, 'secret.md'), 'utf8'), 'A secret.')
})

test('a missing main folder, a file in the way or a relative path is an error, and has no content', async (t) => {
    const { main, root, team } = await openTeam(t)
    await writeFile(path.join(main, '.agents'), '')
    // 说明是我们自己写的：文件下面的路径，macOS 说它的上一级不是文件夹，Windows 只说没有，靠系统的错误分不出来
    await assert.rejects(team.read(), /\.agents is not a folder/)
    await assert.rejects(new TeamMemory(path.join(root, 'gone'), YOU).read())
    await assert.rejects(new TeamMemory('', YOU).read(), /not a full path/)
    for (const folder of [main, path.join(root, 'gone'), '', '.']) assert.equal(await hasSharedContent(folder), false)
})

test('a conflict is also found when the repository uses longer markers', async (t) => {
    const { team, folder } = await openTeam(t)
    // .gitattributes 里的 conflict-marker-size
    const marked = (size: number, end = size): string => `${'<'.repeat(size)} HEAD\nUse npm.\n${'='.repeat(size)}\nUse yarn.\n${'>'.repeat(end)} other\n`
    await putFiles(folder, { 'a.md': marked(10), 'b.md': marked(32), 'c.md': marked(6), 'd.md': marked(10, 7) })
    assert.deepEqual((await team.read()).map(({ problem }) => problem), ['conflict', 'conflict', undefined, undefined])
})
