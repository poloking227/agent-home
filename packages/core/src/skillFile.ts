import type { Dirent } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { toText } from './docFile.ts'
import type { Skill } from './skill.ts'
import { isNotFound } from './storage.ts'

/** 在磁盘上找 skill，读出它们的名字和说明 */

/**
 * 本机的 skill 从用户目录下的这些目录里找。.agents/skills 是几家 agent 通用的，后面的是各家自己的。
 * 接进新的 agent 时，把它放 skill 的目录加在最后就行，界面上写的也会跟着变。同名的用前面目录里的。
 */
export const SKILL_FOLDERS = ['.agents/skills', '.codex/skills', '.claude/skills', '.gemini/config/skills']

/** 项目的文件夹里，自带的 skill 放在这里 */
export const REPOSITORY_SKILLS = '.agents/skills'

/** 最多往下找几层。大多直接放在目录里，也有先按来源分文件夹的 */
const MAX_DEPTH = 2

/** 找到的一个 skill */
export type SkillFile = Skill & {
    /** SKILL.md 的完整路径 */
    file: string
    /** 同一个文件的真实路径。各家的目录里常常放着指向同一个 skill 的链接 */
    realFile: string
    /** 它自带的脚本在哪个文件夹，完整路径。没有带就没有 */
    scripts?: string
}

/**
 * 找出一个目录里的全部 skill，按文件夹的名字排。目录不存在就是没有；读不出来时抛出错误，不能当成没有。
 * 某一个 skill 有问题时跳过它并记日志，不影响别的。
 * @param from 见 Skill.from
 */
export async function findSkills(folder: string, from: string, depth = MAX_DEPTH): Promise<SkillFile[]> {
    const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
        if (isNotFound(error) || isNotFolder(error)) return []
        throw error
    })
    // 不看隐藏的文件夹：各家自带的放在那里，比如 Codex 的 .system，要靠它自己的功能才能用
    // 系统列出来的顺序不一定，同名的 skill 用最前面的，所以要排好
    const names = entries.filter((entry) => !entry.name.startsWith('.') && mayBeFolder(entry)).map((entry) => entry.name)
    const folders = names.sort().map((name) => path.join(folder, name))
    const found = await Promise.all(
        folders.map(async (inner) => {
            const file = path.join(inner, 'SKILL.md')
            try {
                if (await isFile(file)) return await readSkill(file, from)
                return depth > 1 ? await findSkills(inner, from, depth - 1) : []
            } catch (error) {
                console.warn(`[skills] could not read ${inner}, skipped:`, error)
                return []
            }
        }),
    )
    return found.flat()
}

/** 可能是链接，指向哪里要等打开时才知道 */
const mayBeFolder = (entry: Dirent): boolean => entry.isDirectory() || entry.isSymbolicLink()

const isNotFolder = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ENOTDIR'

/** 链接断了、不是文件夹，都算没有 */
async function isFile(file: string): Promise<boolean> {
    try {
        return (await stat(file)).isFile()
    } catch (error) {
        if (isNotFound(error) || isNotFolder(error)) return false
        throw error
    }
}

/** 打不开的也算没有：最多是 agent 要自己去找脚本 */
async function isFolder(folder: string): Promise<boolean> {
    return stat(folder).then(
        (info) => info.isDirectory(),
        () => false,
    )
}

/** 没有说明的不算：agent 不知道什么时候该用它 */
async function readSkill(file: string, from: string): Promise<SkillFile[]> {
    const text = toText(await readFile(file))
    const { name, description } = parseSkillHead(text ?? '')
    if (!description) {
        console.warn(`[skills] ${file} has no description, skipped`)
        return []
    }
    const folder = path.dirname(file)
    const scripts = path.join(folder, 'scripts')
    return [{ name: name || path.basename(folder), description, from, file, realFile: await realpath(file), scripts: (await isFolder(scripts)) ? scripts : undefined }]
}

/**
 * 读出 SKILL.md 开头的名字和说明，都变成一行。开头两行 --- 之间是 YAML，这里只认这两项会用到的几种写法：
 * 直接写、加引号、用 > 或 | 分成几行。其他项不看，所以不用为它引入一个 YAML 库。
 */
export function parseSkillHead(text: string): { name?: string; description?: string } {
    const { head } = splitHead(text)
    return { name: readValue(head, 'name'), description: readValue(head, 'description') }
}

/** 把文件分成开头两行 --- 之间的几行，和后面的正文。没有开头的话全是正文。团队的记忆也是这种格式，见 teamMemory.ts */
export function splitHead(text: string): { head: string[]; body: string } {
    const lines = text.split(/\r?\n/)
    const end = lines.findIndex((line, index) => index > 0 && /^---\s*$/.test(line))
    if (!/^---\s*$/.test(lines[0] ?? '') || end < 0) return { head: [], body: text }
    return { head: lines.slice(1, end), body: lines.slice(end + 1).join('\n') }
}

/** 开头的一项，变成一行。没有这一项时是 undefined */
export function readValue(lines: string[], key: string): string | undefined {
    const start = lines.findIndex((line) => line.startsWith(`${key}:`))
    if (start < 0) return undefined
    const first = lines[start]?.slice(key.length + 1).trim() ?? ''
    // 缩进的行和空行都属于这一项，下一项一定顶格写
    const next = lines.findIndex((line, index) => index > start && /^\S/.test(line))
    const rest = lines.slice(start + 1, next < 0 ? undefined : next)
    const isBlock = /^[>|][-+\d]*(\s+#.*)?$/.test(first)
    if (isBlock) return oneLine(rest.join('\n'))
    // 冒号后面只有注释的，内容从下一行开始
    return unquote((first.startsWith('#') ? rest : [first, ...rest]).join('\n').trim())
}

/** 直接写的，或者加了引号的一项，变成一行。text 里还有换行 */
function unquote(text: string): string {
    // 双引号里，行尾的反斜杠表示接着下一行写。前面还有一个反斜杠的，是文字里真的有反斜杠
    const value = oneLine(text.startsWith('"') ? text.replace(/(?<!\\)\\\n\s*/g, '') : text)
    const single = /^'((?:[^']|'')*)'/.exec(value)?.[1]
    if (single !== undefined) return oneLine(single.replaceAll("''", "'"))
    const double = /^"(?:[^"\\]|\\.)*"/.exec(value)?.[0]
    if (double === undefined) return value.replace(/(^|\s)#.*$/, '').trim()
    try {
        // 双引号里的转义和 JSON 的基本一样
        return oneLine(JSON.parse(double) as string)
    } catch {
        return double.slice(1, -1)
    }
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
