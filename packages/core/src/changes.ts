/** 一轮里改了的一个文件，给聊天里的卡片用，不含内容 */
export type ChangedFile = {
    /** 从仓库的文件夹算起，在每个系统上都用 / 分隔 */
    path: string
    /** 改名之前的路径 */
    from?: string
    /** 新建的，或者删掉的。只改了内容的、改名的没有 */
    kind?: 'new' | 'deleted'
    /** 加减了几行。看不了内容的没有 */
    lines?: { added: number; removed: number }
    /** 看不了内容的原因：不是文字，或者太大 */
    look?: 'binary' | 'large'
}

/**
 * 撤销一轮里一个仓库的改动，或者再改回来的结果。没做成的话一个文件都没有动。
 * problem 是原因，path 是哪个文件，从仓库的文件夹算起：
 * - changed：文件后来又变过，照样做的话会盖掉后来的修改
 * - notKept：那时文件太大或者存不下来，没有留下要变回去的内容
 * - busy：有 bot 正在这个仓库里干活
 * - failed：写不进去，或者改动的记录读不出来
 */
export type UndoChangesResult = { ok: true } | { ok: false; problem: 'changed' | 'notKept' | 'busy' | 'failed'; path?: string }

const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0

/** 聊天记录的文件可能被手动改过，读出来要检查 */
export function isChangedFile(data: unknown): data is ChangedFile {
    if (typeof data !== 'object' || data === null) return false
    const { path, from, kind, lines, look } = data as Record<string, unknown>
    return (
        typeof path === 'string' &&
        (from === undefined || typeof from === 'string') &&
        (kind === undefined || kind === 'new' || kind === 'deleted') &&
        (look === undefined || look === 'binary' || look === 'large') &&
        (lines === undefined || (typeof lines === 'object' && lines !== null && 'added' in lines && 'removed' in lines && isCount(lines.added) && isCount(lines.removed)))
    )
}
