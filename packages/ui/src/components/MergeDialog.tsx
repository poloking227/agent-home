import type { MergeDraft, MergeMethod, MergeResult, PullRequestInfo } from '@agent-home/core'
import { useState } from 'react'
import { readLastMethod, saveLastMethod } from '../lastMerge'
import { blockOf, currentFailure, describeBlock, describeFailure, findRisks, METHODS, type MergeFailure, type MergeProgress } from '../pulls/pullRequestMerge'
import { count, formatReadAt } from '../pulls/pullRequestView'
import { SwitchRow } from './Checkbox'
import { CommandOutput } from './CommandOutput'
import { Dialog, DialogButton } from './Dialog'
import { Field, FIELD } from './Field'
import { SpinnerIcon } from './icons'

type MergeDialogProps = {
    /** 会跟着更新 */
    pr: PullRequestInfo
    progress: MergeProgress
    /** 现在读不到新的，看到的可能是以前的 */
    old: boolean
    /** 这台电脑上合并时带不进去的改动 */
    left: string[]
    onMerge: (draft: MergeDraft) => Promise<MergeResult>
    onClose: () => void
}

/** 合并前的确认。只合打开窗口时看到的那一版、合到那时看到的分支：期间变了，先写出来给用户看 */
export function MergeDialog({ pr, progress, old, left, onMerge, onClose }: MergeDialogProps) {
    const { key, number, title, by, branch, into, repository, merge, lasting, fork } = pr
    const methods = merge?.methods ?? []
    const [chosen, setChosen] = useState<MergeMethod>(() => readLastMethod(repository, methods))
    // 窗口开着的时候，仓库可能改成了不允许选的那种
    const method = methods.includes(chosen) ? chosen : (methods[0] ?? chosen)
    // 别人的分支不替他勾上
    const [drop, setDrop] = useState(by === undefined)
    const [seen, setSeen] = useState({ head: pr.head, into })
    const failure = currentFailure(progress, pr)
    const problem = failure?.problem
    // 正在再问一次的时候也算，按钮上的字不能变来变去
    const isUnsure = problem === 'unsure' || progress.doing === 'check'
    const isBusy = progress.doing !== undefined
    const block = blockOf(pr)
    const canMerge = !old && !block && merge !== undefined
    const canDrop = !fork && !lasting && !merge?.autoDelete
    const risks = findRisks(pr)

    async function submit() {
        if (isUnsure) return void (progress.draft && (await onMerge({ ...progress.draft, check: true })))
        // 变了的已经写出来了，再点就是认可了新的
        const next = { head: problem === 'moved' ? pr.head : seen.head, into: problem === 'retargeted' ? into : seen.into }
        if (next.head === undefined) return
        setSeen(next)
        const result = await onMerge({ key, head: next.head, into: next.into, method, deleteBranch: canDrop && drop })
        if (result.ok) saveLastMethod(repository, method)
    }

    return (
        <Dialog title={`Merge pull request #${number}`} width="max-w-130" onClose={onClose}>
            <p className="mt-1.5 wrap-anywhere">{title}</p>
            <p className="text-control wrap-anywhere text-ink-2">
                {count(merge?.commits ?? 0, 'commit')} from {branch} into {into} in {repository.slice(repository.lastIndexOf('/') + 1)}, opened by {by ?? 'you'}.
            </p>
            {methods.length > 1 && (
                <>
                    <Field label="How to merge">
                        <select value={method} disabled={isBusy} onChange={(event) => setChosen(event.target.value as MergeMethod)} className={FIELD}>
                            {methods.map((item) => (
                                <option key={item} value={item}>
                                    {METHODS[item].option}
                                </option>
                            ))}
                        </select>
                    </Field>
                    <p className="mt-2 text-xs wrap-anywhere text-ink-3">{METHODS[method].about(pr)}</p>
                </>
            )}
            {canDrop ? (
                <SwitchRow checked={drop} disabled={isBusy} onChange={setDrop} title={`Delete ${branch} on GitHub`}>
                    {drop ? `Everything in it will be in ${into}.` : 'The branch stays on GitHub.'}
                </SwitchRow>
            ) : (
                !fork && <p className="mt-2 text-xs wrap-anywhere text-ink-3">{merge?.autoDelete ? `GitHub deletes ${branch} afterwards. This repository is set up that way.` : `${branch} stays on GitHub, because ${KEPT[lasting ?? 'shared']}.`}</p>
            )}
            {left.map((text) => (
                <p key={text} className="mt-2 text-control wrap-anywhere text-ink-2">
                    {text}
                </p>
            ))}
            {failure && !isBusy && <Failure failure={failure} pr={pr} />}
            {/* 窗口开着的时候变成不能合了的，写明为什么，不然只看得到一个灰的按钮 */}
            {!canMerge && !isBusy && !isUnsure && problem !== 'blocked' && (
                <p role="status" className="mt-2 text-control wrap-anywhere text-bad">
                    {old ? 'GitHub could not be reached, so this may be out of date.' : block ? `It cannot be merged now. ${describeBlock(block, pr).text}.` : 'Asking GitHub whether it can be merged.'}
                </p>
            )}
            {/* GitHub 刚说了不合的，不能又写它让合 */}
            {risks.length > 0 && canMerge && !isUnsure && (
                <p className="mt-2 text-control wrap-anywhere text-bad">
                    {risks.map(({ text }) => text).join(' ')}
                    {problem !== 'refused' && ' GitHub still lets you merge.'}
                </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
                {isBusy && (
                    <span role="status" className="mr-auto flex items-center gap-2 text-control text-ink-3">
                        <SpinnerIcon />
                        {progress.doing === 'check' ? 'Checking' : 'Merging'}
                    </span>
                )}
                {/* 已经发给 GitHub 了，停不下来 */}
                <DialogButton onClick={onClose}>{isBusy || isUnsure ? 'Close' : 'Cancel'}</DialogButton>
                <DialogButton kind="primary" disabled={isBusy || (!isUnsure && !canMerge)} onClick={() => void submit()}>
                    {isUnsure ? 'Check again' : METHODS[method].button}
                </DialogButton>
            </div>
        </Dialog>
    )
}

/** 为什么留着 GitHub 上的分支 */
const KEPT: Record<NonNullable<PullRequestInfo['lasting']>, string> = {
    used: 'other pull requests are merged into it',
    open: 'another open pull request comes from it',
    shared: 'it is a shared branch',
}

function Failure({ failure, pr }: { failure: MergeFailure; pr: PullRequestInfo }) {
    return (
        <>
            <p role="alert" className="mt-2 text-control wrap-anywhere text-bad">
                {describeFailure(failure, pr)}
            </p>
            {failure.problem === 'refused' && <CommandOutput text={failure.output} />}
            {failure.problem === 'moved' && (
                <div className="mt-2 max-h-30 overflow-y-auto rounded-xl border border-line *:border-line *:not-first:border-t">
                    {failure.commits.map(({ subject, who, at }, index) => (
                        <a
                            key={index}
                            href={`${pr.url}/commits`}
                            target="_blank"
                            rel="noreferrer"
                            title="Opens GitHub in your browser"
                            className="flex min-h-9 items-center gap-2.5 px-3.5 py-1.5 text-control transition-colors duration-150 hover:bg-hover focus-visible:rounded-xl focus-visible:-outline-offset-2"
                        >
                            <span className="truncate">{subject}</span>
                            <span className="ml-auto shrink-0 text-xs text-ink-3">
                                {who}, {formatReadAt(at)}
                            </span>
                        </a>
                    ))}
                </div>
            )}
        </>
    )
}
