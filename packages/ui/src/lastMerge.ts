import type { MergeMethod } from '@agent-home/core'

const KEY = 'agent-home:merge-method'

/** 每个仓库上次用的合并方式，键是仓库在 GitHub 上的名字。和 lastBase.ts 一样，丢了也没关系 */
function read(): Record<string, unknown> {
    try {
        const data: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
        if (typeof data === 'object' && data !== null) return data as Record<string, unknown>
    } catch {
        // 内容坏了，当作没有存过
    }
    return {}
}

/** 上次用的现在不允许了的，和没有用过的，用 GitHub 网页上默认选的，也就是第一个 */
export function readLastMethod(repository: string, methods: MergeMethod[]): MergeMethod {
    const last = read()[repository.toLowerCase()]
    return methods.find((method) => method === last) ?? methods[0] ?? 'merge'
}

export function saveLastMethod(repository: string, method: MergeMethod): void {
    try {
        localStorage.setItem(KEY, JSON.stringify({ ...read(), [repository.toLowerCase()]: method }))
    } catch {
        // 存储满了或者不能用，只是下次要重新选
    }
}
