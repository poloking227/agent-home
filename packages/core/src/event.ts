import type { ChangedFile } from './changes'
import type { DocVersion } from './doc'
import type { MemoryChange } from './memory'

/** 权限请求里的一个选项，界面把它显示成一个按钮 */
export type PermissionOption = {
    /** 用户选中后，把这个 id 发回 core */
    id: string
    /** 按钮上显示的文字，由 agent 提供，比如 "Yes, proceed" */
    label: string
    /**
     * 选项的含义，界面按它决定按钮样式（允许 / 拒绝）。
     * 每次请求给出哪几种选项由 agent 决定，不一定四种都有。
     */
    kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

/** 工具调用的进度：等待执行 → 执行中 → 完成 / 失败。tool_call 和 tool_call_update 共用 */
/** 工具调用的操作类型：读文件、改文件（包括新建）、运行命令。其他操作没有对应的值，包括删除文件和调用插件工具 */
export type ToolCallKind = 'read' | 'edit' | 'run'

type ToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

/**
 * agent 在一轮对话中发出的事件。
 * core 把 ACP 的各种消息翻译成这几种格式，界面只认这几种。
 */
export type AgentEvent =
    /**
     * agent 回复的一小段文字，不是完整消息。
     * 同一条回复会分成很多段陆续到达，界面按顺序拼接。
     * messageId 可选：ACP 里它就是可选的，codex-acp 有时不给。
     * 有 messageId 时，同一条回复的各段 messageId 相同；没有时，界面把它接到紧挨着的上一段 agent 回复后面。
     */
    | { type: 'message_delta'; messageId?: string; text: string }
    /**
     * agent 思考过程（推理）的一小段文字，Codex 的 reasoning 就从这里来。
     * 拼接规则和 message_delta 相同，但它不是给用户的回复：界面把它显示成可折叠的灰色文字，和回复气泡分开。
     */
    | { type: 'thought_delta'; messageId?: string; text: string }
    /**
     * agent 开始一次新的工具调用（读文件、运行命令等），界面新增一行。
     * 之后这次调用的进度变化走 tool_call_update，不再发 tool_call。
     */
    | {
          type: 'tool_call'
          toolCallId: string
          /** 操作类型。没有时表示只知道 title 那句描述，界面直接显示它 */
          kind?: ToolCallKind
          /**
           * 给人看的描述。有 kind 时只写操作的对象，比如 'src/app.ts' 或 'pnpm test'，界面在前面加上动作；
           * 没有 kind 时是 agent 给的一整句话，比如 "Search for 'total' in src"。
           */
          title: string
          status: ToolCallStatus
      }
    /**
     * 已有的工具调用有了变化，通常是 status 变了。
     * 界面按 toolCallId 找到那一行去更新；没给的字段保持原样，不要清空。
     * 如果找不到对应的那一行（比如 tool_call 被漏掉了），界面直接忽略这条更新。
     */
    | {
          type: 'tool_call_update'
          /** 对应之前那条 tool_call 的 toolCallId */
          toolCallId: string
          /** 新的描述；没变就不给。ACP 里的 null 在翻译时转成不给。给了 title 时，kind 要跟着一起换（没有就是没有） */
          title?: string
          kind?: ToolCallKind
          /** 新的进度；没变就不给。ACP 里的 null 在翻译时转成不给 */
          status?: ToolCallStatus
      }
    /**
     * agent 要做某件事之前先征求用户同意，等用户选择后才会继续。
     * 用户的选择要连同 requestId 一起发回 core。
     */
    | {
          type: 'permission_request'
          requestId: string
          /** 要征求同意的操作，比如要运行的命令 */
          title: string
          options: PermissionOption[]
      }
    /**
     * 这一轮对话结束，界面可以让用户发下一条消息了。
     * 用户拒绝权限请求时，这一轮会直接以 'cancelled' 结束。
     *
     * reason 的来源：
     * - 'error'：core 自己产生，表示 agent 启动失败、进程崩溃等，ACP 里没有这个值
     * - 其余 5 个和 ACP 的 StopReason 一一对应：
     *   'end_turn' 正常结束；'cancelled' 被取消；'max_tokens' 回复太长被截断；
     *   'max_turn_requests' 来回调用次数超过上限；'refusal' 模型拒绝回答
     */
    | { type: 'turn_end'; reason: 'end_turn' | 'cancelled' | 'error' | 'max_tokens' | 'max_turn_requests' | 'refusal' }

/** 刚发出的那条消息带上了新的记忆，界面在它下面显示一行 Memory updated。由主进程发出，不是 agent 的事件 */
export type MemoryUpdatedEvent = { type: 'memory_updated' }

/** 刚发出的那条消息带上了新的文档列表，界面在它下面显示一行 Docs updated。和上面一样由主进程发出 */
export type DocsUpdatedEvent = { type: 'docs_updated' }

/** 刚发出的那条消息带上了新的 skill 列表，界面在它下面显示一行 Skills updated。和上面一样由主进程发出 */
export type SkillsUpdatedEvent = { type: 'skills_updated' }

/** bot 改了项目的记忆，界面单独显示一行，可以撤销。由 projectTools.ts 产生。changeId 用来认出是哪一次 */
export type MemorySavedEvent = {
    type: 'memory_saved'
    changeId: string
    change: MemoryChange
    /** 存的时候项目和团队共享着，界面要写明放在了哪一边（看 after，删掉的看 before），还能挪到另一边。没有就和以前一样，不提 */
    sharing?: true
}

/** 上面的某一次被用户撤销了。只写进聊天记录，不推给界面：是界面自己点的，它已经知道 */
export type MemoryUndoneEvent = { type: 'memory_undone'; changeId: string }

/** 上面的某一次被用户挪到了另一边，change 是挪过以后的，见 MoveMemoryResult。和 memory_undone 一样，只写进聊天记录 */
export type MemoryMovedEvent = { type: 'memory_moved'; changeId: string; change: MemoryChange }

/**
 * bot 新建或修改了一篇文档，界面单独显示一行，点过去看改动。由 projectTools.ts 产生。
 * 一轮里对同一篇改几次，每次都发，都是历史里的同一版：界面用后来的换掉前面的，不多加一行
 */
export type DocSavedEvent = {
    type: 'doc_saved'
    /** 那时的标题 */
    title: string
    /** 是不是这一轮新建的 */
    created: boolean
    note?: string
    lines?: DocVersion['lines']
    /** 历史里的哪一份、第几版。没能记进历史时没有 */
    historyId?: string
    version?: number
    /** 存的时候项目和团队共享着，界面要写明放在了哪一边（看 shared）。没有就和以前一样，不提 */
    sharing?: true
    /** 放在团队的那边。没有就是自己的 */
    shared?: true
}

/**
 * 这一轮里一个 git 仓库的文件变了，界面显示成一张卡片。一轮结束时由主进程发出，在 turn_end 之前，一个仓库一个，没有变化的不发。
 * 是比较前后的文件夹得出来的，运行命令改的也算，这期间用户自己和别的程序改的也在里面，所以不能说成都是 bot 改的。
 */
export type FilesChangedEvent = {
    type: 'files_changed'
    /** 用来看具体的改动和撤销 */
    changeId: string
    /** 仓库的文件夹，完整路径 */
    folder: string
    /** 仓库的名字。项目里只有一个仓库时没有，不用写 */
    repo?: string
    /** 至少有一个，按路径排 */
    files: ChangedFile[]
    /** 这期间别的会话也在这个仓库里干活 */
    others?: true
}

/** 这一轮改了什么没有记下来，比如等得太久。和 files_changed 一样在 turn_end 之前发出，界面要写明，不能让人以为什么都没改。repo 的含义也一样 */
export type ChangesNotRecordedEvent = { type: 'changes_not_recorded'; repo?: string }

/** 某一次 files_changed 被用户撤销了，或者撤销以后又改了回来。和 memory_undone 一样，只写进聊天记录 */
export type ChangesUndoneEvent = { type: 'changes_undone' | 'changes_redone'; changeId: string }

/** 前面这几次撤销或者再改回来，agent 已经知道了，不用再说。只写进聊天记录，界面用不到 */
export type UndoToldEvent = { type: 'undo_told'; changeIds: string[] }

/**
 * 用户在 App 里提交、推送、开了 PR、合并了 PR，或者合并以后离开了旧分支。只写进聊天记录，下一条消息告诉 agent，免得它又提交一次，或者以为还在原来的分支上。
 * 界面用不到：卡片上写的是仓库现在的样子，见 RepositoryState
 */
export type GitDoneEvent = { type: 'git_done'; id: string; folder: string; branch: string; /** 什么时候，毫秒。以前的没有 */ at?: number } & (
    | { did: 'committed'; commit: string; subject: string; /** 新开了一个分支来提交 */ newBranch?: true }
    | { did: 'pushed'; site: string }
    | { did: 'pull_request'; url: string; into: string }
    /** 合并了。GitHub 上的事，文件夹没有动 */
    | { did: 'merged'; url: string; into: string }
    /** 文件夹从 branch 切到了 into。updated 是更新到了最新，deleted 是这台电脑上的 branch 删掉了 */
    | { did: 'switched'; into: string; updated?: true; deleted?: true }
)

/**
 * 这一轮里 folder 这个仓库的哪些分支上多了提交，或者推送、开了 PR。只写进聊天记录，用来找出这个会话的 PR，见 branchWork.ts。
 * 是比较前后的分支得出来的，这期间用户自己在终端里提交的也算
 */
export type BranchesWorkedEvent = { type: 'branches_worked'; folder: string; branches: string[]; at: number }

/** 用户点了按钮，让 bot 去修一个 PR。刚发出的那条消息带上了没过的检查的输出，或者评论，界面在它下面写一行。count 是带上了几个，0 是读不出来 */
export type FixSentEvent = { type: 'fix_sent'; what: 'checks' | 'comments'; count: number }

/** 前面这几次提交、推送和开 PR，agent 已经知道了。和 undo_told 一样 */
export type GitToldEvent = { type: 'git_told'; ids: string[] }

/**
 * 主进程发给界面的事件：在外面包一层，标明它属于哪个会话。
 * 同时开着多个会话时，界面按 sessionId 把事件分给对应的聊天窗口。
 */
export type SessionEvent = {
    sessionId: string
    event: AgentEvent | FixSentEvent | MemoryUpdatedEvent | DocsUpdatedEvent | SkillsUpdatedEvent | MemorySavedEvent | DocSavedEvent | FilesChangedEvent | ChangesNotRecordedEvent
}
