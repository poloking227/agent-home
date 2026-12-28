import type { PullRequest, PullRequestBase, PullRequestResult, RepositoryRef, RepositoryState } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { comparePullRequest, createPullRequest, stopCommit, writePullRequest } from '../bridge'
import { countCommits, describePushProblem } from '../chat/repositoryView'
import { readLastBase, saveLastBase } from '../lastBase'
import { SwitchRow } from './Checkbox'
import { CommandOutput } from './CommandOutput'
import { Dialog, DialogButton } from './Dialog'
import { ErrorText } from './ErrorText'
import { Field, FIELD } from './Field'
import { SpinnerIcon } from './icons'

type PullRequestDialogProps = {
    repository: RepositoryRef
    /** 仓库现在的样子 */
    state: RepositoryState
    /** 要开 PR 的分支 */
    branch: string
    /** 这个会话改过、还没提交的有几个文件，它们不会在 PR 里 */
    uncommitted: number
    agentName: string
    /** 重新读仓库，结果从 state 来 */
    onRefresh: () => void
    onCreated: (pr: PullRequest) => void
    /** 只是关掉。这期间可能已经推送过了，要重新读一遍 */
    onClose: () => void
}

/** 在 App 里开 PR，只有 GitHub 的仓库用。标题和说明可以空着，由 agent 写 */
export function PullRequestDialog({ repository, state, branch, uncommitted, agentName, onRefresh, onCreated, onClose }: PullRequestDialogProps) {
    const { site = '', ahead } = state
    /** 和要合并到的分支比出来的。还没比完时是 null */
    const [base, setBase] = useState<PullRequestBase | null>(null)
    const [into, setInto] = useState<string | undefined>(() => readLastBase(repository.folder))
    const [title, setTitle] = useState('')
    const [body, setBody] = useState('')
    const [draft, setDraft] = useState(false)
    const [step, setStep] = useState<'text' | 'create' | null>(null)
    const [problem, setProblem] = useState<{ text: string; output?: string } | null>(null)
    const closedRef = useRef(false)
    /** 换了分支，还没比出来。这时不能开，否则会开到原来选的那个 */
    const [comparing, setComparing] = useState(true)
    const isEmpty = base !== null && base.commits === 0

    useEffect(() => {
        let ignore = false
        setProblem(null)
        setComparing(true)
        comparePullRequest(repository, into).then(
            (result) => {
                if (ignore) return
                setBase(result)
                setComparing(false)
            },
            (error: unknown) => {
                console.error('[pull-request] comparing the branches failed:', error)
                if (!ignore) setProblem({ text: 'The branches could not be compared. Close this window, then try again.' })
            },
        )
        return () => {
            ignore = true
        }
    }, [into])

    function handleClose() {
        closedRef.current = true
        if (step === 'text') void stopCommit(repository).catch((error: unknown) => console.error('[pull-request] stopping failed:', error))
        onClose()
    }

    async function handleCreate() {
        if (step || comparing || !base) return
        setProblem(null)
        const next = { branch, into: base.into, title: title.trim(), body: body.trim(), draft }
        if (next.title === '' || next.body === '') {
            setStep('text')
            try {
                const written = await writePullRequest(repository, next.into)
                if (closedRef.current) return
                next.title ||= written.title
                next.body ||= written.body
                // 留在窗口里：没开成的话不用再写一遍
                setTitle(next.title)
                setBody(next.body)
            } catch (error) {
                if (closedRef.current) return
                console.error('[pull-request] writing the description failed:', error)
                setStep(null)
                setProblem({ text: `${agentName} could not write the description. Write it yourself, or try again.` })
                return
            }
        }
        setStep('create')
        const result = await createPullRequest(repository, next).catch((error: unknown): PullRequestResult => {
            console.error('[pull-request] creating failed:', error)
            return { ok: false, error: 'The pull request could not be created. Try again.' }
        })
        if (result.ok) {
            saveLastBase(repository.folder, next.into)
            if (!closedRef.current) return onCreated(result.pr)
        }
        // 没开成的可能已经推送过了。窗口已经关了的，这时可能又打开了别的，只更新卡片
        onRefresh()
        if (closedRef.current || result.ok) return
        setStep(null)
        setProblem('push' in result ? { text: describePushProblem(result.push, state), output: result.push.output } : { text: result.error })
    }

    return (
        <Dialog title="Create pull request" width="max-w-130" onClose={handleClose}>
            {/* 比完以前先占着位置，不然窗口会跳一下 */}
            <p className="mt-1.5 min-h-5 wrap-anywhere text-ink-2">
                {base &&
                    !comparing &&
                    (isEmpty
                        ? `${branch} has no commits that ${base.into} does not have.`
                        : `${branch} has ${countCommits(base.commits)} with ${base.files === 1 ? '1 changed file' : `${base.files} changed files`} that ${base.into} does not have.`)}
            </p>
            <fieldset disabled={step !== null} className="contents">
                <Field label="Merge into">
                    <select value={(comparing ? into : undefined) ?? base?.into ?? ''} disabled={!base} onChange={(event) => setInto(event.target.value)} className={FIELD}>
                        {base?.branches.map((name) => (
                            <option key={name} value={name}>
                                {name}
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label="Title">
                    <input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder={`Leave empty and ${agentName} will write it`} className={FIELD} />
                </Field>
                <Field label="Description">
                    <textarea value={body} onChange={(event) => setBody(event.target.value)} placeholder={`Leave empty and ${agentName} will write it from the commits`} className={`${FIELD} min-h-24 resize-y`} />
                </Field>
                <SwitchRow checked={draft} onChange={setDraft} title="Create as a draft">
                    {draft ? 'No one is asked to review it until you mark it as ready.' : 'It is ready for review as soon as it is created.'}
                </SwitchRow>
            </fieldset>
            {(ahead > 0 || uncommitted > 0) && (
                <p className="mt-2 text-xs text-ink-3">
                    {ahead > 0 && `Pushes ${countCommits(ahead)} to ${site} first. `}
                    {uncommitted === 1 && '1 file changed in this chat is not committed, so it is not included.'}
                    {uncommitted > 1 && `${uncommitted} files changed in this chat are not committed, so they are not included.`}
                </p>
            )}
            <div role="alert">
                {problem && (
                    <p className="mt-2 text-control text-bad">
                        <ErrorText text={problem.text} />
                    </p>
                )}
                {problem?.output !== undefined && <CommandOutput text={problem.output} />}
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
                <span role="status" className="mr-auto text-control text-ink-3">
                    {step && (
                        <span className="flex items-center gap-2">
                            <SpinnerIcon />
                            {step === 'text' ? `${agentName} is writing the description` : 'Creating'}
                        </span>
                    )}
                </span>
                {/* 开到一半停不下来，可能已经开好了，所以不写 Cancel。关掉以后结果写在卡片上 */}
                <DialogButton onClick={handleClose}>{step === 'create' ? 'Close' : 'Cancel'}</DialogButton>
                <DialogButton kind="primary" disabled={step !== null || comparing || !base || isEmpty} onClick={() => void handleCreate()}>
                    {draft ? 'Create draft' : 'Create pull request'}
                </DialogButton>
            </div>
        </Dialog>
    )
}
