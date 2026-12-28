import type { PullRequestInfo } from '@agent-home/core'
import { count, hasTrouble } from './pullRequestView.ts'

/** 窗口比这窄时，右边那一栏会盖住左边的，和 max-[1100px] 一样 */
export const NARROW_WIDTH = 1100

/** 一个 PR 的代码在这台电脑上是什么样 */
type Place = {
    /** 文件夹的名字 */
    folder: string
    /** 它现在在哪个分支上，不知道时没有 */
    branch?: string
    /** 交给哪个 bot 去修，没有的话不能让它修 */
    bot?: string
    /** 这个会话改了、还没提交的文件，和提交了还没推送的。都是 PR 那个分支上的 */
    uncommitted: number
    ahead: number
}

/** 写在标题下面的话。改好了但是还没推上去时，网站上的结果还是旧的，要说清楚 */
export function describePlace(pr: PullRequestInfo, { folder, branch, bot, uncommitted, ahead }: Place): string[] {
    if (pr.state) return []
    if (uncommitted > 0) return [`${count(uncommitted, 'file')} changed here ${uncommitted === 1 ? 'is' : 'are'} not in this pull request yet. Commit and push to run the checks again.`]
    if (ahead > 0) return [`${count(ahead, 'commit')} made here ${ahead === 1 ? 'is' : 'are'} not in this pull request yet. Push to run the checks again.`]
    if (bot !== undefined && branch !== undefined && branch !== pr.branch && hasTrouble(pr)) return [`${folder} is on ${branch} now, so ${bot} switches it to ${pr.branch} first.`]
    return []
}
