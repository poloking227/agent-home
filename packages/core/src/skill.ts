/** 一个 skill：做某一种事的步骤，写在它自己文件夹里的 SKILL.md 里，旁边可以有脚本和参考资料。概念和规则见 docs/PRODUCT.md */
export type Skill = {
    /** SKILL.md 里写的名字，没写就是文件夹的名字。项目选用时只记名字 */
    name: string
    /** 做什么、什么时候用，一行文字 */
    description: string
    /** 在哪里，给用户看的：本机的是目录，比如 ~/.agents/skills；项目文件夹自带的是那个文件夹的名字，比如 shop-api */
    from: string
}

/** 一个项目能用的 skill */
export type ProjectSkills = {
    /** 选用了哪些，都是名字，按名字排。不在 installed 里的，是这台电脑上已经找不到了 */
    chosen: string[]
    /** 这台电脑上的全部，按名字排 */
    installed: Skill[]
    /** 项目的文件夹自带的，一直算进来，不用选。和选用的同名时，用这里的 */
    fromFolders: Skill[]
    /** 本机的从用户目录下的哪些目录里找，比如 .agents/skills。界面要告诉用户 */
    searched: string[]
}

/** 保存选用了哪些的结果。error 只用来记日志 */
export type SaveSkillsResult = { ok: true; chosen: string[] } | { ok: false; error: string }

/** 说明太长时，只告诉 agent 前面这么多个字符。它每次对话都带着；规范里说明也最多这么长 */
const MAX_DESCRIPTION_LENGTH = 1_024

/**
 * 把 skill 写成发给 agent 的列表，一行一个。file 是 SKILL.md 的完整路径，agent 从那里读；scripts 是脚本所在的文件夹，没有就不写。
 * 脚本的路径要直接写出来：只告诉 agent 怎么拼的话，gpt-5.6-luna（low）在有 AGENTS.md 的项目里，大约一半会去项目的文件夹里找
 */
export function formatSkills(skills: (Skill & { file: string; scripts?: string })[]): string {
    return skills
        .map(({ name, description, file, scripts }) => {
            const about = description.length > MAX_DESCRIPTION_LENGTH ? `${description.slice(0, MAX_DESCRIPTION_LENGTH)}…` : description
            return `- ${name}: ${about} (file: ${file}${scripts === undefined ? '' : `, scripts: ${scripts}`})`
        })
        .join('\n')
}
