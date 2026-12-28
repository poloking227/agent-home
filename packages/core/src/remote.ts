/** 远程仓库在哪个网站上，网页的地址是什么。只看地址，不联网 */

export type Remote = {
    /** git 里的名字，一般是 origin */
    name: string
    /** 哪台服务器，比如 github.com。远程仓库就是一个文件夹时没有 */
    host?: string
    /** 仓库在那个网站上的位置，比如 poloking227/agent-home */
    path?: string
    /** 仓库首页的地址，不带用户名和密码 */
    home?: string
    /** 用 ssh 连的，host 可能只是 ssh 设置里的别名 */
    ssh?: true
}

const SITES = new Map(
    Object.entries({
        'github.com': 'GitHub',
        'gitlab.com': 'GitLab',
        'gitee.com': 'Gitee',
        'bitbucket.org': 'Bitbucket',
        'codeberg.org': 'Codeberg',
        'dev.azure.com': 'Azure DevOps',
        'ssh.dev.azure.com': 'Azure DevOps',
        'codeup.aliyun.com': 'Codeup',
        'cnb.cool': 'CNB',
    }),
)

/** 从远程仓库的地址里看出是哪个网站。地址里可能写着密码，返回的都不带 */
export function parseRemote(name: string, url: string): Remote {
    // Windows 上的 C:\repo 也有冒号，盘符只有一个字母
    const short = /^(?:[^@/\\\s]+@)?([^:/\\\s]{2,}):(?!\/\/)\/?(.+)$/.exec(url)
    if (short) return { ...describe(name, short[1] ?? '', short[2] ?? ''), ssh: true }
    if (!/^(https?|ssh|git):\/\//i.test(url)) return { name }
    try {
        const { protocol, hostname, host, pathname } = new URL(url)
        // ssh 的端口和网页的不是一回事
        if (/^https?:$/.test(protocol)) return describe(name, hostname, pathname, `${protocol}//${host}`)
        return { ...describe(name, hostname, pathname), ...(protocol === 'ssh:' && { ssh: true }) }
    } catch {
        return { name }
    }
}

function describe(name: string, host: string, location: string, origin = `https://${host}`): Remote {
    const path = location.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
    return { name, host: host.toLowerCase(), path, home: `${origin}/${path}` }
}

/** 界面上写的名字。有几个远程仓库时（several）写明是哪一个：两个可能都在 GitHub 上 */
export function siteName({ name, host, path }: Remote, several = false): string {
    if (host === undefined) return name
    const site = SITES.get(host) ?? host
    return several ? `${site} (${path})` : site
}

/** 那个网站怎么叫 PR。link 是推送时它给的地址 */
export function siteWord({ host = '' }: Remote, link?: string): 'PR' | 'MR' {
    return host.includes('gitlab') || host === 'codeup.aliyun.com' || link?.includes('merge_request') ? 'MR' : 'PR'
}

/**
 * 很多网站在推送时会给出新建 PR 的地址，写在 "remote:" 开头的几行里，比如 GitLab：
 * remote: To create a merge request for my-branch, visit:
 * remote:   https://gitlab.com/shop/web/-/merge_requests/new?merge_request%5Bsource_branch%5D=my-branch
 * 已经开过的，有的会给出那一个的地址，也可以
 */
export function findNewPullRequestLink(output: string): string | undefined {
    const links = output.split(/\r?\n|\r/).flatMap((line) => (/^\s*remote:/.test(line) ? (/https?:\/\/[^\s'"<>]+/.exec(line)?.[0] ?? []) : []))
    // 带着用户名的不像是给人点的
    return links.filter((link) => !/^https?:\/\/[^/]*@/i.test(link)).find((link) => /merge_requests?|\/pulls?\b|\/pull-requests?\b|\/compare\b|pullrequest/i.test(link))
}

/** 在浏览器里开 PR 时打开哪里。推送时给了地址就用它，没有的话认识的网站自己拼，都不行就是仓库的首页。没有网页的返回 undefined */
export function newPullRequestPage({ host = '', home }: Remote, branch: string, link?: string): string | undefined {
    if (link !== undefined) return link
    if (home === undefined) return undefined
    if (host === 'github.com') return `${home}/compare/${branch.split('/').map(encodeURIComponent).join('/')}?expand=1`
    if (host.includes('gitlab')) return `${home}/-/merge_requests/new?${encodeURIComponent('merge_request[source_branch]')}=${encodeURIComponent(branch)}`
    return home
}
