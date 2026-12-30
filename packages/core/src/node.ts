/**
 * @agent-home/core/node：只给 Node 环境用的入口（Electron 主进程、playground 脚本）。
 *
 * 和 @agent-home/core 分开，是因为这里的代码会引入 node:child_process 等 Node 模块。
 * 界面运行在浏览器里，没有 Node 的类型，如果从主入口导出这些，界面的类型检查会报错。
 * 所以：类型和界面也能用的东西放 index.ts；要启动进程、读文件的东西放这里。
 */
export { AgentSession, SessionGoneError, type AgentEventListener, type SessionOptions } from './session.ts'
export { describeAgents, findInstalledAgent, listAgentModels } from './agents.ts'
export { DEFAULT_AGENT, isAgentId } from './agent.ts'
export { findDataFolder } from './dataFolder.ts'
export { ProjectStore } from './projectStore.ts'
export { SessionStore, type SessionRecorder, type StoredSession } from './sessionStore.ts'
export { BotStore, isBotDraft } from './botStore.ts'
export { MemoryStore, type AgentMemory, type ChangeMemoryResult } from './memoryStore.ts'
export { hasSharedContent } from './teamFolder.ts'
export { isMemoryChange, isMemoryList } from './memory.ts'
export { DocStore, isDoc, isDocRef, type AgentDocs } from './docStore.ts'
export { isNameList, SkillStore, type AgentSkills } from './skillStore.ts'
export type { NamedFolder } from './translate.ts'
export { Briefing, chatInstructions, describeMissing, revertedNote, type KnownNotes, type ProjectNotes } from './briefing.ts'
export { ProjectTools } from './projectTools.ts'
export { isPermissionMode } from './permission.ts'
export { addReverted, findReverted, removeOldSnapshots, TurnChanges, type Reverted, type RunningTurn } from './turnChanges.ts'
export { loginShellPath } from './agentProgram.ts'
export { findRepositories, type Repository } from './gitSnapshot.ts'
export { describeRecent, describeUncommitted, listUncommitted, readBranch, readRepository, type BranchInfo } from './repositoryState.ts'
export { commitFiles, toFreeBranchName } from './gitCommit.ts'
export { pushBranch, withoutPassword } from './gitPush.ts'
export { comparePullRequest, createPullRequest, describeBranch, findPullRequest, gh, isOnGithub } from './pullRequest.ts'
export { PullRequestReader } from './pullRequestReader.ts'
export { mergePullRequest } from './pullRequestMerge.ts'
export { findFetchRemote, leavePullRequestBranch, readPullRequestFolder } from './gitLeave.ts'
export { describeFix, type FixNote } from './pullRequestFix.ts'
export { opensPullRequest } from './branchWork.ts'
export { newPullRequestPage, siteName } from './remote.ts'
export { writeCommit, writePullRequest, type Writer } from './writer.ts'
export { findGitDone, gitDoneNote } from './gitDone.ts'
