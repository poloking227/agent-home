/** 一个 Bot：用户定义的 AI 角色，概念见 docs/PRODUCT.md。目前还不能新建，只有每个项目自带的 General */
export type Bot = {
    id: string
    name: string
    /** 一两句话说明它做什么，显示在它的页面上 */
    description: string
}

/** 每个项目自带的通用 Bot，不用先新建就能开始对话。没有额外的指令，就是 agent 本来的样子 */
const GENERAL_BOT: Bot = { id: 'general', name: 'General', description: 'Helps with anything in this project.' }

/** 每个项目都有的 Bot。以后能新建时，改成从项目里读 */
export const BOTS: readonly [Bot, ...Bot[]] = [GENERAL_BOT]
