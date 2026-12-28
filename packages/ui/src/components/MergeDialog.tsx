import type { MergeDraft, MergeMethod, PullRequestInfo } from '@agent-home/core'
import { useState } from 'react'
import { readLastMethod, saveLastMethod } from '../lastMerge'
import { blockOf, currentFailure, describeFailure, findRisks, METHODS, type MergeFailure, type MergeProgress } from '../pulls/pullRequestMerge'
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
    /** 这台电脑上合并时带不进去的改动 */
    left: string[]
    /** 返回合好了没有 */
    onMerge: (draft: MergeDraft) => Promise<boolean>
    /** 不知道合了没有，再问一次 */
    onCheck: () => Promise<void>
    onClose: () => void
}

/** 合并前的确认。只合打开窗口时看到的那一版：期间有人推了新的，先列出来给用户看 */
export function MergeDialog({ pr, progress, left, onMerge, onCheck, onClose }: MergeDialogProps) {
    const { key, number, title, by, branch, into, repository, merge, lasting, fork } = pr
    const methods = merge?.methods ?? []
    const [chosen, setChosen] = useState<MergeMethod>(() => readLastMethod(repository, methods))
    // 窗口开着的时候，仓库可能改成了不允许选的那种
    const method = methods.includes(chosen) ? chosen : (methods[0] ?? chosen)
    // 别人的分支不替他勾上
    const [drop, setDrop] = useState(by === undefined)
    const [seen, setSeen] = useState(pr.head)
    const [checking, setChecking] = useState(false)
    const failure = currentFailure(progress, pr)
    const isMoved = failure?.problem === 'moved'
    const isUnsure = failure?.problem === 'unsure'
    const isBusy = progress.merging === true || checking
    const canDrop = !fork && !lasting && !merge?.autoDelete
    const risks = findRisks(pr)

    async function submit() {
        if (isUnsure) {
            setChecking(true)
            await onCheck()
            return setChecking(false)
        }
        // 新的提交已经列出来了，再点就是合新的这一版
        const head = isMoved ? pr.head : seen
        if (head === undefined) return
        setSeen(head)
        if (await onMerge({ key, head, method, deleteBranch: canDrop && drop })) saveLastMethod(repository, method)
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
                !fork && <p className="mt-2 text-xs wrap-anywhere text-ink-3">{merge?.autoDelete ? `GitHub deletes ${branch} afterwards. This repository is set up that way.` : lasting === 'used' ? `${branch} stays on GitHub, because other pull requests are merged into it.` : `${branch} stays on GitHub, because it is a shared branch.`}</p>
            )}
            {left.map((text) => (
                <p key={text} className="mt-2 text-control wrap-anywhere text-ink-2">
                    {text}
                </p>
            ))}
            {failure && !isBusy && <Failure failure={failure} pr={pr} />}
            {/* GitHub 刚说了不合，不能又写它让合 */}
            {risks.length > 0 && (!failure || isMoved || failure.problem === 'offline') && <p className="mt-2 text-control wrap-anywhere text-bad">{risks.map(({ text }) => text).join(' ')} GitHub still lets you merge.</p>}
            <div className="mt-5 flex justify-end gap-2">
                {isBusy && (
                    <span role="status" className="mr-auto flex items-center gap-2 text-control text-ink-3">
                        <SpinnerIcon />
                        {checking ? 'Checking' : 'Merging'}
                    </span>
                )}
                {/* 已经发给 GitHub 了，停不下来 */}
                <DialogButton onClick={onClose}>{isBusy || isUnsure ? 'Close' : 'Cancel'}</DialogButton>
                <DialogButton kind="primary" disabled={isBusy || (!isUnsure && blockOf(pr) !== undefined)} onClick={() => void submit()}>
                    {isUnsure ? 'Check again' : METHODS[method].button}
                </DialogButton>
            </div>
        </Dialog>
    )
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
