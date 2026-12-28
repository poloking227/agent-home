const KEY = 'agent-home:pull-request-base'

/** 每个仓库上次开 PR 时合并到哪个分支，键是仓库的文件夹。很多仓库不是合并到默认分支的。和 lastPlace.ts 一样，丢了也没关系 */
function read(): Record<string, string> {
    try {
        const data: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
        if (typeof data === 'object' && data !== null) return Object.fromEntries(Object.entries(data).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    } catch {
        // 内容坏了，当作没有存过
    }
    return {}
}

export const readLastBase = (folder: string): string | undefined => read()[folder]

export function saveLastBase(folder: string, branch: string): void {
    try {
        localStorage.setItem(KEY, JSON.stringify({ ...read(), [folder]: branch }))
    } catch {
        // 存储满了或者不能用，只是下次要重新选
    }
}
