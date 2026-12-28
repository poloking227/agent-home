import type { AgentId } from './agent'
import type { BranchesWorkedEvent, ChangesUndoneEvent, GitDoneEvent, GitToldEvent, MemoryMovedEvent, MemoryUndoneEvent, SessionEvent, UndoToldEvent } from './event'
import type { ModelSettings } from './model'
import type { PermissionMode } from './permission'

/** 一个保存下来的会话，给侧栏和输入框用，不含聊天记录 */
export type SavedSession = {
    /** 就是创建时的 sessionId，恢复以后也不变 */
    id: string
    botId: string
    /** 用的是哪个 agent。会话的内容在它那里，所以之后 bot 换了 agent，这里也不变 */
    agentId: AgentId
    /** 第一条消息的第一行 */
    title: string
    /** 会话开始时项目的文件夹。之后修改项目不影响它，恢复时仍用这些 */
    folders: string[]
    /** 上次用的权限模式和模型 */
    permissionMode: PermissionMode
    modelSettings?: ModelSettings
    /** 最近一次发消息的时间，毫秒。侧栏按它排序 */
    updatedAt: number
}

/** 恢复会话时用哪些设定。用户可能在恢复之前就换过，所以由界面给出 */
export type SessionChoice = { permissionMode: PermissionMode; modelId?: string; effortId?: string }

/**
 * 聊天记录里的一条，按发生的顺序排。除了 agent 的事件，还有：
 * - user：发出的消息
 * - permission_answer：在某张权限卡片上选了哪个选项
 * - memory_updated、docs_updated、skills_updated：上面那条消息带上了新的记忆、新的文档列表、新的 skill 列表
 * - memory_saved、doc_saved：bot 改了记忆、文档；memory_undone：用户撤销了前面某一条 memory_saved；memory_moved：把它挪到了另一边，之后以这里的 change 为准
 * - files_changed、changes_not_recorded：这一轮改了哪些文件；changes_undone、changes_redone：用户撤销了前面某一条 files_changed，或者又改了回来；undo_told：agent 知道了哪几次撤销
 * - git_done：用户在 App 里提交、推送或者开了 PR；git_told：agent 知道了哪几次
 * - branches_worked：这一轮里哪些分支上多了提交；fix_sent：上面那条消息带上了没过的检查的输出或者评论
 * - interrupted：这一轮没有跑完 App 就关了。它不在文件里，读的时候发现缺了 turn_end 才补上
 */
export type HistoryEntry = { type: 'user'; text: string } | { type: 'permission_answer'; requestId: string; optionId: string } | { type: 'interrupted' } | MemoryMovedEvent | MemoryUndoneEvent | ChangesUndoneEvent | UndoToldEvent | GitDoneEvent | GitToldEvent | BranchesWorkedEvent | SessionEvent['event']
