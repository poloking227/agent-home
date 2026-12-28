import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { commitFiles, type Committed } from '../src/gitCommit.ts'
import { findRepositories, type Repository } from '../src/gitSnapshot.ts'
import { readRepository } from '../src/repositoryState.ts'
import type { CommitDraft, CommitResult, RepositoryState } from '../src/repository.ts'
import { openRepository, type Repository as TestRepository } from './gitHelpers.ts'
import { putFiles } from './helpers.ts'

/** 测试提交、推送和开 PR 用的。远程仓库是旁边的一个文件夹，不会推到别处去。文件名不带 .test，所以不会被当成测试运行 */

export type Opened = TestRepository & {
    /** 相当于 GitHub 上的那个仓库 */
    remote: string
    repository: Repository
    state: () => Promise<RepositoryState>
    /** 提交，没写的用现在的样子 */
    commitChosen: (draft: Partial<CommitDraft>, signal?: AbortSignal) => Promise<{ result: CommitResult; done?: Committed }>
    /** 运行 git，返回它的输出 */
    ask: (...args: string[]) => string
    write: (file: string, text: string) => Promise<void>
    read: (file: string) => Promise<string>
    /** 放一个 hook，内容是 sh 脚本 */
    hook: (name: string, script: string) => Promise<void>
}

/** 一个提交过 a.txt、b.txt，推送过 main 的仓库。没有装 git 时跳过 */
export async function openWithRemote(t: TestContext): Promise<Opened | undefined> {
    const opened = await openRepository(t)
    if (!opened) {
        t.skip('git is not installed.')
        return undefined
    }
    const { app, root, git, commit } = opened
    const remote = path.join(root, 'remote.git')
    const ask = (...args: string[]): string => execFileSync('git', ['-C', app, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    await putFiles(app, { 'a.txt': 'one\ntwo\n', 'b.txt': 'b\n' })
    commit('first')
    execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
    git('remote', 'add', 'origin', remote)
    git('push', '-u', 'origin', 'main')
    git('remote', 'set-head', 'origin', 'main')
    const [repository] = await findRepositories([app], AbortSignal.timeout(5_000))
    if (!repository) throw new Error('The test repository was not found')
    const state = (): Promise<RepositoryState> => readRepository(repository, AbortSignal.timeout(10_000))
    return {
        ...opened,
        remote,
        repository,
        state,
        ask,
        commitChosen: async (draft, signal = new AbortController().signal) => {
            const { branch } = await state()
            return commitFiles(repository, { files: [], message: 'Change it', onBranch: branch, ...draft }, process.env.PATH ?? '', signal)
        },
        write: async (file, text) => {
            await mkdir(path.dirname(path.join(app, file)), { recursive: true })
            await writeFile(path.join(app, file), text)
        },
        read: (file) => readFile(path.join(app, file), 'utf8'),
        hook: async (name, script) => {
            const file = path.join(app, '.git', 'hooks', name)
            await mkdir(path.dirname(file), { recursive: true })
            await writeFile(file, `#!/bin/sh\n${script}\n`)
            await chmod(file, 0o755)
        },
    }
}
