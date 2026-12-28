import type { Repository } from './gitSnapshot.ts'
import { writeGit } from './gitWrite.ts'
import { findNewPullRequestLink } from './remote.ts'
import type { PushResult } from './repository.ts'
import { readBranch, type BranchInfo } from './repositoryState.ts'

/** 推送现在的分支。不会强行推送，所以不会盖掉别人的提交 */

/** 第一次推送一个大仓库、或者推送前的检查要跑测试时，可能要好几分钟 */
const PUSH_LIMIT_MS = 15 * 60_000
const READ_LIMIT_MS = 15_000

/** 推送到了哪里。link 是网站给的新建 PR 的地址，不一定有 */
export type Pushed = { info: BranchInfo; link?: string }

/** @param expected 用户看到的分支。之后可能在终端里换过了，不能推送用户没看到的 */
export async function pushBranch(repository: Repository, expected: string, searchPath: string): Promise<{ result: PushResult; done?: Pushed }> {
    try {
        const info = await readBranch(repository, AbortSignal.timeout(READ_LIMIT_MS))
        const { branch, head, remote, target, tracked } = info
        if (branch !== expected) return { result: { ok: false, problem: 'moved' } }
        if (head === undefined || !remote || target === undefined) return { result: { ok: false, problem: 'failed', output: 'There is no branch or no remote to push to.' } }
        // 写明推哪个分支到哪里，不管用户的 push.default 怎么设。--porcelain 的结果是给程序看的，格式不会变
        const args = ['push', '--porcelain', ...(tracked ? [] : ['--set-upstream']), remote.name, `refs/heads/${branch}:refs/heads/${target}`]
        const { code, stdout, stderr, output } = await writeGit(repository, args, { searchPath, timeout: PUSH_LIMIT_MS })
        if (code === 0) return { result: { ok: true }, done: { info, link: findNewPullRequestLink(stderr) } }
        const problem = findPushProblem(stdout, stderr)
        return { result: { ok: false, problem, ...((problem === 'failed' || problem === 'declined') && output.trim() && { output: withoutPassword(output.trim()) }) } }
    } catch (error) {
        console.error('[git] pushing failed:', withoutPassword(String(error)))
        return { result: { ok: false, problem: 'failed', ...(error instanceof Error && { output: withoutPassword(error.message) }) } }
    }
}

/** stdout 是 --porcelain 的结果，没推上去的那一行用 ! 开头 */
export function findPushProblem(stdout: string, stderr: string): Extract<PushResult, { ok: false }>['problem'] {
    const rejected = /^!\t.*$/m.exec(stdout)?.[0] ?? ''
    if (/\[rejected\].*\((fetch first|non-fast-forward|stale info|needs force)\)/.test(rejected)) return 'behind'
    // 不让直接推的分支，换一个分支就行。别的拒绝（比如里面有密钥、文件太大）换了也没用，要看那边的原话
    if (/\[remote rejected\]/.test(rejected)) return /protected branch|not allowed to push|GH006/i.test(`${rejected}\n${stderr}`) ? 'refused' : 'declined'
    // 只看 git 和 ssh 自己说的。推送前的检查也会写到这里，里面可能碰巧有 permission denied
    const own = stderr.split(/\r?\n/).filter((line) => /^(fatal|remote|ERROR): |^[^\s:]+: Permission denied \(|^Host key verification failed/.test(line)).join('\n')
    if (/authentication failed|could not read (username|password)|permission denied|permission to .* denied|terminal prompts disabled|host key verification failed|invalid (username|credentials)|access denied|repository not found|returned error: 40[13]/i.test(own)) return 'login'
    return 'failed'
}

/** 远程仓库的地址里可能写着密码或者 token，不能显示出来，也不能记进日志 */
export const withoutPassword = (text: string): string => text.replace(/(\bhttps?:\/\/)[^\s/@]+@/gi, '$1')
