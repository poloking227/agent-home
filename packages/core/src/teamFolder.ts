import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { CONTROL_CHARACTERS, isDocName } from './docFile.ts'
import { isInside } from './folders.ts'
import { isMemoryFile } from './memory.ts'
import { isNotFound } from './storage.ts'

/**
 * 和团队共享的内容放在哪：主文件夹的 .agents/agent-home/ 里，记忆和文档各一个文件夹，跟着代码提交。
 * 里面的文件怎么读怎么写，见 teamMemory.ts 和 teamDocs.ts。
 */

/** 每个文件夹里，叫什么名字的文件才算 */
const PARTS = {
    memory: isMemoryFile,
    docs: (name: string): boolean => isDocName(name) && !CONTROL_CHARACTERS.test(name),
}
type TeamPart = keyof typeof PARTS

/** 主文件夹里有没有团队的内容，记忆和文档有一样就算。只看有没有能用的文件，不看写了什么。读不出来时也是没有 */
export async function hasSharedContent(main: string): Promise<boolean> {
    return (await findContent(main)).found
}

/**
 * 用户没有选过时，项目算不算和团队共享。和上面不同的是，没有权限打开时算共享，之后会说读不出来：
 * 当成没有共享的话，已有的会话会听说团队的都没有了。别的出错（没有主文件夹、链接指到仓库外面）仍然算没有
 */
export async function followsTeam(main: string): Promise<boolean> {
    const { found, errors } = await findContent(main)
    return found || errors.some((error) => error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM'))
}

/** 两样分开查：其中一样读不出来，另一样有的话仍然是有 */
async function findContent(main: string): Promise<{ found: boolean; errors: unknown[] }> {
    const errors: unknown[] = []
    let found = false
    for (const part of ['memory', 'docs'] as const) {
        try {
            const { folder, exists } = await locate(main, part)
            found ||= exists && (await listFiles(folder, part)).length > 0
        } catch (error) {
            errors.push(error)
        }
    }
    return { found, errors }
}

/**
 * 找到放其中一样的文件夹，返回真实路径，可能还不存在；root 是主文件夹的真实路径。
 * 仓库可能是从别处克隆来的，里面的符号链接可以指向任何地方：真实位置不在主文件夹里的话抛出错误，不能读，更不能写。
 */
export async function locate(main: string, part: TeamPart): Promise<{ root: string; folder: string; exists: boolean }> {
    // 相对路径会从 App 运行的地方算起
    if (!path.isAbsolute(main)) throw new Error('The main folder is not a full path.')
    const root = await realpath(main)
    const levels = ['.agents', 'agent-home', part]
    let folder = root
    for (const [index, name] of levels.entries()) {
        const next = path.join(folder, name)
        if (!(await exists(next))) return { root, folder: path.join(folder, ...levels.slice(index)), exists: false }
        // 指向的地方不存在的链接在这里报错，不能当成还没有
        folder = await realpath(next)
        if (folder !== root && !isInside(folder, root)) throw new Error(`${levels.slice(0, index + 1).join('/')} leads outside the project folder.`)
        // 被一个同名的文件占着。不查的话，Windows 上会当成还没有
        if (!(await stat(folder)).isDirectory()) throw new Error(`${levels.slice(0, index + 1).join('/')} is not a folder.`)
    }
    return { root, folder, exists: true }
}

/** 用 lstat：指向别处的链接也算有 */
export async function exists(file: string): Promise<boolean> {
    try {
        await lstat(file)
        return true
    } catch (error) {
        if (isNotFound(error)) return false
        throw error
    }
}

/** 能用的文件。符号链接不算，它可能指向仓库外面 */
export async function listFiles(folder: string, part: TeamPart): Promise<string[]> {
    const entries = await readdir(folder, { withFileTypes: true })
    return entries.filter((entry) => entry.isFile() && PARTS[part](entry.name)).map((entry) => entry.name)
}
