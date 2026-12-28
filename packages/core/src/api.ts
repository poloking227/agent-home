import type { AgentId, AgentInfo } from './agent.ts'
import type { Bot, BotDraft, SaveBotResult } from './bot.ts'
import type { UndoChangesResult } from './changes.ts'
import type { DeletedDoc, DiffLine, Doc, DocHistory, DocRef, FoundDoc, ProjectDocs, SaveDocResult } from './doc.ts'
import type { MemorySavedEvent, SessionEvent } from './event.ts'
import type { Memory, MoveMemoryResult, ProjectMemory, SaveMemoryResult, UndoMemoryResult } from './memory.ts'
import type { AgentModel, ModelSettings } from './model.ts'
import type { PermissionMode } from './permission.ts'
import type { Project, ProjectDraft, SaveProjectResult } from './project.ts'
import type { LeaveResult, MergeDraft, MergeResult, ProjectPullRequests, PullRequestFix, PullRequestFolder, PullRequestTarget } from './pullRequests.ts'
import type { CommitDraft, CommitResult, PullRequestBase, PullRequestDraft, PullRequestResult, PullRequestState, PushResult, RepositoryRef, RepositoryState, WrittenCommit, WrittenPullRequest } from './repository.ts'
import type { HistoryEntry, SavedSession, SessionChoice } from './savedSession.ts'
import type { ProjectSkills, SaveSkillsResult } from './skill.ts'

/**
 * createSession 和 resumeSession 的结果。用结果对象而不是抛异常：Electron 会给跨进程抛出的错误加上
 * "Error invoking remote method ..." 前缀，界面拿到的文字没法直接给用户看。
 */
export type CreateSessionResult =
    /**
     * 启动成功，之后的调用和事件都用这个 sessionId 指明是哪个会话；permissionMode 是会话当前的权限模式；agent 不支持选模型时没有 modelSettings。
     * agentId 是实际启动的 agent，以它为准：启动失败后用户可能装了别的 agent，或者改了 bot，再试一次时就换了一家
     * notice 是要告诉用户的话，比如 bot 设定的模型已经没有了，换成了哪个，或者记忆、文档、skill 读不出来；一切正常时没有
     */
    | { ok: true; sessionId: string; agentId: AgentId; permissionMode: PermissionMode; modelSettings?: ModelSettings; notice?: string }
    /**
     * 启动失败，error 是可以直接显示给用户的说明，比如 Codex CLI not found。
     * gone 只在恢复时可能有：agent 自己的记录没有了，重试也没用，聊天记录还能看
     */
    | { ok: false; error: string; gone?: true }

/**
 * 网页里 window.agentHome 的约定：preload 按它把功能放到桥上，界面按它调用。
 * 改这个类型就是改界面和主进程之间的约定，preload、主进程、界面要一起改。
 *
 * 注意：它只检查 preload 交出去的对象长什么样，检查不到主进程实际回复了什么。
 * ipcRenderer.invoke 的返回类型是 Promise<any>，频道名也只是字符串，
 * 主进程回复的类型不对、或两边频道名写得不一样，typecheck 都发现不了。
 */
export type AgentHomeApi = {
    /** 当前系统，即 Node 的 process.platform：'darwin' 是 macOS，'win32' 是 Windows */
    platform: string
    /** 测试 IPC 是否走通，主进程回复 'pong' */
    ping: () => Promise<string>

    /**
     * 弹出系统的"选择文件夹"面板，返回选中文件夹的完整路径。
     * 用户点了取消时返回 null，这不是错误，调用方直接忽略就行。
     */
    pickFolder: () => Promise<string | null>

    /** 所有项目，先建的在前 */
    listProjects: () => Promise<Project[]>
    /**
     * 检查几个文件夹能不能放在同一个项目里（是否重叠、是否存在），新建和设置窗口里边改边查。
     * 返回的数组和传入的一一对应，没问题的是 null，有问题的是可以直接显示的说明。
     */
    checkFolders: (folders: string[]) => Promise<(string | null)[]>
    /**
     * 文件夹里有没有团队共享的内容。新建和设置窗口用它决定要不要先勾上共享，只问主文件夹。
     * 文件夹不存在，或者读不出来时是 false
     */
    hasSharedContent: (folder: string) => Promise<boolean>
    /** 新建或修改项目。保存前会再检查一遍文件夹 */
    saveProject: (draft: ProjectDraft) => Promise<SaveProjectResult>
    /** 删除项目和它的会话，不能撤销，不动用户的文件夹。正在运行的会话会先关闭。项目不存在时忽略 */
    deleteProject: (projectId: string) => Promise<void>

    /** 支持的 agent 在本机的位置和版本，没有安装的也会返回，只是没有 path。每次都重新查，要几百毫秒 */
    listAgents: () => Promise<AgentInfo[]>
    /**
     * 不启动会话，问一个 agent 有哪些模型，编辑 bot 时用。要联网，可能要好几秒。
     * 只有启动会话才知道的（Codex）返回 null，这时用上一次会话给的。没有安装、没有登录，或者问不到时抛出错误
     */
    listModels: (agentId: AgentId) => Promise<AgentModel[] | null>

    /** 项目的全部 bot，自带的 General 在最前，其余先建的在前 */
    listBots: (projectId: string) => Promise<Bot[]>
    /** 新建或修改 bot。General 不能修改。修改只影响之后启动的会话 */
    saveBot: (projectId: string, draft: BotDraft) => Promise<SaveBotResult>
    /** 删除 bot 和它的会话，不能撤销。正在运行的会话会关闭。不存在，或者是 General 时忽略 */
    deleteBot: (projectId: string, botId: string) => Promise<void>

    /** 项目的全部记忆，自己的和团队的都有。自己的读不出来时抛出错误；只有团队的读不出来时不抛，见 ProjectMemory.sharedFailed */
    readMemory: (projectId: string) => Promise<ProjectMemory>
    /**
     * 把项目的记忆整个换成 items。改过的那条，updatedAt 由界面换成现在的时间。
     * previous 是用户改之前看到的，也就是上次读到或保存后得到的。和文件里现在的不一样就不保存，见 SaveMemoryResult 的 changed。
     * 新会话一开始就带着；已有的会话在下次发消息时更新，那时会收到 memory_updated 事件。
     *
     * 自己的和团队的都在 items 里。要把一条挪到另一边，就在 items 里加上或者去掉它的 shared（去掉时 file 和 person 也去掉），updatedAt 和 by 不变；
     * 撤销挪动就是把挪之前的那条放回来，file 还在的话用原来的文件名。团队的写进代码仓库的文件夹，不会提交。
     * 上次读到 sharedFailed 时只能改自己的，团队的不动。
     */
    saveMemory: (projectId: string, items: Memory[], previous: Memory[]) => Promise<SaveMemoryResult>
    /**
     * 撤销 bot 在某个会话里对记忆的一次修改，saved 是那时收到的事件。会话不用开着，过多久都可以。
     * 这一条后来又变过的话不撤销，见 UndoMemoryResult 的 changed。撤销以后写进聊天记录，下次打开还看得到。
     */
    undoMemory: (projectId: string, sessionId: string, saved: MemorySavedEvent) => Promise<UndoMemoryResult>
    /**
     * 把 bot 在某个会话里存的一条挪到另一边：团队的变成自己的，自己的变成团队的。saved 和 undoMemory 的一样，挪过的话 change 要用最新的。
     * 删掉的不能挪。时间和作者不变。挪了以后写进聊天记录，下次打开还是挪过以后的样子。
     */
    moveMemory: (projectId: string, sessionId: string, saved: MemorySavedEvent) => Promise<MoveMemoryResult>

    /** 项目的全部文档，自己的和团队的都有，不含正文。自己的读不出来时抛出错误；只有团队的读不出来时不抛，见 ProjectDocs.sharedFailed */
    listDocs: (projectId: string) => Promise<ProjectDocs>
    /** 一篇文档的正文。不存在、不是 UTF-8 的文字，或者有合并冲突时抛出错误 */
    readDoc: (projectId: string, doc: DocRef) => Promise<string>
    /**
     * 新建或修改一篇文档，doc.shared 是放在哪一边。标题改了，文件也跟着改名；要换到另一边用 moveDoc，previous 和 doc 的 shared 要一样。
     * 团队的写进代码仓库的文件夹，不会提交。标题和两边已有的都不能重复；原来就重名的，标题不变就能照样保存。
     * previous 是用户改之前看到的，新建时没有。和文件里现在的不一样就不保存，见 SaveDocResult 的 changed。
     * 每保存一次，历史里多一个版本，标题和正文都没变的不算。原来的那一版要先存进历史，存不进去就不保存。
     * 新会话一开始就知道有哪些文档；已有的会话在下次发消息时更新，那时会收到 docs_updated 事件。
     */
    saveDoc: (projectId: string, doc: Doc, previous?: Doc) => Promise<SaveDocResult>
    /** 删除一篇文档，以后可以找回，见 listDeletedDocs。要先把它存进历史，存不进去就不删，抛出错误。有合并冲突的也不删，抛出错误。不存在时忽略 */
    deleteDoc: (projectId: string, doc: DocRef) => Promise<void>
    /**
     * 把一篇挪到另一边：团队的变成自己的，自己的变成团队的。修改时间、历史和正文都不变，历史里不多一版。撤销就是再挪一次。
     * 另一边已经有同名的、项目不再共享了，或者有合并冲突时不挪，error 可以直接显示。
     */
    moveDoc: (projectId: string, doc: DocRef) => Promise<SaveDocResult>

    /**
     * 一篇文档的历史。在 App 外面改过的话，先补记一个版本，所以第一个总是现在的样子。
     * 文件不在了，但 App 以前读到过的，也有历史。从来没有过这一篇，读不出来，或者补记不了时抛出错误。
     * 有合并冲突的不补记，最新的一版是冲突之前 App 最后一次看到的样子。历史总是在这台电脑上，团队的也是。
     */
    readDocHistory: (projectId: string, doc: DocRef) => Promise<DocHistory>
    /**
     * 从第 from 版到第 to 版改了什么，没改的行也在里面。from 是 0 时和空白比，得到的就是第 to 版的全文；from 可以比 to 大。
     * 有一版不是 UTF-8 的文字、比不了时返回 null。读不出来时抛出错误。
     */
    diffDoc: (projectId: string, historyId: string, from: number, to: number) => Promise<DiffLine[] | null>
    /**
     * 把正文换成第 number 版的，标题不变，算一次新的修改。现在的样子会先存进历史，所以不用问有没有在别处改过，也不会丢。
     * 和现在的一样时不多算一个版本。删掉的文档也用它找回，原来在哪一边就放回哪一边；标题已经被别的文档占用时不找回，返回可以直接显示的说明。
     */
    restoreDoc: (projectId: string, historyId: string, number: number) => Promise<SaveDocResult>
    /** 一份历史是哪一篇的，用来从聊天里找到 bot 改过的文档：它后来可能改了名、挪到了另一边，或者删掉了。已经彻底删除了时返回 null，读不出来时抛出错误 */
    findDoc: (projectId: string, historyId: string) => Promise<FoundDoc | null>
    /**
     * 删掉了、还能找回的文档，最近删的在前，不知道是什么时候删的在最后。读不出来时抛出错误。
     * 团队的一篇在现在的代码里没有了也算，可能只是切到了别的分支，见 DeletedDoc.deletedAt。项目没有共享，或者团队的那份读不出来时，团队的都不算
     */
    listDeletedDocs: (projectId: string) => Promise<DeletedDoc[]>
    /**
     * 彻底删除一篇已经删掉的文档和它的全部版本，不能撤销。已经没有了时忽略。
     * 在 App 外面删掉的，文件又回来了的话不删，抛出错误。在 App 里删掉的，后来又有了同名的文件，那是另一篇，照样删这一篇的。
     */
    deleteDocForever: (projectId: string, historyId: string) => Promise<void>

    /** 项目能用哪些 skill，以及这台电脑上有哪些可以选。每次都重新去磁盘上找。读不出来时抛出错误 */
    listSkills: (projectId: string) => Promise<ProjectSkills>
    /**
     * 换成选用这些 skill，names 是全部的名字，包括这台电脑上已经找不到、但要留着的。
     * 新会话一开始就知道有哪些；已有的会话在下次发消息时更新，那时会收到 skills_updated 事件。
     */
    saveSkills: (projectId: string, names: string[]) => Promise<SaveSkillsResult>

    /**
     * 和项目里的一个 bot 开始会话，用 bot 设定的 agent，要等几秒；太久没启动好会返回失败。
     * agent 能读写项目的全部文件夹，按 bot 的职责、模型和权限启动，并带上项目的记忆，以及文档和 skill 的列表。之后修改项目或 bot，不影响已经启动的会话。
     * sessionId 由主进程生成；会话在发起它的窗口关闭或刷新时、或 App 退出时自动关闭。
     * agent 能用 App 的工具改项目的记忆和文档，不会来问；改了什么会收到 memory_saved 和 doc_saved。agent 太旧时可能没有这些工具。
     * 发出第一条消息时才保存，之后的聊天记录边聊边存。
     */
    createSession: (projectId: string, botId: string) => Promise<CreateSessionResult>

    /** 项目里保存过的会话，没有排序，不含聊天记录 */
    listSessions: (projectId: string) => Promise<SavedSession[]>
    /** 读出一个会话的聊天记录，不启动 agent。读不出来时抛出错误 */
    readSession: (projectId: string, sessionId: string) => Promise<HistoryEntry[]>
    /**
     * 恢复一个保存过的会话，之后就能接着发消息，sessionId 不变。会启动 agent，正常不到一秒。
     * agent、文件夹和 bot 的职责用会话开始时的，权限和模型用 choice 里的。会话正开着时返回失败。
     */
    resumeSession: (projectId: string, sessionId: string, choice: SessionChoice) => Promise<CreateSessionResult>
    /** 删除会话和它的聊天记录，不能撤销，正在运行的会停下来。agent 自己保存的那一份不动。不存在时忽略 */
    deleteSession: (projectId: string, sessionId: string) => Promise<void>
    /**
     * 发一条消息，发出去就返回，不等这一轮结束。
     * 这一轮的进展和结束都通过 onSessionEvent 收到，最后一定有一个 turn_end；收到之前不要再发。
     * 记忆在上次告诉 agent 以后变过，或者说不准它收到没有的话，最新的会跟着这条消息一起发给它，先收到一个 memory_updated。
     * 文档和 skill 的列表也一样，收到的是 docs_updated 和 skills_updated。
     * fix 是用户点了按钮让 bot 去修一个 PR：没过的检查的输出，或者没解决的评论，会跟着一起发给它，先收到一个 fix_sent。读这些要几秒。
     * 解决冲突的，和这个会话里没有这个 PR 的，没有 fix_sent。
     * sessionId 不存在时会抛出错误。
     */
    sendPrompt: (sessionId: string, text: string, fix?: PullRequestFix) => Promise<void>
    /** 回答一个权限请求：requestId 和 optionId 都来自 permission_request 事件。会话或请求已不存在时忽略 */
    respondPermission: (sessionId: string, requestId: string, optionId: string) => Promise<void>
    /**
     * 切换会话的权限模式，从下一轮开始生效，正在进行的这一轮不受影响。
     * agent 确认后才返回；会话不存在或切换失败时抛出错误，模式保持不变。
     */
    setPermissionMode: (sessionId: string, mode: PermissionMode) => Promise<void>
    /**
     * 切换会话的模型，从下一轮开始生效。modelId 来自 ModelSettings.models。
     * 返回切换后的整份设置，界面要整份替换：换模型会改变可选的推理强度。
     * 会话不存在或 agent 不接受时抛出错误，设置保持不变。
     */
    setModel: (sessionId: string, modelId: string) => Promise<ModelSettings>
    /** 切换推理强度，规则和 setModel 相同。effortId 来自 ModelSettings.efforts */
    setEffort: (sessionId: string, effortId: string) => Promise<ModelSettings>
    /**
     * 某一轮里第 file 个文件（FilesChangedEvent.files 的下标）具体改了什么，没改的行也在里面。
     * 看到的是那一轮结束时的样子，后来又改了、提交了都不影响。会话不用开着。有 look 的文件看不了，会抛出错误；读不出来时也是
     */
    diffChange: (projectId: string, sessionId: string, changeId: string, file: number) => Promise<DiffLine[]>
    /**
     * 撤销某一轮里一个仓库的改动：文件变回那一轮开始之前的样子，新建的删掉，删掉的找回来。redo 是撤销以后再改回来。
     * 只动 FilesChangedEvent.files 里的文件，不碰 git 的提交、分支和暂存区。有一个文件做不了就一个都不动，见 UndoChangesResult。
     * 会话不用开着，过多久都可以。做完写进聊天记录，下次打开还看得到；下一条消息会告诉 agent
     */
    undoChanges: (projectId: string, sessionId: string, changeId: string, redo: boolean) => Promise<UndoChangesResult>

    /**
     * 下面这组管提交、推送和开 PR。会话不用开着。仓库要是这个会话能用的，否则抛出错误。
     * 做了什么会写进聊天记录，下一条消息告诉 agent。
     *
     * 仓库现在的样子。不联网，读不出来时抛出错误
     */
    readRepository: (ref: RepositoryRef) => Promise<RepositoryState>
    /** 现在的分支有没有 PR，以及怎么开。要联网，问不到时当作要在浏览器里开。停在大家共用的分支上时不用问 */
    findPullRequest: (ref: RepositoryRef) => Promise<PullRequestState>
    /** 让会话的 agent 写提交信息和新分支的名字，files 是选了的文件。要几秒到几十秒，写不出来、或者用户停止了时抛出错误 */
    writeCommit: (ref: RepositoryRef, files: string[]) => Promise<WrittenCommit>
    /** 提交选的文件。提交前的检查可能要跑几分钟 */
    commitFiles: (ref: RepositoryRef, draft: CommitDraft) => Promise<CommitResult>
    /** 停止正在写的或者正在提交的，什么都不会提交。没有的话忽略 */
    stopCommit: (ref: RepositoryRef) => Promise<void>
    /** 推送现在的分支，不会强行推送。branch 是用户看到的分支，已经换了的话不推送 */
    pushBranch: (ref: RepositoryRef, branch: string) => Promise<PushResult>
    /** 和 into 比一比，没有给就和默认分支比。读不出来时抛出错误 */
    comparePullRequest: (ref: RepositoryRef, into?: string) => Promise<PullRequestBase>
    /** 让会话的 agent 写 PR 的标题和说明，规则和 writeCommit 相同，也用 stopCommit 停止 */
    writePullRequest: (ref: RepositoryRef, into: string) => Promise<WrittenPullRequest>
    /** 开 PR。还没推送的先推送。只有 findPullRequest 说能在 App 里开的才行 */
    createPullRequest: (ref: RepositoryRef, draft: PullRequestDraft) => Promise<PullRequestResult>
    /** 在浏览器里打开：findPullRequest 找到过的就是那个 PR，没有就是新建 PR 的页面 */
    openPullRequest: (ref: RepositoryRef) => Promise<void>

    /** 项目里能看到的 PR，上次读到的样子。不联网，关掉 App 再打开也还在 */
    readPullRequests: (projectId: string) => Promise<ProjectPullRequests>
    /**
     * 向 GitHub 重新读一部分，返回全部。小仓库一两秒，开着上百个 PR 的大仓库，读列表要十几秒到半分钟。
     * 没读到时不抛出错误，返回的还是以前的，原因在 ProjectPullRequests.problem 里
     */
    refreshPullRequests: (projectId: string, target: PullRequestTarget) => Promise<ProjectPullRequests>
    /**
     * 合并一个 PR，一般一两秒。只合 draft.head 那一版。pulls 是合并以后重新读到的全部，没合成的也是最新的。
     * 做成了会写进做过它的那些会话的聊天记录，下一条消息告诉 agent。同一个 PR 正在合并时，等前一次做完再看
     */
    mergePullRequest: (projectId: string, draft: MergeDraft) => Promise<{ result: MergeResult; pulls: ProjectPullRequests }>
    /** 这台电脑上停在这个 PR 的分支上的文件夹，或者只是有这个分支的（away），都没有时是 null。不联网，不改仓库。读不出来时抛出错误 */
    readPullRequestFolder: (projectId: string, key: string) => Promise<PullRequestFolder | null>
    /**
     * PR 合并以后，把 folder 切到目标分支、更新、删掉旧分支。folder 是 PullRequestFolder 里的。要联网。
     * 切过去了但是没更新成的，可以再叫一次接着做
     */
    leavePullRequestBranch: (projectId: string, key: string, folder: string) => Promise<LeaveResult>

    /** 停止这一轮。结果仍以 turn_end（reason 为 'cancelled'）事件告知。会话不存在时忽略 */
    cancelTurn: (sessionId: string) => Promise<void>
    /** 关闭会话，结束背后的 agent 进程。发过消息的以后可以用 resumeSession 接着聊。会话不存在时忽略 */
    closeSession: (sessionId: string) => Promise<void>
    /**
     * 订阅事件：所有会话的事件都从这里来，用 SessionEvent.sessionId 区分属于哪个会话。
     * 返回一个函数，调用它就取消订阅；React 组件卸载时要调用，否则监听会越积越多。
     */
    onSessionEvent: (listener: (event: SessionEvent) => void) => () => void
}
