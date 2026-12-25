import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { ProjectStore } from './projectStore.ts'
import { formatSkills, type ProjectSkills, type SaveSkillsResult, type Skill } from './skill.ts'
import { findSkills, REPOSITORY_SKILLS, SKILL_FOLDERS, type SkillFile } from './skillFile.ts'
import { isNotFound, writeJson } from './storage.ts'
import type { NamedFolder } from './translate.ts'

/** 告诉 agent 的那份 */
export type AgentSkills = {
    /** 有哪些，来自 formatSkills，没有就是空字符串 */
    list: string
    /** 选用的那些各在哪个文件夹，用来缩短步骤里的路径。项目文件夹自带的不用，它们的路径本来就短 */
    folders: NamedFolder[]
}

/**
 * 项目选用了哪些 skill。每个项目一个文件：<项目的文件夹>/skills.json，里面只有名字，skill 留在原来的地方，
 * 所以它更新以后项目里跟着变，卸载了就用不了。每次都重新去磁盘上找，不留缓存，几十个只要几十毫秒。
 */
export class SkillStore {
    private readonly projects: ProjectStore
    private readonly home: string

    /** @param home 用户目录，本机的 skill 从它下面找。测试时换成别的 */
    constructor(projects: ProjectStore, home = homedir()) {
        this.projects = projects
        this.home = home
    }

    /** 给界面用的。有一处读不出来就抛出错误，不能当成没有 */
    async list(projectId: string): Promise<ProjectSkills> {
        const project = await this.projects.get(projectId)
        if (!project) throw new Error('This project no longer exists.')
        const [chosen, installed, fromFolders] = await Promise.all([this.readChosen(projectId), this.findInstalled(), findInFolders(project.folders)])
        return { chosen, installed: installed.map(toSkill), fromFolders: fromFolders.map(toSkill), searched: SKILL_FOLDERS }
    }

    /** 换成选用这些，重复的只留一个。不检查电脑上有没有：找不到的也要留在名单里。写不进去时抛出错误 */
    async save(projectId: string, names: string[]): Promise<SaveSkillsResult> {
        const chosen = [...new Set(names)].sort(byText)
        const saved = await this.projects.withProject(projectId, async (folder) => {
            await writeJson(path.join(folder, FILE), { skills: chosen })
            return true
        })
        return saved ? { ok: true, chosen } : { ok: false, error: 'This project no longer exists.' }
    }

    /**
     * 会话能用的：选用的，加上文件夹自带的。读不出来时抛出错误。
     * @param folders 会话的文件夹。以前的会话仍然用开始时的，可能和项目现在的不一样
     */
    async forAgent(projectId: string, folders: string[]): Promise<AgentSkills> {
        const names = new Set(await this.readChosen(projectId))
        // 没有选用时不看本机的目录：那里有一个打不开的话，会话会连文件夹自带的也用不了
        const [installed, fromFolders] = await Promise.all([names.size > 0 ? this.findInstalled() : [], findInFolders(folders)])
        // 同一个文件可能既在本机的目录里，又在项目的文件夹里，比如项目就是放 skill 的仓库
        const picked = installed.filter((skill) => names.has(skill.name) && !fromFolders.some((own) => own.name === skill.name || own.realFile === skill.realFile))
        return {
            list: formatSkills([...picked, ...fromFolders].sort(byName)),
            folders: picked.flatMap(({ name, file, realFile }) => [...new Set([file, realFile])].map((item) => ({ folder: path.dirname(item), name: `Skills/${name}` }))),
        }
    }

    private async readChosen(projectId: string): Promise<string[]> {
        // 和保存一起排队：刚保存完就开始新会话的话，读到的一定是新的
        const chosen = await this.projects.withProject(projectId, readNames)
        if (!chosen) throw new Error('This project no longer exists.')
        return chosen
    }

    private async findInstalled(): Promise<SkillFile[]> {
        const found = await Promise.all(SKILL_FOLDERS.map((folder) => findSkills(path.join(this.home, folder), `~/${folder}`)))
        return withoutRepeats(found.flat())
    }
}

const FILE = 'skills.json'

async function readNames(folder: string): Promise<string[]> {
    const text = await readFile(path.join(folder, FILE), 'utf8').catch((error: unknown) => {
        // 不存在是正常的：还没有选过
        if (isNotFound(error)) return undefined
        throw error
    })
    if (text === undefined) return []
    const data: unknown = JSON.parse(text)
    // 看不懂时要报错。当成没有的话，用户一保存，原来的就没了
    if (typeof data !== 'object' || data === null || !('skills' in data) || !isNameList(data.skills)) throw new Error('skills.json has unexpected content.')
    return [...new Set(data.skills)].sort(byText)
}

/** 检查一个值是不是名字的数组。网页传来的参数类型不可信，主进程也用它检查 */
export function isNameList(data: unknown): data is string[] {
    // Array.from 把数组里的空位变成 undefined，every 会跳过空位，直接用查不出来
    return Array.isArray(data) && Array.from(data).every((name) => typeof name === 'string' && name !== '')
}

async function findInFolders(folders: string[]): Promise<SkillFile[]> {
    const found = await Promise.all(
        folders.map(async (folder) => {
            // 用户选的可能是符号链接，而会话启动以后用的是真实路径。不统一的话，agent 会以为列表变了
            const real = await realpath(folder).catch(() => folder)
            return findSkills(path.join(real, REPOSITORY_SKILLS), path.basename(folder) || folder)
        }),
    )
    return withoutRepeats(found.flat())
}

/** 同一个文件只算一次，同名的只留最前面的，然后按名字排 */
function withoutRepeats(skills: SkillFile[]): SkillFile[] {
    const names = new Set<string>()
    const files = new Set<string>()
    return skills
        .filter(({ name, realFile }) => {
            if (names.has(name) || files.has(realFile)) return false
            names.add(name)
            files.add(realFile)
            return true
        })
        .sort(byName)
}

const byText = (a: string, b: string): number => a.localeCompare(b, 'en')
const byName = (a: Skill, b: Skill): number => byText(a.name, b.name)

/** 路径不给界面，它用不着 */
const toSkill = ({ name, description, from }: SkillFile): Skill => ({ name, description, from })
