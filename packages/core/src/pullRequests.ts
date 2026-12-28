/**
 * 看 PR 的检查和审查用到的类型。都是从 GitHub 读来的，存一份在项目里，读不到新的时先用上次的。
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

/** GitHub 上的名字不分大小写，两个文件夹里记的可能不一样 */
export const pullRequestKey = (repository: string, number: number): string => `${repository.toLowerCase()}#${number}`
