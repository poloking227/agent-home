import type { ReactNode, Ref } from 'react'
import type { Side } from '../memory/memoryEdit'
import { PeopleIcon, PersonIcon } from './icons'

/** Memory 和 Docs 页面的列表 */
export const LIST = 'overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t'
/** 列表下面的按钮 */
export const FOOT_BUTTON = 'flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-control text-ink-2 hover:bg-hover'
/** 一行右边的图标按钮，鼠标移上来或者用键盘切过来时才出现。外面要有 group 和 relative，离右边多远另外写 */
export const ROW_BUTTON =
    'pointer-events-none absolute top-2 flex size-6 items-center justify-center rounded-md text-ink-3 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-hover'

type SideGroupProps = {
    side: Side
    /** 团队的放在哪个仓库里，是主文件夹的名字 */
    repo: string
    rows: ReactNode[]
    /** 一行也没有时的说明 */
    empty: string
    /** 团队的那份没读出来时的说明。这时也可能有行：写了还没保存的，要让用户看得到 */
    failure?: string
    onRetry?: () => void
    /** 列表下面的按钮和说明，没读出来时不显示 */
    children: ReactNode
}

/** 和团队共享的项目里，Memory 和 Docs 页面都分成两组，这是其中一组 */
export function SideGroup({ side, repo, rows, empty, failure, onRetry, children }: SideGroupProps) {
    return (
        <div className="flex flex-col gap-2">
            <p className="px-3.5 text-xs text-ink-3">{side === 'shared' ? `Shared. Saved in ${repo}, for everyone who works on it.` : 'Only you. Saved on this computer.'}</p>
            {failure === undefined ? (
                rows.length === 0 && <p className="px-3.5 text-control text-ink-2">{empty}</p>
            ) : (
                <p className="px-3.5 text-control text-ink-2">
                    <span role="alert" className="text-bad">
                        {failure}
                    </span>{' '}
                    <SmallButton onClick={onRetry}>Try again</SmallButton>
                </p>
            )}
            {rows.length > 0 && <div className={LIST}>{rows}</div>}
            {failure === undefined && children}
        </div>
    )
}

type MoveButtonProps = {
    /** 现在在哪一边 */
    side: Side
    /** 要挪的是哪一条，读屏软件会念 */
    name: string
    /** byKeyboard 是用键盘按的 */
    onMove: (byKeyboard: boolean) => void
}

/** 一行右边，挪到另一边的按钮，排在删除的左边 */
export function MoveButton({ side, name, onMove }: MoveButtonProps) {
    const title = side === 'shared' ? 'Make private' : 'Share with the team'
    return (
        // 用键盘按的时候，detail 是 0
        <button type="button" title={title} aria-label={`${title}: ${name}`} onClick={(event) => onMove(event.detail === 0)} className={`${ROW_BUTTON} right-9.5`}>
            {side === 'shared' ? <PersonIcon className="size-3.5" /> : <PeopleIcon className="size-3.5" />}
        </button>
    )
}

type UndoNoteProps = {
    /** 挪到了哪一边，删掉的没有 */
    movedTo?: Side
    name: string
    undoRef: Ref<HTMLButtonElement>
    onUndo: () => void
}

/** 刚删掉或者刚挪走了什么，写在它原来那一组的下面，可以撤销 */
export function UndoNote({ movedTo, name, undoRef, onUndo }: UndoNoteProps) {
    const what = movedTo === undefined ? 'Deleted' : movedTo === 'shared' ? 'Moved to Shared:' : 'Moved to Only you:'
    return (
        <span role="status" className="ml-auto flex min-w-0 items-center text-control text-ink-3">
            <span className="truncate">
                {what} “{name}”
            </span>
            <SmallButton ref={undoRef} onClick={onUndo}>
                Undo
            </SmallButton>
        </span>
    )
}

/** 跟在说明和报错后面的文字按钮 */
export function SmallButton({ ref, onClick, children }: { ref?: Ref<HTMLButtonElement>; onClick?: () => void; children: string }) {
    return (
        <button ref={ref} type="button" onClick={onClick} className="shrink-0 rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover">
            {children}
        </button>
    )
}
