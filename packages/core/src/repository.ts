import type { ChangedFile } from './changes.ts'

/**
 * 提交、推送和开 PR 用到的类型。和 FilesChangedEvent 不同，这里说的都是仓库现在的样子，不是某一轮的。
 */

/** 哪个仓库。folder 是 FilesChangedEvent 里的，要是这个会话能用的仓库 */
export type RepositoryRef = { projectId: string; sessionId: string; folder: string }

/** 一个没提交的文件，和上一次提交比。加减的行数是一共的，不是某一轮的 */
export type UncommittedFile = ChangedFile & {
    /** 从名字看，里面可能写着密钥，比如 .env。推上去就收不回来了，所以默认不提交 */
    secret?: true
}

export type RepositoryState = {
    /** 现在的分支。停在某个提交上、不在分支上时没有 */
    branch?: string
    /** 大家共用的分支，比如 main，默认不直接提交到这里 */
    shared?: true
    /** 没提交的文件，按路径排。项目的文件夹是仓库的子文件夹时，只有这个子文件夹里的 */
    files: UncommittedFile[]
    /** 有几个提交还没推送。没有远程仓库时是 0 */
    ahead: number
    /** 远程仓库里已经有这个分支，而且有主分支没有的提交，也就是可以开 PR 了 */
    pushed?: true
    /** 远程仓库在哪个网站上：GitHub、GitLab 这些是名字，认不出来的是网址。没有远程仓库时没有，这时只能提交 */
    site?: string
    /** 新开的分支会推送到哪个网站。和 site 一样时没有，只有几个远程仓库时可能不一样 */
    newBranchSite?: string
    /** 那个网站怎么叫 PR，GitLab 这类叫 MR */
    word: 'PR' | 'MR'
    /** 现在不能提交：有 bot 正在这个仓库里干活，或者合并、rebase 到一半 */
    blocked?: 'busy' | 'merging'
}

/** 要提交什么 */
export type CommitDraft = {
    /** 选了哪些文件，UncommittedFile.path */
    files: string[]
    /** 第一行是标题 */
    message: string
    /** 新开一个分支再提交，这是它的名字。没有就提交到现在的分支 */
    newBranch?: string
    /** 用户看到的是在哪个分支上，RepositoryState.branch。提交时已经换了的话不提交 */
    onBranch?: string
}

/**
 * 提交的结果。没做成的话什么都没有提交，也没有多出分支，暂存区和原来一样。output 是 git 或者检查的原话。
 * - hook：仓库自己设的检查没通过
 * - name：git 里没有设名字和邮箱
 * - taken、badName：已经有这个分支，或者不能用作分支的名字
 * - changed：选的文件或者分支已经不是用户看到的那样了
 * - busy、merging：见 RepositoryState.blocked
 * - stopped：用户点了取消
 */
export type CommitResult = { ok: true; /** 提交到了哪个分支 */ branch?: string } | { ok: false; problem: 'hook' | 'name' | 'taken' | 'badName' | 'changed' | 'busy' | 'merging' | 'stopped' | 'failed'; output?: string }

/**
 * 推送的结果，没推上去的话提交都还在：
 * - behind：远程仓库里有更新的提交。不会强行盖掉
 * - login：没有登录，或者没有权限
 * - refused：那边不让直接推送到这个分支，比如受保护的 main
 * - declined：那边因为别的原因不收，比如里面有密钥、文件太大，output 是原话
 * - moved：已经不在用户看到的那个分支上了
 * - failed：没有网络，或者别的原因，output 是 git 的原话
 */
export type PushResult = { ok: true } | { ok: false; problem: 'behind' | 'login' | 'refused' | 'declined' | 'moved' | 'failed'; output?: string }

/** 这个分支的 PR。merged 表示已经合并了，之后又有新的提交的不算 */
export type PullRequest = { number: number; into: string; merged?: true }

/** 怎么开 PR。app 是在 App 里直接开；browser 是在浏览器里打开那个网站的页面，这时不知道有没有开过；none 是没有网页，比如远程仓库就是一个文件夹 */
export type PullRequestState = { how: 'app'; pr?: PullRequest } | { how: 'browser' | 'none' }

/** 开 PR 之前，和要合并到的分支比一比 */
export type PullRequestBase = {
    /** 可以合并到哪些分支，仓库的默认分支在最前面 */
    branches: string[]
    /** 下面两个数是和哪个分支比的 */
    into: string
    /** 有几个提交、几个文件是那个分支没有的 */
    commits: number
    files: number
}

/** branch 是用户看到的、要开 PR 的分支，已经换了的话不开 */
export type PullRequestDraft = { branch: string; into: string; title: string; body: string; draft: boolean }

/** 开 PR 的结果。error 可以直接给用户看；push 是还没推送的先推送时没推上去，这时没有开 */
export type PullRequestResult = { ok: true; pr: PullRequest } | { ok: false; error: string } | { ok: false; push: Extract<PushResult, { ok: false }> }

/** agent 写的提交信息。branch 是给新分支起的名字，还没有用过 */
export type WrittenCommit = { message: string; branch: string }
export type WrittenPullRequest = { title: string; body: string }
