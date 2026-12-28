import type { RepositoryState } from '@agent-home/core'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatItem } from '../src/chat/chatState.ts'
import { canCommit, changedInChat, defaultPicks, describeProgress, describePushProblem, needsPullRequest, readAgain, type RepositoryView } from '../src/chat/repositoryView.ts'

const WEB = '/code/web'
const changes = (id: string, folder: string, files: { path: string; from?: string }[], undone?: true): ChatItem => ({ kind: 'changes', id, change: { folder, files }, ...(undone && { undone }) })
const state = (more: Partial<RepositoryState> = {}): RepositoryState => ({ branch: 'louder', files: [], ahead: 0, site: 'GitHub', word: 'PR', ...more })

test('only files this chat changed are chosen, and never ones that may hold secrets', () => {
    const items = [
        changes('1', WEB, [{ path: 'a.ts' }, { path: 'new.ts', from: 'old.ts' }]),
        changes('2', '/code/api', [{ path: 'api.ts' }]),
        changes('3', WEB, [{ path: 'undone.ts' }, { path: 'a.ts' }], true),
        changes('4', WEB, [{ path: '.env' }]),
    ]
    const changed = changedInChat(items, WEB)
    assert.deepEqual([...changed].sort(), ['.env', 'a.ts', 'new.ts', 'old.ts'])
    const files = [{ path: '.env', secret: true as const }, { path: 'a.ts' }, { path: 'mine.txt' }, { path: 'newer.ts', from: 'old.ts' }]
    assert.deepEqual(defaultPicks(state({ files }), changed), ['a.ts', 'newer.ts'])
    assert.equal(canCommit({ state: state({ files }) }, changed), true)
    // 只剩别的没提交的，不催着提交
    assert.equal(canCommit({ state: state({ files: [{ path: 'mine.txt' }] }) }, changed), false)
    assert.equal(canCommit({}, changed), false)
})

test('the last line of the card says how far it got and what comes next', () => {
    const pr = { number: 42, into: 'main' }
    const app = { how: 'app' as const }
    const cases: [string, RepositoryView, ReturnType<typeof describeProgress>][] = [
        ['not read yet', {}, undefined],
        ['nothing to say', { state: state() }, undefined],
        ['not on a branch', { state: state({ branch: undefined, ahead: 2 }) }, undefined],
        ['committed', { state: state({ ahead: 1 }), pr: app }, { text: '1 commit on louder, not pushed yet', actions: ['push', 'create'] }],
        ['committed, still asking', { state: state({ ahead: 1 }) }, { text: '1 commit on louder, not pushed yet', actions: ['push'] }],
        ['committed, page opens in the browser', { state: state({ ahead: 2, site: 'Gitee' }), pr: { how: 'browser' } }, { text: '2 commits on louder, not pushed yet', actions: ['push'] }],
        ['pushing', { state: state({ ahead: 1 }), pushing: true }, { text: 'Pushing louder', actions: [] }],
        ['pushed', { state: state({ pushed: true }), pr: app }, { text: 'louder is on GitHub', actions: ['create'] }],
        ['pushed, still asking', { state: state({ pushed: true }) }, { text: 'louder is on GitHub', actions: [] }],
        ['pushed, page opens in the browser', { state: state({ pushed: true, site: 'git.example.com' }), pr: { how: 'browser' } }, { text: 'louder is on git.example.com', actions: ['create'] }],
        ['has a pull request', { state: state({ pushed: true }), pr: { ...app, pr } }, { text: 'Pull request #42 into main', actions: ['open'] }],
        ['newer than the pull request', { state: state({ pushed: true, ahead: 1 }), pr: { ...app, pr } }, { text: '1 commit not in pull request #42 yet', actions: ['push', 'open'] }],
        ['merged', { state: state({ pushed: true }), pr: { ...app, pr: { ...pr, merged: true } } }, { text: 'Pull request #42 was merged into main', actions: ['open'] }],
        ['on main', { state: state({ branch: 'main', shared: true, ahead: 1, pushed: true }), pr: app }, { text: '1 commit on main, not pushed yet', actions: ['push'] }],
        ['pushed to main', { state: state({ branch: 'main', shared: true }), done: { did: 'Pushed', branch: 'main' } }, { text: 'Pushed to main', actions: [] }],
        ['pushed to main, then moved on', { state: state({ branch: 'dev', shared: true }), done: { did: 'Pushed', branch: 'main' } }, undefined],
        ['main, nothing done', { state: state({ branch: 'main', shared: true }) }, undefined],
        ['pushed, but there is no page', { state: state({ pushed: true, site: 'origin' }), pr: { how: 'none' } }, { text: 'louder is on origin', actions: [] }],
        ['no remote', { state: state({ site: undefined }) }, undefined],
        ['no remote, just committed', { state: state({ site: undefined }), done: { did: 'Committed', branch: 'louder' } }, { text: 'Committed to louder', actions: [] }],
    ]
    for (const [label, view, expected] of cases) assert.deepEqual(describeProgress(view), expected, label)
})

test('asks about a pull request only when there can be one', () => {
    assert.equal(needsPullRequest(state({ ahead: 1 })), true)
    assert.equal(needsPullRequest(state({ pushed: true })), true)
    assert.equal(needsPullRequest(state()), false)
    assert.equal(needsPullRequest(state({ ahead: 1, shared: true })), false)
    assert.equal(needsPullRequest(state({ ahead: 1, site: undefined })), false)
    assert.equal(needsPullRequest(state({ ahead: 1, branch: undefined })), false)
})

test('what was said about a repository goes away when it is no longer true', () => {
    const problem = { ok: false as const, problem: 'behind' as const }
    const before: RepositoryView = { state: state({ ahead: 1 }), pr: { how: 'app', pr: { number: 7, into: 'dev' } }, problem, blocked: 'busy', pushing: true }
    // 什么都没变
    assert.deepEqual(readAgain(before, state({ ahead: 1, blocked: 'busy' })), { ...before, state: state({ ahead: 1, blocked: 'busy' }) })
    // 在终端里合并过了，bot 也做完了
    assert.deepEqual(readAgain(before, state({ ahead: 2 })), { state: state({ ahead: 2 }), pr: undefined, pushing: true, problem: undefined, blocked: undefined })
    // bot 做完了，但是合并到一半
    assert.equal(readAgain(before, state({ ahead: 1, blocked: 'merging' })).blocked, 'merging')
    // 换了远程仓库
    assert.equal(readAgain(before, state({ ahead: 1, site: 'GitLab' })).pr, undefined)
    // 换了分支
    assert.deepEqual(readAgain(before, state({ branch: 'other', ahead: 1 })), { state: state({ branch: 'other', ahead: 1 }), pushing: true })
    assert.deepEqual(readAgain(undefined, state()), { state: state() })
})

test('a failed push names the site and the branch', () => {
    const at = state({ site: 'git.example.com' })
    assert.match(describePushProblem({ ok: false, problem: 'behind' }, at), /^git\.example\.com has newer commits on louder/)
    assert.match(describePushProblem({ ok: false, problem: 'login' }, at), /`git push`/)
    assert.match(describePushProblem({ ok: false, problem: 'failed' }, at), /Check your connection/)
    assert.match(describePushProblem({ ok: false, problem: 'failed', output: 'x' }, at), /This is what Git said:$/)
})
