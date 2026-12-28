import type { ChangedFile } from '@agent-home/core'
import type { ReactNode } from 'react'

/** 改了的一个文件写成一行：路径、是不是新建的、加减了几行。聊天里的卡片、右边那一栏和提交的窗口共用，外面是一个 flex。children 放在行数前面 */
export function ChangedFileLine({ file: { path, from, kind, lines }, children }: { file: ChangedFile; children?: ReactNode }) {
    const nameAt = path.lastIndexOf('/') + 1
    return (
        <>
            {/* 放不下时缩短前面的文件夹，文件名一直看得全 */}
            <span title={path} className="flex min-w-0 font-mono text-code">
                <span className="truncate transition-colors duration-150 group-hover:text-ink">{path.slice(0, nameAt)}</span>
                <span className="max-w-full shrink-0 truncate text-ink">{path.slice(nameAt)}</span>
            </span>
            {(kind || from !== undefined) && <span className="shrink-0 text-xs">{kind === 'new' ? 'New' : kind === 'deleted' ? 'Deleted' : 'Renamed'}</span>}
            {children}
            <LineCounts lines={lines} className="ml-auto" />
        </>
    )
}

/** 加减了几行，都是 0 的话什么也不写 */
export function LineCounts({ lines, className = '' }: { lines: ChangedFile['lines']; className?: string }) {
    if (!lines?.added && !lines?.removed) return null
    return (
        <span className={`flex shrink-0 gap-1.5 text-xs tabular-nums ${className}`}>
            {lines.added > 0 && <span className="text-ok">+{lines.added}</span>}
            {lines.removed > 0 && <span className="text-bad">−{lines.removed}</span>}
        </span>
    )
}

/** 几个文件一共加减了几行 */
export function sumLines(files: ChangedFile[]): NonNullable<ChangedFile['lines']> {
    return files.reduce((sum, { lines }) => ({ added: sum.added + (lines?.added ?? 0), removed: sum.removed + (lines?.removed ?? 0) }), { added: 0, removed: 0 })
}

/** 标题只说改了几个文件，不说是谁改的：这期间用户自己也可能改过，分不清 */
export const countFiles = (count: number): string => (count === 1 ? '1 file changed' : `${count} files changed`)
