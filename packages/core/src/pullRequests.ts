/**
 * 看 PR 的检查和审查，以及合并用到的类型。PR 的样子都是从 GitHub 读来的，存一份在项目里，读不到新的时先用上次的。
 * 开 PR 用的在 repository.ts 里。
 */

/**
 * 一项检查。取消的不算过，要单独写出来；skipped 也包括“没有结论”的。
 * waiting 是排着队，或者要等人在网页上批准才跑
 */
export type PullRequestCheck = {
    name: string
    result: 'failed' | 'cancelled' | 'running' | 'waiting' | 'passed' | 'skipped'
    /** 跑了多少秒，跑完了才有 */
    seconds?: number
    /** 在网页上看它的输出 */
    url?: string
}

/** 一个人的审查，每个人只有一条：批准或者要求改了的用那一次，否则是评论，再没有就是请了但还没审。text 是他一起写的话 */
export type PullRequestReview = {
    who: string
    /** 就是用户自己 */
    you?: true
    said: 'approved' | 'changes' | 'commented' | 'asked'
    text?: string
}

/** 一处还没解决的评论，只有第一句 */
export type PullRequestComment = {
    who: string
    path: string
    /** 评论整个文件的，或者那一行已经没有了的，没有 */
    line?: number
    text: string
    url?: string
}

/** 几种合并方式：加一个合并用的提交，压成一个提交，或者一个个接到后面 */
export type MergeMethod = 'merge' | 'squash' | 'rebase'

/**
 * GitHub 现在不让合并的原因。管理员能绕过的也算不让，要绕过去就去网页上。
 * - permission：没有写的权限
 * - computing：刚推上去，还没算出来有没有冲突
 * - checks、running：规定要过的检查没过，或者还没跑完
 * - changes、review：有人要求改，或者批准的人不够
 * - comments：规定评论都要解决
 * - behind：规定要先把目标分支上新的提交合进来
 * - queue、queued：目标分支用合并队列；已经在队列里了
 * - other：别的规定，GitHub 没说是哪一条
 */
export type MergeBlock = 'permission' | 'draft' | 'conflict' | 'computing' | 'checks' | 'running' | 'changes' | 'review' | 'comments' | 'behind' | 'queue' | 'queued' | 'other'

/** 一个还开着的 PR 能不能合并 */
export type PullRequestMerge = {
    /** 有几个提交 */
    commits: number
    /** 仓库和目标分支的规则都允许的，第一个是 GitHub 网页上默认选的 */
    methods: MergeMethod[]
    /** 没有就是能合并 */
    block?: MergeBlock
    /** block 是 review 时，还差几个人批准 */
    approvals?: number
    /** 仓库设了合并以后自动删分支，GitHub 会删掉它 */
    autoDelete?: true
    /** 压成一个提交时 GitHub 会用的标题。只有一个提交时常常是那个提交的，不是 PR 的 */
    squashTitle?: string
}

/** 一个 PR 上次读到时的样子 */
export type PullRequestInfo = {
    /** 仓库和编号合在一起，比如 poloking227/agent-home#27。认出是哪一个都用它 */
    key: string
    /** 比如 poloking227/agent-home */
    repository: string
    number: number
    title: string
    url: string
    /** 从哪个分支合并到哪个分支 */
    branch: string
    into: string
    /** 分支在别人 fork 出去的仓库里 */
    fork?: true
    /** 谁开的，GitHub 上的名字。没有就是用户自己 */
    by?: string
    createdAt: number
    updatedAt: number
    /** 没有就是还开着 */
    state?: 'merged' | 'closed'
    closedAt?: number
    /** 谁合并或者关掉的。空字符串是用户自己，没有是不知道 */
    closedBy?: string
    draft?: true
    /** 分支停在哪个提交，合并以后是合进去的最后一个。以前存的没有 */
    head?: string
    /** 还要用的分支，合并以后不能删。used 是别的 PR 合并到过它，open 是还有别的开着的 PR 从它来，shared 是大家共用的，或者仓库不让删 */
    lasting?: 'used' | 'open' | 'shared'
    /** 列表里不读它，点开那一个才有。合并了、关掉了的也没有 */
    merge?: PullRequestMerge
    /** 和要合并到的分支有没有冲突。没有这一项是 GitHub 还没算出来，过几秒再读就有了 */
    conflict?: boolean
    checks: PullRequestCheck[]
    reviews: PullRequestReview[]
    /** 仓库规定的审查还不够 */
    needsReview?: true
    /** 有几处评论没解决 */
    unresolved: number
    /** 是哪几处。列表里不读它，点开那一个才有 */
    comments?: PullRequestComment[]
    /** 什么时候读的，毫秒 */
    readAt: number
}

/** 会话和它的 PR。在这个会话里开的，或者它往那个分支上提交过 */
export type ChatPullRequest = {
    sessionId: string
    key: string
    /** 会话在哪个文件夹里做的它 */
    folder: string
    /** 那个文件夹现在在哪个分支上。不在分支上、或者文件夹没有了时没有 */
    branch?: string
}

/** 项目里看不到 PR 的仓库。elsewhere 是不在 GitHub 上，fork 是 PR 都在原来的仓库里，denied 是没有权限或者已经没有了 */
export type HiddenRepository = {
    repo: string
    why: 'elsewhere' | 'fork' | 'denied'
    /** 在哪个网站上，或者原来的仓库是哪个。没有远程仓库的没有 */
    where?: string
}

/** 一个项目里能看到的全部 PR */
export type ProjectPullRequests = {
    /** 列表里的和会话里的都有 */
    items: PullRequestInfo[]
    /** 上次读列表时还开着的是哪几个，PullRequestInfo.key。之后合并了的也在里面，要再看 state */
    listed: string[]
    /** 列表是什么时候读的。还没读到过时没有 */
    listedAt?: number
    /** 开着的太多，没有全列出来的仓库，count 是还有几个 */
    more: { repository: string; count: number }[]
    hidden: HiddenRepository[]
    /** 最近聊过的会话在前 */
    chats: ChatPullRequest[]
    /** 项目里有仓库在 GitHub 上 */
    onGithub: boolean
    /** 项目里不止一个仓库，要写明是哪个 */
    several: boolean
    /** 最近一次问 GitHub 没问到的原因：没有装 gh、没有登录，或者连不上 */
    problem?: 'no-gh' | 'signed-out' | 'failed'
    /** 最近一次读列表没读到的原因。之后单独问某一个问到了的话，上面那个没有了，但是列表仍然是旧的 */
    listProblem?: ProjectPullRequests['problem']
}

/** 重新读哪些。list 是项目里还开着的全部；chat 是一个会话的，连同新开的；keys 是已经知道的那几个，最省 */
export type PullRequestTarget = { list?: true; chat?: string; keys?: string[] }

/** 交给 bot 去修什么 */
export type PullRequestFix = { key: string; what: 'checks' | 'comments' | 'conflicts' }

/** 要合并哪个。head 和 into 是用户看到的那一版、合到哪个分支，期间变了就不合 */
export type MergeDraft = {
    key: string
    head: string
    into: string
    method: MergeMethod
    /** 合并以后删掉 GitHub 上的分支 */
    deleteBranch: boolean
    /** 只看上次说不准的那次合了没有，不合。合了的话接着做完：删分支、告诉 agent */
    check?: true
}

/** 用户打开窗口以后才推上来的一个提交 */
export type NewCommit = { subject: string; who: string; at: number }

/**
 * 合并的结果。没合成的，GitHub 上什么都没有变：
 * - moved：有人推了新的提交。head 是现在的，commits 是新来的那些，最新的在最后；rewritten 是原来的提交被换掉了，这时给出的是最后几个
 * - retargeted：改成合并到别的分支了，见重新读到的 PullRequestInfo.into
 * - blocked：现在不让合并了，block 是原因。没有的话是不允许这种合并方式了，或者 PR 已经关掉了
 * - refused：GitHub 没有合，output 是它的原话
 * - offline：连不上，没有发出去
 * - unsure：发出去以后没有得到回答，不知道合了没有
 * - open：check 时看到还开着，没有合
 */
export type MergeResult =
    | { ok: true; /** 要删 GitHub 上的分支，但是没有删成 */ kept?: true }
    | { ok: false; problem: 'moved'; head: string; commits: NewCommit[]; rewritten?: true }
    | { ok: false; problem: 'refused'; output: string }
    | { ok: false; problem: 'blocked'; block?: MergeBlock }
    | { ok: false; problem: 'retargeted' | 'offline' | 'unsure' | 'open' }

/** 这台电脑上，停在一个 PR 的分支上的文件夹 */
export type PullRequestFolder = {
    /** 仓库的文件夹，完整的路径 */
    folder: string
    /** 文件夹现在停在别的分支上，只是有这个分支。这时 files 是 0，下面几样都没有，只看 own 和 ahead */
    away?: true
    /** 有几个文件没提交，新建的也算 */
    files: number
    /** 分支上有几个提交不在 PR 里。这台电脑上还没有 PR 最新的提交时没有，说不准 */
    own?: number
    /** 有几个提交没推送，照上次看到的算。own 说不准时用 */
    ahead: number
    /** 现在不能切换分支：有 bot 正在这里干活，或者合并到一半 */
    blocked?: 'busy' | 'merging'
    /** 目标分支已经在这个文件夹里打开着，git 不让两个文件夹停在同一个分支上 */
    elsewhere?: string
}

/**
 * 合并以后离开旧分支的结果：切到目标分支，更新到最新，再删掉这台电脑上的旧分支。
 * - ok：都做完了。kept 是旧分支没有删，因为上面有不在 PR 里的提交
 * - switched 是 true：切过去了，但是没有更新成，旧分支还在。offline 是连不上，diverged 是目标分支上有没推送的提交，合不到一起
 * - switched 是 false：没切过去，文件都没有变。changed 是和用户看到的不一样了，比如又有文件没提交，要重新读；gone 是 GitHub 上已经没有目标分支了
 */
export type LeaveResult =
    | { ok: true; kept?: true }
    | { ok: false; switched: true; problem: 'offline' | 'diverged' | 'failed'; output?: string }
    | { ok: false; switched: false; problem: 'changed' | 'gone' | 'failed'; output?: string }

/** GitHub 上的名字不分大小写，两个文件夹里记的可能不一样 */
export const pullRequestKey = (repository: string, number: number): string => `${repository.toLowerCase()}#${number}`
