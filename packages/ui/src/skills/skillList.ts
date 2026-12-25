import type { ProjectSkills, Skill } from '@agent-home/core'

/** 选用的一个。没有 skill 的，是这台电脑上已经找不到了 */
export type ChosenSkill = { name: string; skill?: Skill }

/** 项目选用的，按原来的顺序，配上说明 */
export function chosenSkills({ chosen, installed }: ProjectSkills): ChosenSkill[] {
    return chosen.map((name) => ({ name, skill: installed.find((skill) => skill.name === name) }))
}

/** 搜索：名字和说明里都找，不分大小写。空的就是全部 */
export function matchSkills(skills: Skill[], find: string): Skill[] {
    const wanted = find.trim().toLowerCase()
    return skills.filter(({ name, description }) => `${name}\n${description}`.toLowerCase().includes(wanted))
}

/** 打勾，或者去掉 */
export function toggle(picked: string[], name: string): string[] {
    return picked.includes(name) ? picked.filter((item) => item !== name) : [...picked, name]
}

/** 从哪些目录里找，写成一句话的一部分，比如 ".agents/skills and .codex/skills in your home folder" */
export function describeSearched(folders: string[]): string {
    const list = folders.length > 1 ? `${folders.slice(0, -1).join(', ')} and ${folders.at(-1)}` : folders.join('')
    return `${list} in your home folder`
}
