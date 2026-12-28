import { useRef, useState } from 'react'
import type { ChatItem } from '../chat/chatState'
import { BLOCKED, describeProgress, describePushProblem, type RepositoryView } from '../chat/repositoryView'
import { ChangedFileLine, countFiles, LineCounts, sumLines } from './ChangedFileLine'
import { CommandOutput } from './CommandOutput'
import { ErrorText } from './ErrorText'
import { BranchIcon, SpinnerIcon } from './icons'

export type ChangesItem = Extract<ChatItem, { kind: 'changes' }>

type ChangesCardsProps = {
    /** 同一轮的几个仓库，至少一个 */
    items: ChangesItem[]
    /** 去看具体改了什么。file 是点了第几个文件，点 Review 是从第一个开始 */
    onReview: (item: ChangesItem, file: number) => void
    /** 撤销，已经撤销了的话是再改回来。结果会写进 item 里 */
    onUndo: (item: ChangesItem) => Promise<void>
    /** 这张卡片的仓库现在的样子，canCommit 是有没有 Commit 按钮。每个仓库只有最新的那张卡片有，别的是 undefined */
    repositoryOf: (item: ChangesItem) => { view: RepositoryView; canCommit: boolean } | undefined
    onCommit: (item: ChangesItem) => void
    onPush: (item: ChangesItem) => void
    /** 开 PR。能在 App 里开的打开窗口，不能的在浏览器里开 */
    onCreatePullRequest: (item: ChangesItem) => void
    onOpenPullRequest: (item: ChangesItem) => void
}

/** 先列这么多个文件，其余的点了再展开，免得把回复挤得太远 */
const FILES_SHOWN = 5

/** 按钮比文字高，用负的外边距抵掉，行高才不会变 */
const BUTTON = 'rounded-md px-2 py-1 text-xs text-ink-2 transition-colors duration-150 hover:bg-hover'

/** 这一轮改了哪些文件，放在这一轮的最后，一个仓库一张卡片 */
export function ChangesCards({ items, ...actions }: ChangesCardsProps) {
    return (
        // @container：右边打开时卡片很窄，要按卡片的宽度决定省掉什么，不能按窗口的
        <div className="@container flex flex-col gap-2">
            {items.map((item) => (
                <Card key={item.id} item={item} {...actions} />
            ))}
        </div>
    )
}

function Card({ item, onReview, onUndo, repositoryOf, onCommit, onPush, onCreatePullRequest, onOpenPullRequest }: { item: ChangesItem } & Omit<ChangesCardsProps, 'items'>) {
    const { change, undone, problem } = item
    const { view, canCommit = false } = repositoryOf(item) ?? {}
    const { files, folder, repo, others } = change
    const [all, setAll] = useState(false)
    /** 正在撤销，这时再点不算 */
    const busyRef = useRef(false)
    const shown = all ? files : files.slice(0, FILES_SHOWN)
    const rest = files.length - shown.length

    async function undo() {
        if (busyRef.current) return
        busyRef.current = true
        await onUndo(item)
        busyRef.current = false
    }

    return (
        <div className="overflow-hidden rounded-xl border border-line text-control text-ink-3 *:border-line *:not-first:border-t">
            <div className="flex items-center gap-2.5 py-2 pr-2 pl-3.5 text-ink-2 @max-[380px]:gap-2">
                {repo !== undefined && (
                    <span title={folder} className="max-w-1/2 truncate text-ink">
                        {repo}
                    </span>
                )}
                {/* 窄的时候先让出总的行数，按钮多时再让出文件数：下面和右边都还看得到，仓库的名字要看得全 */}
                <span className={`shrink-0 ${repo !== undefined && (undone || canCommit) ? '@max-[380px]:hidden' : ''}`}>{countFiles(files.length)}</span>
                <LineCounts lines={sumLines(files)} className="@max-[380px]:hidden" />
                <span className="-my-0.5 ml-auto flex shrink-0">
                    {undone && <span className="px-2 py-1 text-xs text-ink-3">Undone</span>}
                    <button type="button" onClick={() => void undo()} className={BUTTON}>
                        {undone ? 'Redo' : 'Undo'}
                    </button>
                    <button type="button" onClick={() => onReview(item, 0)} className={BUTTON}>
                        Review
                    </button>
                    {canCommit && (
                        <button type="button" onClick={() => onCommit(item)} className={BUTTON}>
                            Commit
                        </button>
                    )}
                </span>
            </div>
            {view?.blocked && (
                <p role="alert" className="px-3.5 py-2 text-bad">
                    {BLOCKED[view.blocked]}
                </p>
            )}
            {problem && (
                <p role="alert" className="px-3.5 py-2 wrap-anywhere text-bad">
                    {describeProblem(problem, Boolean(undone))}
                </p>
            )}
            {shown.map((file, index) => (
                <button
                    key={file.path}
                    type="button"
                    onClick={() => onReview(item, index)}
                    className="flex min-h-9 w-full items-center gap-2.5 px-3.5 py-1.5 text-left transition-colors duration-150 hover:bg-hover focus-visible:rounded-xl focus-visible:-outline-offset-2"
                >
                    <ChangedFileLine file={file} />
                </button>
            ))}
            {rest > 0 && (
                <button type="button" onClick={() => setAll(true)} className="w-full px-3.5 py-2 text-left transition-colors duration-150 hover:text-ink focus-visible:-outline-offset-2">
                    Show {rest} more {rest === 1 ? 'file' : 'files'}
                </button>
            )}
            {others && <p className="px-3.5 py-2">Another chat was working here during this turn. Some changes may come from it, and Undo reverts them too.</p>}
            {view?.problem && view.state && (
                <div role="alert" className="px-3.5 py-2 text-bad">
                    <ErrorText text={describePushProblem(view.problem, view.state)} />
                    {view.problem.output !== undefined && <CommandOutput text={view.problem.output} />}
                </div>
            )}
            {view && <ProgressRow view={view} onPush={() => onPush(item)} onCreate={() => onCreatePullRequest(item)} onOpen={() => onOpenPullRequest(item)} />}
        </div>
    )
}

/** 最后一行：这个仓库提交到哪一步了，右边是下一步。没有要说的就没有这一行 */
function ProgressRow({ view, onPush, onCreate, onOpen }: { view: RepositoryView; onPush: () => void; onCreate: () => void; onOpen: () => void }) {
    const progress = describeProgress(view)
    if (!progress || !view.state) return null
    const { branch, shared, site, word } = view.state
    const inBrowser = view.pr?.how === 'browser'
    const buttons = {
        push: { text: shared ? `Push to ${branch}` : 'Push', title: undefined, onClick: onPush },
        create: { text: `Create ${word}`, title: inBrowser ? `Opens ${site} in your browser` : undefined, onClick: onCreate },
        open: { text: 'Open PR', title: `Opens ${site} in your browser`, onClick: onOpen },
    }
    return (
        <div role="status" className="flex min-h-9 items-center gap-2.5 py-1.5 pr-2 pl-3.5 text-ink-2">
            {view.pushing ? <SpinnerIcon className="size-4 shrink-0 text-ink-3" /> : <BranchIcon className="size-4 shrink-0 text-ink-3" />}
            <span title={progress.text} className="truncate">
                {progress.text}
            </span>
            <span className="-my-0.5 ml-auto flex shrink-0">
                {progress.actions.map((action) => (
                    <button key={action} type="button" title={buttons[action].title} onClick={buttons[action].onClick} className={BUTTON}>
                        {buttons[action].text}
                    </button>
                ))}
            </span>
        </div>
    )
}

/** 没撤销成的原因，redo 是没改回来。都是一个文件也没动 */
function describeProblem({ problem, path = '' }: NonNullable<ChangesItem['problem']>, redo: boolean): string {
    const name = path.slice(path.lastIndexOf('/') + 1)
    switch (problem) {
        case 'changed':
            return redo ? `${name} has changed since it was undone, so nothing was redone.` : `${name} has changed since this turn, so nothing was undone. Undo the later turns first, or ask the bot to do it.`
        case 'notKept':
            return `Agent Home did not keep a copy of ${name}, so nothing was undone.`
        case 'busy':
            return 'A bot is still working here. Wait until it finishes, then try again.'
        case 'failed':
            return `The changes could not be ${redo ? 'redone' : 'undone'}. Check that you can edit the files in this folder, then try again.`
    }
}
