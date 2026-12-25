import { SkillStore, type AgentSkills } from '@agent-home/core/node'
import { projectStore } from './projects'

/**
 * 主进程里的 skill 管理。
 */
const skillStore = new SkillStore(projectStore)

/** 会话能用的 skill，folders 是会话的文件夹。读不出来时返回 undefined：不能因此就不让聊天，由调用方决定怎么办 */
export async function skillsForAgent(projectId: string, folders: string[]): Promise<AgentSkills | undefined> {
    try {
        return await skillStore.forAgent(projectId, folders)
    } catch (error) {
        console.warn('[skills] could not be read:', error)
        return undefined
    }
}
