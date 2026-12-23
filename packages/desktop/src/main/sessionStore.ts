import { SessionStore } from '@agent-home/core/node'
import { projectStore } from './projects'

/** 保存下来的会话。单独一个文件，是因为 bots.ts 和 sessions.ts 都要用，而它们之间已经有引用关系 */
export const sessionStore = new SessionStore(projectStore)
