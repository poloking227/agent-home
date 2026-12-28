import type { DeletedDoc, DiffLine, DocHistory as History, DocRef, DocVersion, SaveDocResult } from '@agent-home/core'
import { useEffect, useId, useRef, useState } from 'react'
import { deleteDocForever, diffDoc, listDocs, onBotSaved, readDocHistory, restoreDoc } from '../bridge'
import type { DocDrafts } from '../docs/docDraft'
import { isSameDoc, refOf } from '../docs/docRef'
import { compareOptions, describeAuthor, describeSame, describeVersion, explainDeleted, formatVersionTime } from '../docs/docVersion'
import { DeleteDialog } from './DeleteDialog'
import { DiffView } from './DiffView'
import { DocHeader } from './DocHeader'
import { EmptyState } from './EmptyState'
import { ChevronRightIcon } from './icons'

type DocHistoryProps = {
    projectId: string
    /** 主文件夹的名字，团队的文档在它里面 */
    repo: string
    /** 是哪一篇，标题是现在的，删掉的是最后一版的 */
    doc: DocRef
    /** 删掉的那一篇，Deleted docs 里已经读到了。没有就是还在的，打开时再读 */
    deleted?: DeletedDoc
    /** 一打开就展开第几版，从聊天里点过来时有 */
    openVersion?: number
    /** 项目里没保存的文档，用来等刚点的 Save 存好 */
    drafts: DocDrafts
    /** 点了左上角的 Docs */
    onBack: () => void
    /** 点了左上角的上一级：还在的是看这一篇的页面，删掉的是 Deleted docs */
    onUp: () => void
    /** 恢复好了，doc 是恢复以后的 */
    onRestored: (doc: DocRef) => void
    /** 彻底删除了。还在的不能彻底删除，不用给 */
    onDeletedForever?: () => void
}

const BUTTON = 'min-h-8 rounded-lg border border-line px-3.5 text-control transition-colors duration-150 hover:bg-hover'
/** 点开一行以后的说明和报错，左边和上面的名字对齐 */
const NOTE = 'pr-3.5 pb-3 pl-9 text-control'

/** 一篇文档的历史，每次修改一行，最新的在前。删掉的文档也是这个页面，多了找回和彻底删除 */
export function DocHistory({ projectId, repo, doc, deleted, openVersion, drafts, onBack, onUp, onRestored, onDeletedForever }: DocHistoryProps) {
    /** null 表示还没读完，通常只有几毫秒，这时只有顶栏 */
    const [history, setHistory] = useState<History | null>(deleted ?? null)
    /** 从看的页面点进来，但是文件刚在 App 外面被删了。也算删掉的，否则最后一版没有办法找回 */
    const [missing, setMissing] = useState(false)
    const [loadFailed, setLoadFailed] = useState(false)
    /** 每加一就重新读一次 */
    const [attempt, setAttempt] = useState(0)
    /** 正在恢复，这时再点哪个 Restore 都不算。不把按钮变成不能点的：那样焦点会丢，没恢复成的话要从头再切过来 */
    const restoringRef = useRef(false)
    /** 右上角的 Restore 没成功的原因。某一版里的写在那一版下面，见 VersionDetails */
    const [problem, setProblem] = useState<string>()
    /** 正在问要不要彻底删除 */
    const [asking, setAsking] = useState(false)

    // 开发模式下 React 会故意执行两遍，ignore 让第一遍的结果作废。再读一次、换到别的页面时也靠它
    useEffect(() => {
        if (deleted) return
        let ignore = false
        void load(() => !ignore)
        return () => {
            ignore = true
        }
    }, [attempt])

    // 开着的时候 bot 又改了
    useEffect(() => onBotSaved('doc_saved', () => setAttempt((count) => count + 1)), [])

    /** 每次打开都重新读：文件可能在别处被改过，那也算一个版本 */
    async function load(isCurrent: () => boolean) {
        let isMissing = false
        try {
            // 可能刚点了 Save 就过来了，先等它存好
            await drafts.saving
            const { items, sharedFailed } = await listDocs(projectId)
            // 团队的整个没读出来时，不能说是没有了
            isMissing = !(doc.shared && sharedFailed) && !items.some((item) => isSameDoc(item, doc))
            const loaded = await readDocHistory(projectId, doc)
            if (!isCurrent()) return
            setHistory(loaded)
            setMissing(isMissing)
            setLoadFailed(false)
        } catch (error) {
            console.error('[docs] loading the history failed:', error)
            if (!isCurrent()) return
            // App 一次也没有读到过它，就在外面被删掉了，所以也没有历史。没有什么可看的，回到列表
            if (isMissing) onBack()
            else setLoadFailed(true)
        }
    }

    /** 恢复到第 number 版，删掉的也这样找回。成功以后就离开这个页面了；没成功时返回原因，由点的那个地方显示 */
    async function restore(number: number): Promise<string | undefined> {
        if (!history || restoringRef.current) return undefined
        restoringRef.current = true
        const result = await restoreDoc(projectId, history.id, number).catch((error: unknown): SaveDocResult => {
            console.error('[docs] restoring failed:', error)
            return { ok: false, error: 'This version could not be restored. Try again.' }
        })
        restoringRef.current = false
        if (!result.ok) return result.error
        onRestored(refOf(result.doc))
        return undefined
    }

    /** 点了右上角的 Restore，找回最后一版 */
    async function restoreLast() {
        const last = history?.versions[0]
        if (!last) return
        setProblem(undefined)
        setProblem(await restore(last.number))
    }

    /** 已经没有文件的那一篇，不管是在哪里删的 */
    const gone: DeletedDoc | null = deleted ?? (missing && history ? { ...history, shared: doc.shared } : null)
    const restoreButton = (
        <button type="button" onClick={() => void restoreLast()} className={BUTTON}>
            Restore
        </button>
    )
    return (
        <main className="flex min-w-0 flex-1 flex-col">
            {deleted ? (
                <DocHeader title={doc.title} parent={{ title: 'Deleted docs', onOpen: onUp }} onBack={onBack}>
                    <button type="button" onClick={() => setAsking(true)} className={`${BUTTON} text-bad`}>
                        Delete forever
                    </button>
                    {restoreButton}
                </DocHeader>
            ) : (
                <DocHeader title="History" parent={{ title: doc.title, shrinks: true, onOpen: onUp }} onBack={onBack}>
                    {missing && restoreButton}
                </DocHeader>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {loadFailed ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="The history could not be loaded" action="Try again" onAction={() => setAttempt((count) => count + 1)}>
                            It is still on this computer. Check that you can open the .agent-home folder in your home folder.
                        </EmptyState>
                    </div>
                ) : (
                    history && (
                        <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                            <div>
                                <p className="text-ink-2">
                                    {gone
                                        ? explainDeleted(gone, repo)
                                        : 'Every save by you or a bot is kept here, and so are changes made outside Agent Home. Open one to see what changed.'}
                                </p>
                                {problem && (
                                    <p role="alert" className="mt-2 text-control text-bad">
                                        {problem}
                                    </p>
                                )}
                            </div>
                            <div className="overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t">
                                {history.versions.map((version) => (
                                    <VersionRow
                                        key={version.number}
                                        projectId={projectId}
                                        history={history}
                                        version={version}
                                        initiallyOpen={version.number === openVersion}
                                        latestName={gone ? 'Last version' : 'Current version'}
                                        onRestore={restore}
                                    />
                                ))}
                            </div>
                        </div>
                    )
                )}
            </div>
            {asking && deleted && (
                <DeleteDialog
                    kind="doc"
                    action="Delete forever"
                    title={`Delete “${doc.title}” forever?`}
                    problem="The doc could not be deleted. Try again, or check whether it is back in your docs."
                    onDelete={() => deleteDocForever(projectId, deleted.id)}
                    onDeleted={() => onDeletedForever?.()}
                    onClose={() => setAsking(false)}
                >
                    {deleted.shared
                        ? `This removes its whole history from this computer. It cannot be undone. ${repo} is not changed.`
                        : 'This removes the doc and its whole history from this computer. It cannot be undone.'}
                </DeleteDialog>
            )}
        </main>
    )
}

type VersionProps = {
    projectId: string
    history: History
    version: DocVersion
    /** 最新的一版叫什么，删掉的文档没有“现在” */
    latestName: string
    /** 恢复到第 number 版，没成功时返回原因 */
    onRestore: (number: number) => Promise<string | undefined>
}

/** 历史里的一次修改：谁改的、改了什么、加减几行、什么时候。点一行就在下面展开，可以同时展开几行 */
function VersionRow({ initiallyOpen, ...props }: VersionProps & { initiallyOpen: boolean }) {
    const { version, history } = props
    const [open, setOpen] = useState(initiallyOpen)
    const what = describeVersion(version, history.versions)
    return (
        <div>
            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-hover focus-visible:rounded-xl focus-visible:-outline-offset-2"
            >
                <ChevronRightIcon className={`size-3.5 shrink-0 text-ink-3 ${open ? 'rotate-90' : ''}`} />
                <span className="max-w-1/3 shrink-0 truncate">{describeAuthor(version)}</span>
                <span title={what || undefined} className="min-w-0 truncate text-ink-3">
                    {what}
                </span>
                {/* 没有数字时也要有这一格，后面的时间才会靠右 */}
                <span className="ml-auto flex shrink-0 gap-1.5 text-xs tabular-nums">
                    {!!version.lines?.added && <span className="text-ok">+{version.lines.added}</span>}
                    {!!version.lines?.removed && <span className="text-bad">−{version.lines.removed}</span>}
                </span>
                <span className="min-w-35 shrink-0 text-right text-xs text-ink-3">{formatVersionTime(version, history.versions)}</span>
            </button>
            {open && <VersionDetails {...props} />}
        </div>
    )
}

/** 展开以后的部分：和哪一版比、恢复，以及改了什么。收起来就去掉，下次展开从头开始 */
function VersionDetails({ projectId, history, version, latestName, onRestore }: VersionProps) {
    /** 正在和第几版比，0 是和空白比 */
    const [base, setBase] = useState(version.number - 1)
    /** 比较的结果，以及是和第几版比出来的。换一版来比时，新的结果回来之前先留着，免得闪一下 */
    const [result, setResult] = useState<{ base: number; lines: DiffLine[] | null | 'failed' }>()
    /** 每加一就重新比一次 */
    const [attempt, setAttempt] = useState(0)
    /** 没恢复成的原因 */
    const [problem, setProblem] = useState<string>()
    const selectId = useId()

    /** 两版各是什么时候存的。开着的时候，bot 在同一轮里又改了其中一版的话，时间会变，要重新比 */
    const savedAt = `${history.versions.find(({ number }) => number === base)?.savedAt} ${version.savedAt}`

    // 等的时候可能又换了一版来比，或者收起来了，ignore 让晚到的旧结果作废
    useEffect(() => {
        let ignore = false
        void diffDoc(projectId, history.id, base, version.number)
            .catch((error: unknown) => {
                console.error('[docs] comparing versions failed:', error)
                return 'failed' as const
            })
            .then((lines) => {
                if (!ignore) setResult({ base, lines })
            })
        return () => {
            ignore = true
        }
    }, [base, attempt, savedAt])

    async function restore() {
        setProblem(undefined)
        setProblem(await onRestore(version.number))
    }

    return (
        <>
            {/* 只有一个版本时，没有别的可以比，也不用恢复 */}
            {history.versions.length > 1 && (
                <div className="flex items-center gap-2 pt-0.5 pr-3.5 pb-3 pl-9 text-control text-ink-2">
                    <label htmlFor={selectId} className="shrink-0">
                        Compare with
                    </label>
                    <select
                        id={selectId}
                        value={base}
                        onChange={(event) => {
                            setBase(Number(event.target.value))
                            setProblem(undefined)
                        }}
                        className="h-8 min-w-0 rounded-lg border border-line bg-page px-2 text-control text-ink outline-none focus:border-ink/45"
                    >
                        {compareOptions(version, history.versions, latestName).map(({ number, label }) => (
                            <option key={number} value={number}>
                                {label}
                            </option>
                        ))}
                    </select>
                    {version.number === history.versions[0]?.number ? (
                        <span className="ml-auto shrink-0 text-ink-3">{latestName}</span>
                    ) : (
                        <button type="button" onClick={() => void restore()} className={`ml-auto shrink-0 ${BUTTON}`}>
                            Restore this version
                        </button>
                    )}
                </div>
            )}
            {problem && (
                <p role="alert" className={`${NOTE} text-bad`}>
                    {problem}
                </p>
            )}
            {result && <Comparison {...result} history={history} version={version} onRetry={() => setAttempt((count) => count + 1)} />}
        </>
    )
}

type ComparisonProps = {
    /** 和第几版比出来的 */
    base: number
    /** null 是有一版不是文字，比不了；failed 是读不出来 */
    lines: DiffLine[] | null | 'failed'
    history: History
    version: DocVersion
    onRetry: () => void
}

/** 比较的结果，没有加减的行，或者比不出来时是一句话 */
function Comparison({ base, lines, history, version, onRetry }: ComparisonProps) {
    // 和空白比时只有这一版；和别的版本比时，说不准有问题的是哪一版
    const alone = base === 0
    if (lines === 'failed') {
        return (
            <p role="alert" className={`${NOTE} text-bad`}>
                {alone ? 'This version could not be loaded.' : 'One of these two versions could not be loaded.'}{' '}
                <button type="button" onClick={onRetry} className="rounded-md px-2 py-1 text-xs text-ink-2 hover:bg-hover">
                    Try again
                </button>
            </p>
        )
    }
    if (lines === null) {
        // \u2011 是不换行的连字符，免得 UTF-8 从中间断开
        return (
            <p className={`${NOTE} text-ink-3`}>
                {alone ? 'This version is not UTF\u20118 text, so it cannot be shown.' : 'One of these two versions is not UTF\u20118 text, so they cannot be compared.'}
            </p>
        )
    }

    const sameTitle = history.versions.find(({ number }) => number === base)?.title === version.title
    const same = describeSame(lines, sameTitle)
    if (same) return <p className={`${NOTE} text-ink-3`}>{same}</p>
    return (
        <div className="border-t border-line">
            <DiffView key={base} lines={lines} />
        </div>
    )
}
