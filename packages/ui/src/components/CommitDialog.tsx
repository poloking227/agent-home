import type { CommitResult, RepositoryRef, RepositoryState, UncommittedFile } from '@agent-home/core'
import { useEffect, useRef, useState } from 'react'
import { commitFiles, stopCommit, writeCommit } from '../bridge'
import { BLOCKED, defaultPicks, isChangedInChat } from '../chat/repositoryView'
import { ChangedFileLine } from './ChangedFileLine'
import { SwitchRow, Tick } from './Checkbox'
import { CommandOutput } from './CommandOutput'
import { Dialog, DialogButton } from './Dialog'
import { ErrorText } from './ErrorText'
import { Field, FIELD } from './Field'
import { SpinnerIcon } from './icons'

type CommitDialogProps = {
    repository: RepositoryRef
    /** 仓库的名字，项目里只有一个仓库时没有 */
    repo?: string
    /** 仓库现在的样子，重新读过会换成新的 */
    state: RepositoryState
    /** 这个会话改过的文件，见 changedInChat */
    changed: ReadonlySet<string>
    agentName: string
    /** 现在的分支已经有的 PR 的编号 */
    pullRequest?: number
    /** 重新读仓库，结果从 state 来。读完才兑现 */
    onRefresh: () => Promise<unknown>
    /** 提交好了。push 是接着推送，branch 是提交到了哪个分支 */
    onCommitted: (push: boolean, branch: string | undefined) => void
    onClose: () => void
}

type Problem = Extract<CommitResult, { ok: false }>['problem'] | 'message'

/** 选文件、写提交信息，然后提交。提交信息和新分支的名字可以空着，由 agent 写 */
export function CommitDialog({ repository, repo, state, changed, agentName, pullRequest, onRefresh, onCommitted, onClose }: CommitDialogProps) {
    const { files, branch, shared } = state
    // 大家共用的分支上，默认新开一个；不在分支上时只能新开
    const [isNew, setIsNew] = useState(branch === undefined || Boolean(shared))
    /** 用户看到的是在哪个分支上。窗口开着的时候在终端里换了的话，要先告诉用户 */
    const [seenBranch, setSeenBranch] = useState(branch)
    const [name, setName] = useState('')
    const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(defaultPicks(state, changed)))
    const [message, setMessage] = useState('')
    const [push, setPush] = useState(false)
    /** 正在做哪一步 */
    const [step, setStep] = useState<'message' | 'commit' | null>(null)
    const [problem, setProblem] = useState<{ problem: Problem; output?: string } | null>(null)
    /** 窗口关掉了，正在做的结果不用再管 */
    const closedRef = useRef(false)
    const messageRef = useRef<HTMLTextAreaElement>(null)
    const site = isNew ? (state.newBranchSite ?? state.site) : state.site
    const isPushing = push && site !== undefined
    // 重新读过以后，有的文件可能已经没有了
    const chosen = files.filter(({ path }) => picked.has(path)).map(({ path }) => path)

    useEffect(() => messageRef.current?.focus(), [])

    useEffect(() => {
        // 正在提交时换了分支是我们自己换的
        if (step !== null || branch === seenBranch) return
        setSeenBranch(branch)
        setIsNew(branch === undefined || Boolean(shared))
        setProblem({ problem: 'changed' })
    }, [branch, step])

    /** Windows 上打不断正在运行的检查，见 core 的 commitFiles */
    const canStop = step !== 'commit' || window.agentHome?.platform !== 'win32'

    function handleClose() {
        if (!canStop) return
        closedRef.current = true
        if (step) void stopCommit(repository).catch((error: unknown) => console.error('[commit] stopping failed:', error))
        onClose()
    }

    async function handleCommit() {
        if (step) return
        setProblem(null)
        let text = message.trim()
        let newBranch = isNew ? name.trim() : undefined
        if (text === '' || newBranch === '') {
            setStep('message')
            try {
                const written = await writeCommit(repository, chosen)
                if (closedRef.current) return
                text ||= written.message
                // 只有空着的才用它起的
                if (newBranch === '') newBranch = written.branch
                // 留在窗口里：没提交成的话可以接着改，也不用再写一遍
                setMessage(text)
                setName(newBranch ?? '')
            } catch (error) {
                if (closedRef.current) return
                console.error('[commit] writing the message failed:', error)
                setStep(null)
                setProblem({ problem: 'message' })
                return
            }
        }
        setStep('commit')
        const result = await commitFiles(repository, { files: chosen, message: text, newBranch, onBranch: seenBranch }).catch((error: unknown): CommitResult => {
            console.error('[commit] committing failed:', error)
            return { ok: false, problem: 'failed' }
        })
        // 停的时候可能刚好提交完了
        if (closedRef.current) return void onRefresh()
        if (result.ok) return onCommitted(isPushing, result.branch)
        // 提交时切走又切回来的话，读到的可能是没提交成的新分支，它已经删掉了。先读完再说，不然会以为用户换了分支
        await onRefresh()
        setStep(null)
        setProblem(result)
    }

    return (
        <Dialog title={repo === undefined ? 'Commit changes' : `Commit changes in ${repo}`} width="max-w-130" onClose={handleClose}>
            {/* 做的时候不能再改：用的是点按钮那一刻的内容。contents 让它不影响布局 */}
            <fieldset disabled={step !== null} className="contents">
                <div className={isNew ? 'grid grid-cols-[1fr_1.4fr] gap-x-3' : ''}>
                    <Field label="Branch">
                        <select value={isNew ? 'new' : 'current'} onChange={(event) => setIsNew(event.target.value === 'new')} className={FIELD}>
                            <option value="new">New branch</option>
                            {branch !== undefined && <option value="current">{branch} (current)</option>}
                        </select>
                    </Field>
                    {isNew && (
                        <Field label="Name">
                            <input value={name} onChange={(event) => setName(event.target.value)} placeholder={`Named by ${agentName} if empty`} className={FIELD} />
                        </Field>
                    )}
                </div>
                {(isNew || shared) && (
                    <p className="mt-2 text-xs wrap-anywhere text-ink-3">
                        {!isNew
                            ? `${branch} is shared. Once this is pushed, everyone who works on ${repo ?? 'this repository'} gets it.`
                            : `Your folder switches to the new branch.${branch === undefined ? '' : ` ${branch} stays as it is.`}`}
                    </p>
                )}
                <div className="mt-4 mb-1.5 flex justify-between text-control text-ink-2">
                    <span>Files</span>
                    <span role="status" className="text-ink-3">
                        {chosen.length} of {files.length}
                    </span>
                </div>
                <FileChoice files={files} changed={changed} picked={picked} repo={repo} onChange={setPicked} />
                <Field label="Message">
                    <textarea ref={messageRef} value={message} onChange={(event) => setMessage(event.target.value)} placeholder={`Leave empty and ${agentName} will write it from the changes`} className={`${FIELD} min-h-15 resize-y`} />
                </Field>
                <SwitchRow checked={isPushing} disabled={site === undefined} onChange={setPush} title={site === undefined ? 'Push' : `Push to ${site}`}>
                    {describePush(isPushing, site, repo, isNew ? undefined : pullRequest)}
                </SwitchRow>
            </fieldset>

            <div role="alert">
                {problem && (
                    <p className="mt-2 text-control text-bad">
                        <ErrorText text={describeProblem(problem.problem, agentName)} />
                    </p>
                )}
                {problem?.output !== undefined && <CommandOutput text={problem.output} />}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
                <span role="status" className="mr-auto text-control text-ink-3">
                    {step && (
                        <span className="flex items-center gap-2">
                            <SpinnerIcon />
                            {step === 'message' ? `${agentName} is writing the message` : 'Committing'}
                        </span>
                    )}
                </span>
                <DialogButton disabled={!canStop} onClick={handleClose}>
                    Cancel
                </DialogButton>
                <DialogButton kind="primary" disabled={step !== null || chosen.length === 0} onClick={() => void handleCommit()}>
                    {isPushing ? 'Commit and push' : 'Commit'}
                </DialogButton>
            </div>
        </Dialog>
    )
}

/** 推不推送，下面的说明 */
function describePush(isPushing: boolean, site: string | undefined, repo: string | undefined, pullRequest: number | undefined): string {
    if (site === undefined) return 'This repository has no remote, so the commit stays on this computer.'
    if (!isPushing) return 'The commit stays on this computer. You can push it later.'
    if (pullRequest !== undefined) return `This also updates pull request #${pullRequest}.`
    return `People who can open ${repo ?? 'the repository'} on ${site} will see it.`
}

/** 没提交成的原因，都是什么也没有提交 */
function describeProblem(problem: Problem, agentName: string): string {
    switch (problem) {
        case 'message':
            return `${agentName} could not write the message. Write one yourself, or try again.`
        case 'hook':
            return 'A check in this repository failed, so nothing was committed. Fix it or ask the bot to, then commit again.'
        case 'name':
            return 'Git does not know your name yet. Run `git config --global user.name "Your Name"` and `git config --global user.email you@example.com` in a terminal, then try again.'
        case 'taken':
            return 'There is already a branch with this name. Choose another one.'
        case 'badName':
            return 'This name cannot be used for a branch. Choose another one.'
        case 'changed':
            return 'Something changed while this window was open, so nothing was committed. Check the branch and the files, then commit again.'
        case 'busy':
        case 'merging':
            return BLOCKED[problem]
        case 'stopped':
            return 'The commit was stopped, so nothing was committed.'
        case 'failed':
            return 'Git could not commit these files, so nothing was committed.'
    }
}

type FileChoiceProps = {
    files: UncommittedFile[]
    changed: ReadonlySet<string>
    picked: ReadonlySet<string>
    repo?: string
    onChange: (picked: ReadonlySet<string>) => void
}

/** 没提交的文件，这个会话改过的在前面。只有这个会话改过的话，不分组 */
function FileChoice({ files, changed, picked, repo, onChange }: FileChoiceProps) {
    const own = files.filter((file) => isChangedInChat(file, changed))
    const others = files.filter((file) => !isChangedInChat(file, changed))
    const isAll = (list: UncommittedFile[]): boolean => list.every(({ path }) => picked.has(path))

    /** 全都勾着的话全去掉，不然全勾上 */
    function toggle(list: UncommittedFile[]) {
        const next = new Set(picked)
        const remove = isAll(list)
        for (const { path } of list) remove ? next.delete(path) : next.add(path)
        onChange(next)
    }

    const row = 'flex w-full items-center gap-2.5 px-3.5 py-1.5 text-left transition-colors duration-150 enabled:hover:bg-hover focus-visible:rounded-xl focus-visible:-outline-offset-2'
    const group = (list: UncommittedFile[], title?: string) => {
        // 可能写着密钥的不跟着一起勾上，要的话单独点它
        const together = list.filter((file) => !file.secret)
        const checked = together.length > 0 && isAll(together)
        return list.length > 0 && (
            <>
                {title !== undefined && (
                    <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked || (list.some(({ path }) => picked.has(path)) && 'mixed')}
                        disabled={together.length === 0}
                        onClick={() => toggle(together)}
                        className={`${row} min-h-8 bg-card text-xs text-ink-2`}
                    >
                        <Tick checked={checked} />
                        {title}
                    </button>
                )}
                {list.map((file) => (
                    <button key={file.path} type="button" role="checkbox" aria-checked={picked.has(file.path)} onClick={() => toggle([file])} className={`${row} group min-h-9 text-control text-ink-3`}>
                        <Tick checked={picked.has(file.path)} />
                        <ChangedFileLine file={file}>{file.secret && <span className="shrink-0 text-xs text-bad">May contain secrets</span>}</ChangedFileLine>
                    </button>
                ))}
            </>
        )
    }
    // 文件多时在框里滚动，下面的按钮才不会被挤出去
    return (
        <div className="max-h-50 overflow-y-auto rounded-xl border border-line *:border-line *:not-first:border-t">
            {group(own, others.length > 0 ? 'Changed in this chat' : undefined)}
            {group(others, `Other changes in ${repo ?? 'this repository'}`)}
        </div>
    )
}
