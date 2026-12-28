/**
 * @agent-home/core 的主入口：界面、preload、主进程都可以引入。
 * 这里只放类型和不依赖 Node 的东西；启动进程、读文件的代码从 @agent-home/core/node 引入（见 node.ts）。
 */
export const CORE_VERSION = '0.1.0'

export type { PermissionOption, AgentEvent, BranchesWorkedEvent, ChangesNotRecordedEvent, ChangesUndoneEvent, DocSavedEvent, DocsUpdatedEvent, FilesChangedEvent, FixSentEvent, GitDoneEvent, GitToldEvent, MemoryMovedEvent, MemorySavedEvent, MemoryUndoneEvent, MemoryUpdatedEvent, SessionEvent, SkillsUpdatedEvent, ToolCallKind, UndoToldEvent } from './event'

export type { ChangedFile, UndoChangesResult } from './changes'

export type {
    CommitDraft,
    CommitResult,
    PullRequest,
    PullRequestBase,
    PullRequestDraft,
    PullRequestResult,
    PullRequestState,
    PushResult,
    RepositoryRef,
    RepositoryState,
    UncommittedFile,
    WrittenCommit,
    WrittenPullRequest,
} from './repository'

export type {
    ChatPullRequest,
    HiddenRepository,
    LeaveResult,
    MergeBlock,
    MergeDraft,
    MergeMethod,
    MergeResult,
    NewCommit,
    ProjectPullRequests,
    PullRequestCheck,
    PullRequestComment,
    PullRequestFix,
    PullRequestFolder,
    PullRequestInfo,
    PullRequestMerge,
    PullRequestReview,
    PullRequestTarget,
} from './pullRequests'

export type { AgentModel, ModelChoice, ModelSettings } from './model'

export type { PermissionMode } from './permission'

export type { Project, ProjectDraft, SaveProjectResult } from './project'

export type { AgentId, AgentInfo } from './agent'

export type { HistoryEntry, SavedSession, SessionChoice } from './savedSession'

export type { Bot, BotDraft, BotIcon, SaveBotResult } from './bot'

export type { Memory, MemoryChange, MoveMemoryResult, ProjectMemory, SaveMemoryResult, UndoMemoryResult } from './memory'

export type { DeletedDoc, DiffLine, Doc, DocHistory, DocInfo, DocRef, DocVersion, FoundDoc, ProjectDocs, SaveDocResult } from './doc'

export type { ProjectSkills, SaveSkillsResult, Skill } from './skill'

export type { AgentHomeApi, CreateSessionResult } from './api'
