import { execFile } from 'node:child_process'
import path from 'node:path'
import { git, OTHER_REPOSITORY, type Repository } from './gitSnapshot.ts'
import { runCommand, type Finished } from './runCommand.ts'

/**
 * 运行会改用户仓库的 git 命令，比如提交和推送。只在用户点了按钮以后才用。
 * 和 gitSnapshot.ts 里只读的相反，要和用户自己在终端里运行一样：hooks、签名、Git LFS 都照用户的设定来。
 */

type WriteOptions = {
    /** 登录 shell 的 PATH，hooks 要靠它找到 node、pnpm 这些命令，见 loginShellPath */
    searchPath: string
    signal?: AbortSignal
    input?: string
    timeout: number
}

/** 运行到结束，不管成功没有，由调用方看 code。启动不了、超时或者被停下来时抛出错误 */
export async function writeGit(repository: Repository, args: string[], { searchPath, ...options }: WriteOptions): Promise<Finished> {
    return runCommand('git', ['-C', repository.root, ...args], { ...options, env: { ...writeEnv(searchPath), ...(await sshEnv(repository)) } })
}

function writeEnv(searchPath: string): NodeJS.ProcessEnv {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !OTHER_REPOSITORY.includes(name) && name.toUpperCase() !== 'PATH'))
    return {
        ...inherited,
        PATH: searchPath,
        // 没有终端可以回答问题，要问的时候直接失败，不能一直等着
        GIT_TERMINAL_PROMPT: '0',
        SSH_ASKPASS_REQUIRE: 'never',
        GIT_EDITOR: 'true',
        // 失败的原因要靠 git 说的话来认，所以要英文的
        LANGUAGE: 'en',
    }
}

/**
 * 让 ssh 要输密码、要确认没见过的服务器时直接失败。只有 Windows 上要：别的系统上它没有终端可用，本来就会失败；
 * 加了的话，macOS 上可能会不去钥匙串里找密码。用户自己指定了用什么来连的，不动它
 */
async function sshEnv(repository: Repository): Promise<NodeJS.ProcessEnv> {
    if (process.platform !== 'win32' || process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return {}
    const own = await readConfig(repository, 'core.sshCommand')
    return own ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }
}

/** 读一项 git 的设定，没有时是 undefined */
export async function readConfig(repository: Repository, name: string): Promise<string | undefined> {
    // 没有设置时 git 也是用失败来表示的
    const value = await git(repository.root, ['config', '--get', name], { signal: AbortSignal.timeout(5_000) }).catch(() => '')
    return value.trim() || undefined
}

/** 路径按字面来认：文件名里可能有方括号和星号，比如 Next.js 的 [id].tsx。用 -z 的写法给 git */
export const toPathspecs = (files: string[]): string => files.map((file) => `:(top,literal)${file}\0`).join('')

/** ssh 的设置里可以给服务器起别名，比如一台电脑上有两个 GitHub 账号时。换成真的地址，认不出来时原样返回 */
export function resolveHost(host: string): Promise<string> {
    if (host.includes('.') || host.startsWith('-')) return Promise.resolve(host)
    return new Promise((resolve) => {
        // Windows 会先在 cwd 里找程序，不能是用户的仓库
        execFile('ssh', ['-G', host], { cwd: path.dirname(process.execPath), timeout: 3_000, windowsHide: true }, (error, stdout) => resolve((!error && /^hostname (\S+)$/m.exec(stdout)?.[1]) || host))
    })
}
