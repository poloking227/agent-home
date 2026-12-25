import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { gitUserName } from '../src/gitUser.ts'
import { createWorkspace } from './helpers.ts'

/** 这个文件里的 git 都不看这台电脑上的设置 */
async function openRepository(t: TestContext): Promise<{ app: string; root: string; git: (...args: string[]) => void }> {
    const { app, root } = await createWorkspace(t)
    const config = path.join(root, 'gitconfig')
    await writeFile(config, '')
    setEnv(t, { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' })
    return { app, root, git: (...args) => void execFileSync('git', ['-C', app, ...args], { stdio: 'ignore' }) }
}

function setEnv(t: TestContext, env: Record<string, string>): void {
    for (const [name, value] of Object.entries(env)) {
        const before = process.env[name]
        process.env[name] = value
        t.after(() => {
            if (before === undefined) delete process.env[name]
            else process.env[name] = before
        })
    }
}

test('the name is the one git uses in that folder', async (t) => {
    const { app, root, git } = await openRepository(t)
    try {
        git('init')
    } catch {
        t.skip('git is not installed.')
        return
    }
    assert.equal(await gitUserName(app), undefined)
    await writeFile(path.join(root, 'gitconfig'), '[user]\n\tname = Ann Lee\n')
    assert.equal(await gitUserName(app), 'Ann Lee')
    // 仓库里自己设的优先
    git('config', 'user.name', '安 Ann')
    await mkdir(path.join(app, 'src'))
    assert.equal(await gitUserName(path.join(app, 'src')), '安 Ann')
})

test('no folder or no git is no name, not an error', async (t) => {
    const { app, root } = await openRepository(t)
    assert.equal(await gitUserName(path.join(root, 'gone')), undefined)
    setEnv(t, { PATH: path.join(root, 'empty') })
    assert.equal(await gitUserName(app), undefined)
})
