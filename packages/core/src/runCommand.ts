import { spawn } from 'node:child_process'
import path from 'node:path'

/** 运行一个做完就退出的命令，可以中途停下来。用在会运行很久、自己还会再启动别的程序的命令上，比如带着检查的 git commit */

export type RunOptions = {
    /** 在哪里运行。Windows 会先在这里找程序，所以不能是用户的仓库。不给就是 App 自己的位置 */
    cwd?: string
    env: NodeJS.ProcessEnv
    /** 从标准输入给它的内容 */
    input?: string
    signal?: AbortSignal
    /** 毫秒 */
    timeout: number
}

export type Finished = {
    code: number | null
    stdout: string
    stderr: string
    /** 两个合在一起，按先后顺序，给用户看的 */
    output: string
}

/** 输出太多时只留最后这么多字符：出错的原因一般在最后 */
const MAX_OUTPUT = 4_000_000
/** 让它停下来以后，最多等这么久 */
const STOP_LIMIT_MS = 3_000
/** 它退出以后，最多再等这么久读输出 */
const OUTPUT_LIMIT_MS = 500

/** 运行到结束，不管成功没有。启动不了、超时或者被停下来时抛出错误，被停下来的是 signal.reason */
export function runCommand(command: string, args: string[], { cwd = path.dirname(process.execPath), env, input, signal, timeout }: RunOptions): Promise<Finished> {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted()
        // npm 装的命令在 Windows 上是 .cmd，只能通过 cmd 运行。这时参数里的空格和符号会被它当成命令的一部分，有的话就不运行
        const isScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
        const unsafe = isScript && args.find((item) => !/^[\w.,:=/\\+@-]+$/.test(item))
        if (unsafe) throw new Error(`${path.basename(command)} is a script, and cannot be given text with spaces or symbols`)
        // detached：自成一组，停的时候连它启动的程序一起停；也没有终端可用，要输密码时会马上失败，不会一直等着
        const child = spawn(isScript ? `"${command}"` : command, args, { cwd, env, shell: isScript, detached: process.platform !== 'win32', windowsHide: true, stdio: 'pipe' })
        const texts = { stdout: '', stderr: '', output: '' }
        let failure: unknown
        let last: NodeJS.Timeout | undefined
        const stop = (reason: unknown): void => {
            if (failure !== undefined) return
            failure = reason
            killTree(child.pid, 'SIGTERM')
            // git 收到以后会先删掉自己的锁再退出。不理会的就强行结束
            last = setTimeout(() => killTree(child.pid, 'SIGKILL'), STOP_LIMIT_MS)
        }
        const handleAbort = (): void => stop(signal?.reason)
        const timer = setTimeout(() => stop(new Error(`${path.basename(command)} did not finish within ${timeout / 1000} seconds`)), timeout)
        signal?.addEventListener('abort', handleAbort)
        const finish = (code: number | null): void => {
            clearTimeout(timer)
            clearTimeout(last)
            signal?.removeEventListener('abort', handleAbort)
            if (failure === undefined) resolve({ code, ...texts })
            else reject(failure)
        }
        for (const name of ['stdout', 'stderr'] as const) {
            child[name].setEncoding('utf8').on('data', (text: string) => {
                texts[name] = (texts[name] + text).slice(-MAX_OUTPUT)
                texts.output = (texts.output + text).slice(-MAX_OUTPUT)
            })
        }
        child.on('error', (error) => {
            failure ??= error
            finish(null)
        })
        // 输出都读完了才算结束。但是它启动的程序可能留在后台、还占着输出，所以退出以后最多再等一会儿
        child.on('close', finish)
        child.on('exit', (code) => {
            clearTimeout(last)
            // 是我们让它停的：它启动的程序可能不理会，也要停
            if (failure !== undefined) killTree(child.pid, 'SIGKILL')
            last = setTimeout(() => finish(code), OUTPUT_LIMIT_MS)
        })
        // 没读完就退出时，写不进去是正常的
        child.stdin.on('error', () => {})
        child.stdin.end(input ?? '')
    })
}

/** 连它启动的程序一起停 */
function killTree(pid: number | undefined, signal: NodeJS.Signals): void {
    if (pid === undefined) return
    try {
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
        else process.kill(-pid, signal)
    } catch {
        // 刚好已经退出了
    }
}
