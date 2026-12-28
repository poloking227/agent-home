import { findProgram } from './agentProgram.ts'
import { git, type Repository } from './gitSnapshot.ts'
import { withoutPassword } from './gitPush.ts'
import { countCommits, MAX_PATHS_LENGTH, mayHoldSecrets, readBranch, type BranchInfo } from './repositoryState.ts'
import type { PullRequest, PullRequestBase, PullRequestDraft, PullRequestState } from './repository.ts'
import { runCommand, type Finished } from './runCommand.ts'

/** 在 GitHub 上开 PR，用的是用户自己装的命令行工具 gh。登录由它自己处理，我们不碰密码和 token */

const ASK_LIMIT_MS = 15_000
const CREATE_LIMIT_MS = 60_000
/** 可以合并到的分支最多列这么多个，最近有提交的在前面 */
const MAX_BRANCHES = 200
/** 给 agent 看的，每样最多这么长，见 writer.ts */
const TEMPLATES = ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md', 'docs/pull_request_template.md', 'docs/PULL_REQUEST_TEMPLATE.md']

const QUERY = `query($owner: String!, $name: String!, $branch: String!) {
    repository(owner: $owner, name: $name) {
        isFork
        pullRequests(headRefName: $branch, first: 10, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number state url baseRefName headRefOid isCrossRepository } }
    }
}`

type Answer = { data?: { repository?: { isFork: boolean; pullRequests: { nodes: { number: number; state: 'OPEN' | 'CLOSED' | 'MERGED'; url: string; baseRefName: string; headRefOid: string; isCrossRepository: boolean }[] } } | null } }

/** 找到的 PR，多一个网页的地址 */
export type FoundPullRequest = PullRequest & { url: string }

/** 只有 GitHub 的仓库、装了 gh、登录过、问得到时才能在 App 里开；别的都在浏览器里开 */
export async function findPullRequest(repository: Repository, searchPath: string): Promise<{ state: PullRequestState; pr?: FoundPullRequest }> {
    const info = await readBranch(repository, AbortSignal.timeout(ASK_LIMIT_MS))
    const browser = { state: { how: info.remote?.home === undefined ? ('none' as const) : ('browser' as const) } }
    const repo = githubRepository(info)
    if (!repo || info.target === undefined) return browser
    const [owner = '', name = ''] = repo.split('/')
    const answer = await gh(['api', 'graphql', '--hostname', 'github.com', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `branch=${info.target}`], searchPath, ASK_LIMIT_MS).catch((error: unknown) => {
        console.warn('[pull-request] could not ask GitHub:', error)
        return undefined
    })
    // 没装，或者没登录（退出码是 4）、没有网络
    if (!answer || answer.code !== 0) return browser
    const found = (JSON.parse(answer.stdout) as Answer).data?.repository
    // fork 出来的仓库，PR 一般要开到原来的仓库里，网页上选得清楚
    if (!found || found.isFork) return browser
    const own = found.pullRequests.nodes.filter((item) => !item.isCrossRepository)
    const merged = own.filter((item) => item.state === 'MERGED')
    // 合并以后又提交了新的，要再开一个。别人也往这个分支推过的话，这里的会比合进去的少几个提交，那不算新的，要看最近合并的那个里有没有
    const node = own.find((item) => item.state === 'OPEN') ?? merged.find((item) => item.headRefOid === info.head) ?? (merged[0] && info.head !== undefined && (await hasCommit(repo, merged[0].number, info.head, searchPath)) ? merged[0] : undefined)
    if (!node) return { state: { how: 'app' } }
    const pr: PullRequest = { number: node.number, into: node.baseRefName, ...(node.state === 'MERGED' && { merged: true }) }
    return { state: { how: 'app', pr }, pr: { ...pr, url: node.url } }
}

/** 这个提交在不在 PR 里。只看最后 100 个，问不到时当作不在 */
async function hasCommit(repo: string, number: number, commit: string, searchPath: string): Promise<boolean> {
    const [owner = '', name = ''] = repo.split('/')
    const query = 'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { commits(last: 100) { nodes { commit { oid } } } } } }'
    const answer = await gh(['api', 'graphql', '--hostname', 'github.com', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`], searchPath, ASK_LIMIT_MS).catch(() => undefined)
    // 只在回答里找，不用一层层解开
    return answer?.code === 0 && answer.stdout.includes(`"${commit}"`)
}

/** 只看是不是 GitHub 的仓库，不看有没有装 gh */
export const isOnGithub = (info: BranchInfo): boolean => githubRepository(info) !== undefined

/** 开 PR。分支要已经推送过。没开成时抛出错误，说明可以直接给用户看 */
export async function createPullRequest(repository: Repository, { branch, into, title, body, draft }: PullRequestDraft, searchPath: string): Promise<FoundPullRequest> {
    const info = await readBranch(repository, AbortSignal.timeout(ASK_LIMIT_MS))
    const repo = githubRepository(info)
    if (!repo || info.target === undefined) throw new Error('This repository is not on GitHub.')
    if (info.branch !== branch) throw new Error(`This folder is not on ${branch} any more, so no pull request was created.`)
    // 写明是 github.com：用户可能用 GH_HOST 设了别的
    const args = ['pr', 'create', '--repo', `github.com/${repo}`, '--head', info.target, '--base', into, `--title=${title}`, '--body-file', '-', ...(draft ? ['--draft'] : [])]
    const answer = await gh(args, searchPath, CREATE_LIMIT_MS, body)
    if (!answer) throw new Error('The GitHub CLI could not be found.')
    const url = /https:\/\/\S+\/pull\/(\d+)/.exec(answer.stdout)
    if (answer.code !== 0 || !url) throw new Error(`GitHub could not create it: ${cleanError(answer.stderr) || 'no reason was given.'}`)
    return { number: Number(url[1]), into, url: url[0] }
}

/** gh 的报错前后有它自己加的字，只留原因 */
const cleanError = (text: string): string => withoutPassword(text).trim().replace(/^((pull request create failed|GraphQL): )+/gm, '').replace(/ \(createPullRequest\)$/gm, '')

/** 比如 poloking227/agent-home。不在 GitHub 上的是 undefined */
export const githubRepository = ({ remote }: BranchInfo): string | undefined => (remote?.host === 'github.com' && remote.path?.split('/').length === 2 ? remote.path : undefined)

/** 没有装 gh 时是 undefined */
export async function gh(args: string[], searchPath: string, timeout: number, input?: string): Promise<Finished | undefined> {
    const { command } = await findProgram({ command: 'gh', override: 'GH_PATH' }, searchPath)
    if (!command) return undefined
    return runCommand(command, args, { env: { ...process.env, PATH: searchPath, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }, timeout, input })
}

/** 和要合并到的分支比一比。没有给，或者已经没有那个分支时，用仓库的默认分支 */
export async function comparePullRequest(repository: Repository, wanted: string | undefined): Promise<PullRequestBase> {
    const signal = AbortSignal.timeout(ASK_LIMIT_MS)
    const info = await readBranch(repository, signal)
    const branches = await listBases(repository, info, signal)
    const into = wanted !== undefined && branches.includes(wanted) ? wanted : (branches[0] ?? '')
    if (into === '' || !info.remote) return { branches, into, commits: 0, files: 0 }
    const base = `refs/remotes/${info.remote.name}/${into}`
    const [commits, files] = await Promise.all([countCommits(repository, 'HEAD', [base], signal), git(repository.root, ['diff', '--name-only', '--no-ext-diff', '-z', `${base}...HEAD`], { signal }).catch(() => '')])
    return { branches, into, commits, files: files.split('\0').filter(Boolean).length }
}

async function listBases(repository: Repository, { remote, target, defaultBranch }: BranchInfo, signal: AbortSignal): Promise<string[]> {
    if (!remote) return []
    const prefix = `refs/remotes/${remote.name}/`
    const names = (await git(repository.root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', prefix], { signal })).split(/\r?\n/).filter(Boolean).map((name) => name.slice(prefix.length))
    const others = names.filter((name) => name !== 'HEAD' && name !== target && name !== defaultBranch).slice(0, MAX_BRANCHES)
    // 克隆的时候没有记默认分支的，main 或者 master 排在前面
    const first = defaultBranch !== undefined && names.includes(defaultBranch) ? defaultBranch : others.find((name) => name === 'main' || name === 'master')
    return first === undefined ? others : [first, ...others.filter((name) => name !== first)]
}

/** 给 agent 写 PR 用的：这个分支有哪些提交、具体改了什么、仓库里的模板 */
export async function describeBranch(repository: Repository, into: string, signal: AbortSignal): Promise<{ branch: string; commits: string; patch: string; template: string }> {
    const { remote, branch = '' } = await readBranch(repository, signal)
    const base = `refs/remotes/${remote?.name}/${into}`
    const [commits, patch, template] = await Promise.all([
        git(repository.root, ['log', '--reverse', '--no-merges', '--format=- %B', `${base}..HEAD`], { signal }),
        readPatch(repository, `${base}...HEAD`, signal),
        readTemplate(repository, signal),
    ])
    return { branch, commits, patch, template }
}

/** 可能写着密钥的文件不给 agent 看，删掉的也一样：减掉的行里有原来的内容 */
async function readPatch(repository: Repository, range: string, signal: AbortSignal): Promise<string> {
    const names = (await git(repository.root, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', range], { signal })).split('\0').filter(Boolean)
    const shown = names.filter((name) => !mayHoldSecrets(name))
    if (shown.length === 0) return ''
    let length = 0
    // 命令不能太长。没有要去掉的就不用一个个写
    const only = shown.length === names.length ? [] : ['--', ...shown.filter((name) => (length += name.length) <= MAX_PATHS_LENGTH)]
    return git(repository.root, ['diff', '-M', '--no-ext-diff', '--no-textconv', range, ...only], { signal })
}

/** 从 git 里读，不读文件：文件可能是一个链接，指到仓库外面 */
async function readTemplate(repository: Repository, signal: AbortSignal): Promise<string> {
    for (const name of TEMPLATES) {
        const text = await git(repository.root, ['show', `HEAD:${name}`], { signal }).catch(() => '')
        if (text.trim() !== '') return text
    }
    return ''
}
