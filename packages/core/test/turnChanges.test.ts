import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, readlink, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import type { ChangedFile, UndoChangesResult } from '../src/changes.ts'
import type { FilesChangedEvent } from '../src/event.ts'
import type { HistoryEntry } from '../src/savedSession.ts'
import { addReverted, findReverted, removeOldSnapshots, TurnChanges, type Reverted } from '../src/turnChanges.ts'
import { openRepository, setEnv, type Repository } from './gitHelpers.ts'
import { applyFsMocks, createWorkspace, muteConsole, putFiles } from './helpers.ts'

type Opened = Repository & {
    changes: TurnChanges
    /** 相当于会话放改动的文件夹，一开始不存在 */
    folder: string
    /** 临时文件放在哪里，平时应该是空的 */
    temporary: string
    /** 做一轮，work 是 agent 做的事。返回全部事件 */
    turn: (work: () => Promise<unknown>, folders?: string[]) => ReturnType<TurnChanges['finish']>
    /** 做一轮，应该正好改了一个仓库 */
    changed: (work: () => Promise<unknown>, folders?: string[]) => Promise<FilesChangedEvent>
    write: (file: string, text: string | Uint8Array) => Promise<void>
    read: (file: string) => Promise<string | undefined>
    undo: (event: FilesChangedEvent, redo?: boolean) => Promise<UndoChangesResult>
}

/** 一个提交过 a.txt、src/b.txt 的仓库 */
async function open(t: TestContext): Promise<Opened | undefined> {
    const repository = await openRepository(t)
    if (!repository) {
        t.skip('git is not installed.')
        return undefined
    }
    const { app, root, commit } = repository
    const temporary = path.join(root, 'tmp')
    await mkdir(temporary)
    setEnv(t, { TMPDIR: temporary, TEMP: temporary, TMP: temporary })
    await putFiles(app, { 'a.txt': 'one\ntwo\nthree\n' })
    await putFiles(path.join(app, 'src'), { 'b.txt': 'b\n' })
    commit('first')
    const changes = new TurnChanges()
    await mkdir(path.join(root, 'session'))
    const folder = path.join(root, 'session', 'changes')
    const turn: Opened['turn'] = async (work, folders = [app]) => {
        const running = await changes.begin(folders)
        await work()
        return changes.finish(running, folder)
    }
    return {
        ...repository,
        changes,
        folder,
        temporary,
        turn,
        changed: async (work, folders) => {
            const events = await turn(work, folders)
            assert.equal(events.length, 1)
            const [event] = events
            assert.ok(event?.type === 'files_changed')
            return event
        },
        write: async (file, text) => {
            await mkdir(path.dirname(path.join(app, file)), { recursive: true })
            await writeFile(path.join(app, file), text)
        },
        read: (file) => readFile(path.join(app, file), 'utf8').catch(() => undefined),
        undo: async (event, redo = false) => (await changes.apply(folder, event.changeId, redo)).result,
    }
}

/** 一个文件夹里全部文件的内容，用来看它有没有变 */
async function fingerprint(folder: string): Promise<Record<string, string>> {
    const files = await readdir(folder, { recursive: true, withFileTypes: true })
    const found = await Promise.all(files.filter((item) => item.isFile()).map(async (item): Promise<[string, string]> => {
        const file = path.join(item.parentPath, item.name)
        return [path.relative(folder, file), createHash('sha256').update(await readFile(file)).digest('hex')]
    }))
    return Object.fromEntries(found.sort(([a], [b]) => (a < b ? -1 : 1)))
}

const names = (files: ChangedFile[]): string[] => files.map((file) => `${file.kind ?? (file.from ? `${file.from} ->` : 'changed')} ${file.path}`)

test('a turn lists every file that changed, however it was changed', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, commit } = opened
    await write('gone.txt', 'gone\n')
    await write('old name.txt', 'line 1\nline 2\nline 3\nline 4\n')
    await write('.gitignore', 'ignored/\n')
    commit('more')
    const event = await changed(async () => {
        await write('a.txt', 'one\n2\nthree\nfour\n')
        await write('新建/n.txt', 'new\nfile\n')
        await write('ignored/build.js', 'x')
        await rm(path.join(app, 'gone.txt'))
        await rename(path.join(app, 'old name.txt'), path.join(app, 'src', 'new name.txt'))
    })
    assert.equal(event.folder, app)
    assert.equal(event.repo, undefined)
    assert.equal(event.others, undefined)
    assert.deepEqual(event.files, [
        { path: 'a.txt', lines: { added: 2, removed: 1 } },
        { path: 'gone.txt', kind: 'deleted', lines: { added: 0, removed: 1 } },
        { path: 'src/new name.txt', from: 'old name.txt', lines: { added: 0, removed: 0 } },
        { path: '新建/n.txt', kind: 'new', lines: { added: 2, removed: 0 } },
    ])
})

test('nothing is reported when nothing changed', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, turn, write, temporary } = opened
    await write('mine.txt', 'not committed\n')
    assert.deepEqual(await turn(async () => {}), [])
    // 写了一样的内容，只有修改时间变了
    assert.deepEqual(await turn(() => write('a.txt', 'one\ntwo\nthree\n')), [])
    assert.deepEqual(await turn(async () => {
        await write('new.txt', 'x')
        await rm(path.join(app, 'new.txt'))
    }), [])
    assert.deepEqual(await readdir(temporary), [])
})

test('changes the user made before the turn are not part of it', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, git, read, undo } = opened
    await write('a.txt', 'mine\ntwo\nthree\n')
    await write('staged.txt', 'staged\n')
    git('add', 'staged.txt')
    await write('untracked.txt', 'untracked\n')
    const event = await changed(async () => {
        await write('a.txt', 'mine\ntwo\nbot\n')
        await write('untracked.txt', 'untracked\nbot\n')
    })
    assert.deepEqual(event.files, [
        { path: 'a.txt', lines: { added: 1, removed: 1 } },
        { path: 'untracked.txt', lines: { added: 1, removed: 0 } },
    ])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('a.txt'), 'mine\ntwo\nthree\n')
    assert.equal(await read('untracked.txt'), 'untracked\n')
    assert.equal(await read('staged.txt'), 'staged\n')
})

test('the repository itself is never touched', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, root, changed, write, git, undo, temporary } = opened
    await write('staged.txt', 'staged\n')
    git('add', 'staged.txt')
    await write('a.txt', 'mine\n')
    // 改 index 时 git 会运行这个钩子
    const hook = path.join(app, '.git', 'hooks', 'post-index-change')
    await mkdir(path.dirname(hook), { recursive: true })
    await writeFile(hook, `#!/bin/sh\ntouch '${path.join(root, 'hook-ran').replaceAll('\\', '/')}'\n`)
    await chmod(hook, 0o755)
    const before = await fingerprint(path.join(app, '.git'))
    const event = await changed(async () => {
        await write('a.txt', 'bot\n')
        await write('big.txt', 'x'.repeat(100_000))
    })
    assert.deepEqual(await undo(event), { ok: true })
    assert.deepEqual(await undo(event, true), { ok: true })
    assert.deepEqual(await fingerprint(path.join(app, '.git')), before)
    await assert.rejects(stat(path.join(root, 'hook-ran')))
    assert.deepEqual(await readdir(temporary), [])
})

test('a turn that commits or switches branches still shows what changed in the files', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, git, commit, undo, read } = opened
    const event = await changed(async () => {
        git('switch', '-c', 'feature')
        await write('a.txt', 'committed\n')
        commit('by the bot')
        await write('src/b.txt', 'not committed\n')
    })
    assert.deepEqual(names(event.files), ['changed a.txt', 'changed src/b.txt'])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('a.txt'), 'one\ntwo\nthree\n')
})

test('a repository without commits works, and so does one in the middle of a merge', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { root, changed, write, git, commit, read, undo } = opened
    const fresh = path.join(root, 'fresh')
    await putFiles(fresh, { 'x.txt': 'x\n' })
    execFileSync('git', ['-C', fresh, 'init'], { stdio: 'ignore' })
    const first = await changed(() => writeFile(path.join(fresh, 'x.txt'), 'y\n'), [fresh])
    assert.deepEqual(first.files, [{ path: 'x.txt', lines: { added: 1, removed: 1 } }])

    git('switch', '-c', 'theirs')
    await write('a.txt', 'theirs\n')
    commit('theirs')
    git('switch', 'main')
    await write('a.txt', 'ours\n')
    commit('ours')
    assert.throws(() => git('merge', 'theirs'))
    const conflict = await read('a.txt')
    assert.match(conflict ?? '', /<<<<<<</)
    const event = await changed(() => write('a.txt', 'both\n'))
    assert.deepEqual(names(event.files), ['changed a.txt'])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('a.txt'), conflict)
})

test('only the project folder counts when it is inside a repository', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, turn } = opened
    const event = await changed(async () => {
        await write('a.txt', 'outside\n')
        await write('src/b.txt', 'inside\n')
    }, [path.join(app, 'src')])
    assert.equal(event.folder, app)
    assert.deepEqual(names(event.files), ['changed src/b.txt'])
    assert.deepEqual(await turn(() => write('a.txt', 'outside again\n'), [path.join(app, 'src')]), [])
})

test('each repository is reported on its own, and folders of the same one together', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, root, turn, write } = opened
    const api = path.join(root, 'api')
    await putFiles(path.join(api, 'lib'), { 'c.txt': 'c\n' })
    execFileSync('git', ['-C', api, 'init'], { stdio: 'ignore' })
    const plain = path.join(root, 'plain')
    await putFiles(plain, { 'p.txt': 'p\n' })
    await write('docs/d.txt', 'd\n')
    const folders = [path.join(app, 'src'), plain, path.join(app, 'docs'), api]
    const events = await turn(async () => {
        await write('src/b.txt', 'b2\n')
        await write('docs/d.txt', 'd2\n')
        await writeFile(path.join(api, 'lib', 'c.txt'), 'c2\n')
        await writeFile(path.join(plain, 'p.txt'), 'p2\n')
    }, folders)
    assert.deepEqual(events.map((event) => event.type === 'files_changed' && [event.repo, event.folder, names(event.files)]), [
        ['app', app, ['changed docs/d.txt', 'changed src/b.txt']],
        ['api', api, ['changed lib/c.txt']],
    ])
    // 没变的仓库不出现，但还是要写明是哪个：项目里有几个
    const [only, ...rest] = await turn(() => write('src/b.txt', 'b3\n'), folders)
    assert.ok(only?.type === 'files_changed')
    assert.equal(only.repo, 'app')
    assert.deepEqual(rest, [])
})

test('a folder that is not in a repository is left alone, without asking git', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { root, turn, temporary } = opened
    const plain = path.join(root, 'plain')
    await putFiles(plain, { 'p.txt': 'p\n' })
    // 找不到 git 也没关系，因为用不到
    setEnv(t, { PATH: path.join(root, 'empty') })
    assert.deepEqual(await turn(() => writeFile(path.join(plain, 'p.txt'), 'p2\n'), [plain, path.join(root, 'nowhere')]), [])
    assert.deepEqual(await readdir(temporary), [])
})

test('a repository inside a repository is skipped, not an error', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write } = opened
    const inner = path.join(app, 'inner')
    await putFiles(inner, { 'i.txt': 'i\n' })
    execFileSync('git', ['-C', inner, 'init'], { stdio: 'ignore' })
    const event = await changed(async () => {
        await write('inner/i.txt', 'i2\n')
        await write('a.txt', 'changed\n')
    })
    assert.deepEqual(names(event.files), ['changed a.txt'])
})

test('a worktree is read like any other repository', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { root, git, changed, undo } = opened
    const tree = path.join(root, 'tree')
    git('worktree', 'add', tree)
    const event = await changed(() => writeFile(path.join(tree, 'a.txt'), 'in the worktree\n'), [tree])
    assert.equal(event.folder, tree)
    assert.deepEqual(names(event.files), ['changed a.txt'])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await readFile(path.join(tree, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n')
})

test('files that cannot be shown say why, and the ones that were not kept cannot be undone', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, commit, undo, read, changes, folder } = opened
    const big = 'x\n'.repeat(3 * 1024 * 1024)
    await write('image.png', new Uint8Array([1, 0, 2]))
    await write('committed.txt', big)
    commit('more')
    await write('big.txt', big)
    const images = await changed(async () => {
        await write('image.png', new Uint8Array([1, 0, 3]))
        await write('min.js', 'a'.repeat(20_000))
    })
    assert.deepEqual(images.files, [{ path: 'image.png', look: 'binary' }, { path: 'min.js', kind: 'new', look: 'large' }])
    // 内容留着，撤销要用，但是不能拿来逐行比
    await assert.rejects(changes.diff(folder, images.changeId, 0))
    await assert.rejects(changes.diff(folder, images.changeId, 1))
    assert.deepEqual(await undo(images), { ok: true })
    assert.equal(await read('min.js'), undefined)

    const large = await changed(async () => {
        await write('big.txt', `${big}more\n`)
        await write('committed.txt', 'small now\n')
        await write('new.txt', big)
    })
    assert.deepEqual(large.files, [{ path: 'big.txt', look: 'large' }, { path: 'committed.txt', look: 'large' }, { path: 'new.txt', kind: 'new', look: 'large' }])
    await assert.rejects(changes.diff(folder, large.changeId, 0))
    assert.deepEqual(await undo(large), { ok: false, problem: 'notKept', path: 'big.txt' })
    assert.equal(await read('committed.txt'), 'small now\n')

    // 一直都太大，也没有变过的，不算
    const after = await changed(() => write('a.txt', 'x\n'))
    assert.deepEqual(names(after.files), ['changed a.txt'])
    const shrunk = await changed(() => write('big.txt', 'small\n'))
    assert.deepEqual(shrunk.files, [{ path: 'big.txt', look: 'large' }])
})

test('files that git stores in another form are not shown, and never written back', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, commit, git, undo, read, root } = opened
    // 相当于 git-crypt：存进 git 的和文件里的不一样
    git('config', 'filter.secret.clean', 'tr a-z b-za')
    git('config', 'filter.secret.smudge', 'tr b-za a-z')
    await write('.gitattributes', '*.key filter=secret\n*.psd filter=lfs\n')
    await write('app.key', 'secret\n')
    await write('design.psd', 'version 1\n')
    commit('more')
    const event = await changed(async () => {
        await write('app.key', 'another\n')
        await rm(path.join(root, 'app', 'design.psd'))
    })
    assert.deepEqual(event.files, [{ path: 'app.key', look: 'large' }, { path: 'design.psd', kind: 'deleted', look: 'large' }])
    assert.deepEqual(await undo(event), { ok: false, problem: 'notKept', path: 'app.key' })
    assert.equal(await read('app.key'), 'another\n')
})

test('content that git had encrypted is not taken for the old file when the turn removes the filter', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, commit, git, undo, read } = opened
    git('config', 'filter.secret.clean', 'tr a-z b-za')
    git('config', 'filter.secret.smudge', 'tr b-za a-z')
    await write('.gitattributes', '*.key filter=secret\n')
    await write('app.key', 'secret\n')
    commit('more')
    const event = await changed(async () => {
        await write('.gitattributes', '')
        await write('app.key', 'another\n')
    })
    assert.deepEqual(event.files, [{ path: '.gitattributes', lines: { added: 0, removed: 1 } }, { path: 'app.key', look: 'large' }])
    assert.deepEqual(await undo(event), { ok: false, problem: 'notKept', path: 'app.key' })
    assert.equal(await read('app.key'), 'another\n')
})

test('a file whose old line endings cannot be brought back exactly is not undone', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, git, undo, read } = opened
    git('config', 'core.autocrlf', 'true')
    // 两种换行混在一起，git 存的时候会变成一种
    await write('mixed.txt', 'one\r\ntwo\nthree\r\n')
    const event = await changed(() => write('mixed.txt', 'changed\n'))
    assert.deepEqual(event.files, [{ path: 'mixed.txt', look: 'large' }])
    assert.deepEqual(await undo(event), { ok: false, problem: 'notKept', path: 'mixed.txt' })
    assert.equal(await read('mixed.txt'), 'changed\n')
})

test('what a turn changed can be read later, whatever happened since', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, changes, folder, commit } = opened
    const event = await changed(async () => {
        await write('a.txt', 'one\n2\nthree\n')
        await write('empty.txt', '')
        await rm(path.join(app, 'src', 'b.txt'))
    })
    await write('a.txt', 'later\n')
    commit('later')
    await rm(path.join(app, '.git'), { recursive: true, force: true })
    assert.deepEqual(names(event.files), ['changed a.txt', 'new empty.txt', 'deleted src/b.txt'])
    assert.deepEqual((await changes.diff(folder, event.changeId, 0)).map(({ before, after, parts }) => [before, after, parts.map(({ text }) => text).join('')]), [
        [1, 1, 'one'],
        [2, undefined, 'two'],
        [undefined, 2, '2'],
        [3, 3, 'three'],
    ])
    assert.deepEqual(await changes.diff(folder, event.changeId, 1), [])
    assert.deepEqual(await changes.diff(folder, event.changeId, 2), [{ before: 1, parts: [{ text: 'b', changed: false }] }])
    await assert.rejects(changes.diff(folder, event.changeId, 3))
    await assert.rejects(changes.diff(folder, '../x', 0))
    await assert.rejects(changes.diff(folder, '11111111-1111-1111-1111-111111111111', 0))
})

test('line endings do not make every line look changed', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, git, commit, undo, read } = opened
    git('config', 'core.autocrlf', 'true')
    await write('w.txt', 'one\r\ntwo\r\n')
    commit('windows')
    const event = await changed(() => write('w.txt', 'one\n2\n'))
    assert.deepEqual(event.files, [{ path: 'w.txt', lines: { added: 1, removed: 1 } }])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('w.txt'), 'one\r\ntwo\r\n')

    git('config', 'core.autocrlf', 'false')
    await write('mac.txt', 'one\r\ntwo\r\n')
    commit('mixed')
    // 只改了换行，不能说什么都没变
    const endings = await changed(() => write('mac.txt', 'one\ntwo\n'))
    assert.deepEqual(endings.files, [{ path: 'mac.txt', lines: { added: 2, removed: 2 } }])
    const last = await changed(() => write('mac.txt', 'one\ntwo'))
    assert.deepEqual(last.files, [{ path: 'mac.txt', lines: { added: 0, removed: 1 } }])
})

test('undo puts everything back, and redo does it again', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, commit, undo, read } = opened
    await write('gone/deep/g.txt', 'g\n')
    await write('old.txt', 'line 1\nline 2\nline 3\n')
    commit('more')
    const before = await fingerprint(path.join(app, 'src'))
    const event = await changed(async () => {
        await write('a.txt', 'changed\n')
        await write('added/deep/n.txt', 'n\n')
        await rm(path.join(app, 'gone'), { recursive: true })
        await rename(path.join(app, 'old.txt'), path.join(app, 'new.txt'))
    })
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('a.txt'), 'one\ntwo\nthree\n')
    assert.equal(await read('gone/deep/g.txt'), 'g\n')
    assert.equal(await read('old.txt'), 'line 1\nline 2\nline 3\n')
    assert.equal(await read('new.txt'), undefined)
    // 空了的文件夹也要去掉
    await assert.rejects(lstat(path.join(app, 'added')))
    assert.deepEqual(await fingerprint(path.join(app, 'src')), before)

    assert.deepEqual(await undo(event, true), { ok: true })
    assert.equal(await read('a.txt'), 'changed\n')
    assert.equal(await read('added/deep/n.txt'), 'n\n')
    await assert.rejects(lstat(path.join(app, 'gone')))
    assert.equal(await read('new.txt'), 'line 1\nline 2\nline 3\n')
    assert.deepEqual((await readdir(app)).filter((name) => name.endsWith('.tmp')), [])
})

test('undo does nothing at all when one of the files has changed since', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, undo, read } = opened
    const event = await changed(async () => {
        await write('a.txt', 'bot\n')
        await write('src/b.txt', 'bot\n')
        await write('new.txt', 'bot\n')
    })
    await write('src/b.txt', 'mine\n')
    assert.deepEqual(await undo(event), { ok: false, problem: 'changed', path: 'src/b.txt' })
    assert.equal(await read('a.txt'), 'bot\n')
    assert.equal(await read('new.txt'), 'bot\n')
    // 自己已经变回去了的不算
    await write('src/b.txt', 'b\n')
    await rm(path.join(app, 'new.txt'))
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('a.txt'), 'one\ntwo\nthree\n')
    await write('a.txt', 'mine\n')
    assert.deepEqual(await undo(event, true), { ok: false, problem: 'changed', path: 'a.txt' })
    assert.equal(await read('src/b.txt'), 'b\n')
})

test('a deleted file that is back in another form is not overwritten', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, undo, read } = opened
    const event = await changed(() => rm(path.join(app, 'a.txt')))
    await write('a.txt', 'somebody wrote this\n')
    assert.deepEqual(await undo(event), { ok: false, problem: 'changed', path: 'a.txt' })
    await rm(path.join(app, 'a.txt'))
    await write('a.txt/inside.txt', 'a folder now\n')
    assert.deepEqual(await undo(event), { ok: false, problem: 'changed', path: 'a.txt' })
    assert.equal(await read('a.txt/inside.txt'), 'a folder now\n')
})

test('undo works when a file and a folder took each other’s place', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, undo, read } = opened
    const event = await changed(async () => {
        await rm(path.join(app, 'a.txt'))
        await write('a.txt/x.txt', 'x\n')
        await rm(path.join(app, 'src'), { recursive: true })
        await write('src', 'a file now\n')
    })
    assert.deepEqual(names(event.files), ['deleted a.txt', 'new a.txt/x.txt', 'new src', 'deleted src/b.txt'])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('a.txt'), 'one\ntwo\nthree\n')
    assert.equal(await read('src/b.txt'), 'b\n')
    assert.deepEqual(await undo(event, true), { ok: true })
    assert.equal(await read('src'), 'a file now\n')

    // 那个文件夹里后来又多了别的文件，删不掉，要全部变回去
    await write('a.txt/mine.txt', 'mine\n')
    const errors = muteConsole(t, 'error')
    assert.deepEqual(await undo(event), { ok: false, problem: 'failed' })
    assert.ok(errors() > 0)
    assert.equal(await read('a.txt/x.txt'), 'x\n')
    assert.equal(await read('a.txt/mine.txt'), 'mine\n')
    assert.equal(await read('src'), 'a file now\n')
})

test('undo keeps the permissions of a file, and brings links back', { skip: process.platform === 'win32' && 'Windows has no such permissions, and links need a setting' }, async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, commit, undo } = opened
    const at = (file: string): string => path.join(app, file)
    const mode = async (file: string): Promise<number> => (await stat(at(file))).mode & 0o777
    await write('run.sh', '#!/bin/sh\n')
    await chmod(at('run.sh'), 0o750)
    await write('private.txt', 'p\n')
    await chmod(at('private.txt'), 0o600)
    await write('plain.sh', '#!/bin/sh\n')
    await symlink('a.txt', at('link'))
    commit('more')
    const event = await changed(async () => {
        await rm(at('run.sh'))
        await writeFile(at('private.txt'), 'changed\n')
        await chmod(at('plain.sh'), 0o755)
        await rm(at('link'))
        await symlink('src/b.txt', at('link'))
    })
    assert.deepEqual(event.files, [
        { path: 'link', lines: { added: 1, removed: 1 } },
        { path: 'plain.sh', lines: { added: 0, removed: 0 } },
        { path: 'private.txt', lines: { added: 1, removed: 1 } },
        { path: 'run.sh', kind: 'deleted', lines: { added: 0, removed: 1 } },
    ])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await readlink(at('link')), 'a.txt')
    assert.equal(await mode('private.txt'), 0o600)
    assert.equal((await mode('plain.sh')) & 0o111, 0)
    assert.equal((await mode('run.sh')) & 0o100, 0o100)
    assert.deepEqual(await undo(event, true), { ok: true })
    assert.equal(await readlink(at('link')), 'src/b.txt')
    assert.equal((await mode('plain.sh')) & 0o100, 0o100)

    // 没提交过的文件，原来只有自己能看的，找回来还是只有自己能看
    await write('my.pem', 'secret\n')
    await chmod(at('my.pem'), 0o600)
    const deleted = await changed(() => rm(at('my.pem')))
    assert.deepEqual(await undo(deleted), { ok: true })
    assert.equal(await mode('my.pem'), 0o600)

    // 后来改了能不能运行，也是变过了
    const edited = await changed(() => writeFile(at('private.txt'), 'changed again\n'))
    await chmod(at('private.txt'), 0o700)
    assert.deepEqual(await undo(edited), { ok: false, problem: 'changed', path: 'private.txt' })
    assert.equal(await mode('private.txt'), 0o700)
    // 只改了能不能运行的，自己已经改回去了
    const executable = await changed(() => chmod(at('src/b.txt'), 0o755))
    await chmod(at('src/b.txt'), 0o644)
    assert.deepEqual(await undo(executable), { ok: true })

    // 链接很短，指到的文件再大也没关系
    await write('.gitignore', 'big.bin\n')
    await write('big.bin', 'x'.repeat(6 * 1024 * 1024))
    const linked = await changed(() => symlink('big.bin', at('to-big')))
    assert.deepEqual(linked.files, [{ path: 'to-big', kind: 'new', lines: { added: 1, removed: 0 } }])
})

test('something that is not a file is never waited for', { skip: process.platform === 'win32' && 'Windows has no named pipes in folders' }, async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, undo } = opened
    const event = await changed(() => write('a.txt', 'bot\n'))
    await rm(path.join(app, 'a.txt'))
    execFileSync('mkfifo', [path.join(app, 'a.txt')])
    // 去读它的话，会一直等到有人往里面写
    assert.deepEqual(await undo(event), { ok: false, problem: 'changed', path: 'a.txt' })
    const deleted = await changed(() => write('src/b.txt', 'bot\n'))
    assert.deepEqual(names(deleted.files), ['changed src/b.txt'])
})

test('undo never writes through a link that leads out of the repository', { skip: process.platform === 'win32' && 'links need a setting on Windows' }, async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, root, changed, write, undo } = opened
    const event = await changed(() => write('src/b.txt', 'bot\n'))
    const outside = path.join(root, 'outside')
    await putFiles(outside, { 'b.txt': 'bot\n' })
    await rm(path.join(app, 'src'), { recursive: true })
    await symlink(outside, path.join(app, 'src'))
    assert.deepEqual(await undo(event), { ok: false, problem: 'changed', path: 'src/b.txt' })
    assert.equal(await readFile(path.join(outside, 'b.txt'), 'utf8'), 'bot\n')
})

test('files that were there but ignored are not new, and undo does not delete them', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, commit, undo, read } = opened
    await write('.gitignore', '.env\nlogs/\n')
    commit('ignore')
    await write('.env', 'TOKEN=1\n')
    // 和下一步隔开一点，时间才比得出先后
    await new Promise((resolve) => setTimeout(resolve, 30))
    const event = await changed(async () => {
        await write('.gitignore', 'logs/\n')
        await write('new.txt', 'n\n')
    })
    assert.deepEqual(names(event.files), ['changed .gitignore', 'new new.txt'])
    assert.deepEqual(await undo(event), { ok: true })
    assert.equal(await read('.env'), 'TOKEN=1\n')

    // 不再忽略它，还改了它：时间看不出它早就有了，要看原来的 .gitignore
    const both = await changed(async () => {
        await write('.gitignore', 'logs/\n')
        await write('.env', 'TOKEN=2\n')
        await write('src/.gitignore', '*.log\n')
    })
    assert.deepEqual(names(both.files), ['changed .gitignore', 'new src/.gitignore'])
    assert.deepEqual(await undo(both), { ok: true })
    assert.equal(await read('.env'), 'TOKEN=2\n')
    // 子文件夹里的 .gitignore 也算
    await write('src/.gitignore', '*.key\n')
    await write('src/my.key', 'k\n')
    const inner = await changed(async () => {
        await write('src/.gitignore', '')
        await write('src/my.key', 'k2\n')
        await write('src/[a] b.txt', 'o\n')
    })
    assert.deepEqual(names(inner.files), ['changed src/.gitignore', 'new src/[a] b.txt'])

    // 反过来，开始忽略的文件还在，不是删掉了
    await write('notes.txt', 'n\n')
    const ignoring = await changed(() => write('.gitignore', '.env\nlogs/\nnotes.txt\n*.key\n'))
    assert.deepEqual(names(ignoring.files), ['changed .gitignore'])
})

test('when writing fails halfway, the files that were already changed are put back', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, undo, read, folder } = opened
    const event = await changed(async () => {
        await write('a.txt', 'bot\n')
        await write('new.txt', 'bot\n')
        await write('src/b.txt', 'bot\n')
    })
    const fs = await import('node:fs')
    const errors = muteConsole(t, 'error')
    const real = fs.promises.rename
    let failed = false
    t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
        if (to === path.join(app, 'src', 'b.txt') && !failed) {
            failed = true
            throw Object.assign(new Error('locked'), { code: 'EPERM' })
        }
        return real(from, to)
    })
    applyFsMocks(t)
    assert.deepEqual(await undo(event), { ok: false, problem: 'failed' })
    assert.equal(errors(), 1)
    assert.equal(await read('a.txt'), 'bot\n')
    assert.equal(await read('new.txt'), 'bot\n')
    assert.equal(await read('src/b.txt'), 'bot\n')
    assert.deepEqual((await readdir(path.join(app, 'src'))).sort(), ['b.txt'])
    assert.deepEqual(await undo(event), { ok: true })

    // 记录坏了的话，一个文件都不动
    await writeFile(path.join(folder, `${event.changeId}.json`), '{"root":"relative","keep":[],"files":[]}')
    assert.deepEqual(await undo(event, true), { ok: false, problem: 'failed' })
    assert.equal(await read('a.txt'), 'one\ntwo\nthree\n')
})

test('a file saved by somebody else while undo is writing is kept, and the rest is put back', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, undo, read } = opened
    const event = await changed(async () => {
        await write('a.txt', 'bot\n')
        await write('src/b.txt', 'bot\n')
    })
    const fs = await import('node:fs')
    const real = fs.promises.rename
    t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
        // 写第一个文件的时候，别的程序正好保存了第二个
        if (to === path.join(app, 'a.txt') && (await read('src/b.txt')) === 'bot\n') await writeFile(path.join(app, 'src', 'b.txt'), 'mine\n')
        return real(from, to)
    })
    applyFsMocks(t)
    assert.deepEqual(await undo(event), { ok: false, problem: 'changed', path: 'src/b.txt' })
    assert.equal(await read('src/b.txt'), 'mine\n')
    assert.equal(await read('a.txt'), 'bot\n')
})

test('a file that cannot be read any more halfway through undo stops it, and the rest is put back', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changed, write, undo, read } = opened
    const event = await changed(async () => {
        await write('a.txt', 'bot\n')
        await write('src/b.txt', 'bot\n')
    })
    const fs = await import('node:fs')
    const errors = muteConsole(t, 'error')
    const real = fs.promises.readFile
    let reads = 0
    t.mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof real>) => {
        // 第一次是动手之前全部核对，第二次是写它之前再核对
        if (args[0] === path.join(app, 'src', 'b.txt') && ++reads === 2) throw Object.assign(new Error('locked'), { code: 'EACCES' })
        return real(...args)
    })
    applyFsMocks(t)
    assert.deepEqual(await undo(event), { ok: false, problem: 'failed' })
    assert.equal(reads, 2)
    assert.equal(errors(), 1)
    assert.equal(await read('a.txt'), 'bot\n')
    assert.equal(await read('src/b.txt'), 'bot\n')
})

test('nothing is undone while a bot is working in the same repository', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, root, changes, folder, changed, write, undo } = opened
    const event = await changed(() => write('a.txt', 'bot\n'))
    const elsewhere = path.join(root, 'plain')
    await mkdir(elsewhere)
    const other = await changes.begin([elsewhere])
    assert.deepEqual(await undo(event), { ok: true })
    assert.deepEqual(await undo(event, true), { ok: true })
    await changes.cancel(other)

    const running = await changes.begin([app])
    assert.deepEqual(await undo(event), { ok: false, problem: 'busy' })
    await changes.finish(running, folder)
    // 还没找完有哪些仓库时，不知道是不是同一个
    const starting = changes.begin([app])
    assert.deepEqual(await undo(event), { ok: false, problem: 'busy' })
    await changes.cancel(await starting)
    assert.deepEqual(await undo(event), { ok: true })
})

test('two chats working in the same repository at the same time are both told', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, changes, folder, write } = opened
    const first = await changes.begin([app])
    const second = await changes.begin([path.join(app, 'src')])
    await write('src/b.txt', 'changed\n')
    const [secondEvent] = await changes.finish(second, folder)
    const third = await changes.begin([app])
    const [firstEvent] = await changes.finish(first, folder)
    assert.ok(firstEvent?.type === 'files_changed' && secondEvent?.type === 'files_changed')
    assert.equal(firstEvent.others, true)
    assert.equal(secondEvent.others, true)
    await write('a.txt', 'changed\n')
    // 第三个只和第一个重叠
    const [thirdEvent] = await changes.finish(third, folder)
    assert.ok(thirdEvent?.type === 'files_changed' && thirdEvent.others)
    const alone = await changes.begin([app])
    await write('a.txt', 'again\n')
    const [aloneEvent] = await changes.finish(alone, folder)
    assert.ok(aloneEvent?.type === 'files_changed' && !aloneEvent.others)
})

test('a turn that could not be recorded says so', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { app, folder, write, changes, temporary, root } = opened
    muteConsole(t, 'warn')
    // 时间到了
    const slow = new TurnChanges({ begin: 0, finish: 10_000 })
    assert.deepEqual(await slow.finish(await slow.begin([app]), folder), [{ type: 'changes_not_recorded' }])
    const slowEnd = new TurnChanges({ begin: 10_000, finish: 0 })
    const running = await slowEnd.begin([app])
    await write('a.txt', 'changed\n')
    assert.deepEqual(await slowEnd.finish(running, folder), [{ type: 'changes_not_recorded' }])
    // 会话没有保存下来，没有地方放
    assert.deepEqual(await changes.finish(await changes.begin([app]), undefined), [{ type: 'changes_not_recorded' }])
    // 会话刚被删掉，不能又把它的文件夹建出来
    await rm(path.join(root, 'session'), { recursive: true })
    const deleted = await changes.begin([app])
    await write('a.txt', 'changed again\n')
    assert.deepEqual(await changes.finish(deleted, folder), [{ type: 'changes_not_recorded' }])
    await assert.rejects(stat(path.join(root, 'session')))
    // 只有其中一个仓库出了问题，另一个照样有
    await mkdir(path.join(root, 'session'))
    const api = path.join(root, 'api')
    await putFiles(api, { 'c.txt': 'c\n' })
    execFileSync('git', ['-C', api, 'init'], { stdio: 'ignore' })
    const both = await changes.begin([app, api])
    await write('a.txt', 'changed once more\n')
    await rm(path.join(api, '.git'), { recursive: true, force: true })
    const events = await changes.finish(both, folder)
    assert.deepEqual(events.map((event) => [event.type, event.repo]), [['files_changed', 'app'], ['changes_not_recorded', 'api']])
    assert.deepEqual(await readdir(temporary), [])
})

test('the same content is kept only once', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changed, write, folder } = opened
    await changed(() => write('a.txt', 'two\n'))
    await changed(() => write('a.txt', 'three\n'))
    await changed(() => write('a.txt', 'two\n'))
    assert.equal((await readdir(path.join(folder, 'contents'))).length, 3)
    assert.equal((await readdir(folder)).filter((name) => name.endsWith('.json')).length, 3)
})

test('leftovers of a crash are removed after a day', async (t) => {
    const { root } = await createWorkspace(t)
    const day = 24 * 60 * 60
    for (const name of ['agent-home-turn-old', 'agent-home-turn-new', 'other-old']) {
        await putFiles(path.join(root, name), { 'x.txt': 'x' })
        if (name.endsWith('old')) await utimes(path.join(root, name), Date.now() / 1000 - 2 * day, Date.now() / 1000 - 2 * day)
    }
    await removeOldSnapshots(root)
    assert.deepEqual((await readdir(root)).filter((name) => name.includes('-')).sort(), ['agent-home-turn-new', 'other-old'])
    await removeOldSnapshots(path.join(root, 'nowhere'))
})

test('the agent hears about what was undone since the last message', () => {
    const folder = path.resolve('shop')
    const at = (file: string): string => path.join(folder, file)
    const changed = (changeId: string, ...files: ChangedFile[]): HistoryEntry => ({ type: 'files_changed', changeId, folder, files })
    const entries: HistoryEntry[] = [
        { type: 'user', text: 'hi' },
        changed('1', { path: 'a.txt' }, { path: 'src/new.txt', from: 'old.txt' }),
        { type: 'turn_end', reason: 'end_turn' },
        { type: 'changes_undone', changeId: '1' },
        { type: 'user', text: 'next' },
        { type: 'undo_told', changeIds: ['1'] },
        changed('2', { path: 'b.txt' }),
        changed('3', { path: 'c.txt' }),
        { type: 'changes_redone', changeId: '1' },
        { type: 'changes_undone', changeId: '2' },
        { type: 'changes_undone', changeId: '3' },
        { type: 'changes_redone', changeId: '3' },
    ]
    assert.deepEqual([...findReverted(entries)], [
        ['1', { files: [at('a.txt'), at('old.txt'), at('src/new.txt')], undone: false }],
        ['2', { files: [at('b.txt')], undone: true }],
        // 撤销了又改回来的也要说：同一个文件可能在别的一轮里也撤销过
        ['3', { files: [at('c.txt')], undone: false }],
    ])
    assert.equal(findReverted(entries.slice(0, 6)).size, 0)
    // 发了消息不等于说过了：/compact 这样的命令带不了
    assert.deepEqual([...findReverted(entries.slice(0, 5)).keys()], ['1'])
    const reverted = new Map<string, Reverted>()
    addReverted(reverted, '1', { files: ['x'], undone: true })
    addReverted(reverted, '2', { files: ['x'], undone: true })
    addReverted(reverted, '1', { files: ['x'], undone: false })
    // 最后一次排在最后
    assert.deepEqual([...reverted.values()].map(({ undone }) => undone), [true, false])
})

test('committing waits for no one: it is refused while a bot works here, and a new turn waits for it', async (t) => {
    const opened = await open(t)
    if (!opened) return
    const { changes, app } = opened
    const running = await changes.begin([app])
    assert.equal(changes.isBusy(app), true)
    assert.equal(await changes.whileIdle(app, async () => 'done'), undefined)
    // 别的仓库不受影响
    assert.equal(await changes.whileIdle(path.join(app, 'other'), async () => 'done'), 'done')
    await changes.cancel(running)

    const order: string[] = []
    let start = (): void => {}
    const started = new Promise<void>((resolve) => (start = resolve))
    const committing = changes.whileIdle(app, async () => {
        start()
        await new Promise((resolve) => setTimeout(resolve, 200))
        order.push('committed')
        return 'done'
    })
    await started
    // 别的仓库里照常开始
    const elsewhere = await changes.begin([path.dirname(app)])
    assert.equal(order.length, 0)
    await changes.cancel(elsewhere)
    const next = changes.begin([app]).then((turn) => {
        order.push('started')
        return turn
    })
    assert.equal(await committing, 'done')
    await changes.cancel(await next)
    assert.deepEqual(order, ['committed', 'started'])
    // 两个提交都在等同一个时，也是一个一个来
    let active = 0
    const work = async (): Promise<number> => {
        active++
        await new Promise((resolve) => setTimeout(resolve, 20))
        return active--
    }
    assert.deepEqual(await Promise.all([changes.whileIdle(app, work), changes.whileIdle(app, work), changes.whileIdle(app, work)]), [1, 1, 1])
    // 没做成的不影响后面的
    await assert.rejects(changes.whileIdle(app, async () => Promise.reject(new Error('no'))))
    assert.equal(await changes.whileIdle(app, async () => 'done'), 'done')
})
