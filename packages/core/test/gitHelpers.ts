import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { createWorkspace, type Workspace } from './helpers.ts'

/** 用真的 git 测试时用的，文件名不带 .test，所以不会被当成测试运行 */

export type Repository = Workspace & {
    /** 在 app 里运行 git，失败时抛出错误 */
    git: (...args: string[]) => void
    /** 把全部改动提交 */
    commit: (message: string) => void
}

/** 新建一个仓库，在 app 里。不看这台电脑上的设置，换行也不自动转换，在每个系统上都一样。没有装 git 时返回 undefined */
export async function openRepository(t: TestContext, workspace?: Workspace): Promise<Repository | undefined> {
    const opened = workspace ?? (await createWorkspace(t))
    const { app, root } = opened
    const config = path.join(root, 'gitconfig')
    await writeFile(config, '[user]\n\tname = Ann\n\temail = ann@example.com\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n')
    setEnv(t, { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' })
    const git = (...args: string[]): void => void execFileSync('git', ['-C', app, ...args], { stdio: 'ignore' })
    try {
        git('init')
    } catch {
        return undefined
    }
    return {
        ...opened,
        git,
        commit: (message) => {
            git('add', '--all')
            git('commit', '-m', message)
        },
    }
}

/** 换掉环境变量，测试结束时改回来 */
export function setEnv(t: TestContext, env: Record<string, string>): void {
    for (const [name, value] of Object.entries(env)) {
        const before = process.env[name]
        process.env[name] = value
        t.after(() => {
            if (before === undefined) delete process.env[name]
            else process.env[name] = before
        })
    }
}
