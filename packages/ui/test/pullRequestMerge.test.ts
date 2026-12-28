import type { MergeBlock, PullRequestCheck, PullRequestInfo } from '@agent-home/core'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentFailure, describeBlock, describeFailure, describeFolder, describeLeft, describeLeftOut, describeMerge, findRisks, METHODS, type MergeFailure } from '../src/pulls/pullRequestMerge.ts'
import { pullsOfChat } from '../src/pulls/pullRequestView.ts'

const pull = (more: Partial<PullRequestInfo> = {}): PullRequestInfo => ({ key: 'acme/web#7', repository: 'acme/web', number: 7, title: 'Louder', url: '', branch: 'louder', into: 'main', createdAt: 1, updatedAt: 1, checks: [], reviews: [], unresolved: 0, readAt: 10, head: 'a', merge: { commits: 2, methods: ['merge'] }, conflict: false, ...more })
const blocked = (block: MergeBlock, more: Partial<PullRequestInfo> = {}): PullRequestInfo => pull({ merge: { commits: 2, methods: ['merge'], block }, ...more })
const checks = (...results: PullRequestCheck['result'][]): PullRequestCheck[] => results.map((result, index) => ({ name: String(index), result }))
const describe = (pr: PullRequestInfo, more: Partial<Parameters<typeof describeMerge>[1]> = {}) => {
    const { text, tone, canMerge, isReady } = describeMerge(pr, { old: false, missing: false, progress: {}, ...more })
    return [text, tone, canMerge, isReady]
}
const failed = (failure: Partial<MergeFailure> & Pick<MergeFailure, 'problem'>): MergeFailure => ({ ok: false, at: 20, ...failure }) as MergeFailure

test('the button is only prominent when nothing needs attention', () => {
    assert.deepEqual(describe(pull()), ['Ready', 'ok', true, true])
    assert.deepEqual(describe(pull(), { missing: true }), ['Ready, but without your latest changes', 'ink-2', true, false])
    assert.deepEqual(describe(pull({ checks: checks('failed', 'failed', 'running'), unresolved: 1 }), { missing: true }), ['2 checks failed, but GitHub allows it', 'bad', true, false])
    assert.deepEqual(describe(pull({ checks: checks('running') })), ['Checks are still running, but GitHub allows it', 'ink-2', true, false])
    assert.deepEqual(describe(pull(), { progress: { failure: failed({ problem: 'refused', output: 'No.' }) } }), ['GitHub did not merge it', 'bad', true, false])
})

test('it cannot be used when GitHub does not allow it, or when that is not known', () => {
    for (const [pr, text] of [
        [blocked('checks', { checks: checks('failed') }), 'Required checks failed'],
        [pull({ merge: { commits: 1, methods: ['merge'], block: 'review', approvals: 2 } }), 'Needs 2 more approvals'],
        // 列表里读到的更新
        [pull({ conflict: true }), 'Resolve the conflicts first'],
        [pull({ draft: true }), 'Still a draft'],
        // 没有权限的话，说别的没有用
        [blocked('permission', { draft: true, conflict: true }), 'You do not have permission'],
        [pull({ merge: undefined }), 'Asking GitHub'],
        [pull({ head: undefined }), 'Asking GitHub'],
    ] as const) assert.deepEqual([describe(pr)[0], describe(pr)[2]], [text, false])
    assert.deepEqual(describe(pull(), { old: true }), ['GitHub could not be reached', 'ink-3', false, false])
    assert.deepEqual(describe(pull(), { old: true, progress: { doing: 'merge' } }), ['Merging', 'ink-2', false, false])
    // 还不知道这台电脑上有没有没推送的，不能先说都好了
    assert.deepEqual(describe(pull(), { missing: undefined }), ['Checking this computer', 'ink-3', false, false])
    assert.equal(describeBlock('behind', pull()).more, 'This repository wants them in louder first. Update the branch on GitHub, then the checks run again.')
})

test('lists everything to know before merging', () => {
    const pr = pull({ checks: checks('failed', 'cancelled', 'running', 'waiting', 'passed'), reviews: [{ who: 'li', said: 'changes' }, { who: 'ann', you: true, said: 'changes' }, { who: 'sam', said: 'approved' }], unresolved: 1 })
    assert.equal(findRisks(pr).map(({ text }) => text).join(' '), '1 check failed. 1 check was cancelled. 2 checks are still running. li and you asked for changes. 1 comment is not resolved.')
    assert.deepEqual(findRisks(pull({ checks: checks('passed', 'skipped') })), [])
    assert.deepEqual(describeLeftOut({ files: 1, commits: 2, where: 'changed in this chat', busy: 'Frontend' }), [
        '1 file changed in this chat is not committed, so it is not included.',
        '2 commits made here are not pushed, so they are not included.',
        'Frontend is still working. What it changes now is not included.',
    ])
    assert.deepEqual(describeLeftOut({ files: 0, commits: 0, where: '' }), [])
    assert.match(describeLeftOut({ files: 0, commits: 0, where: '', unknown: true }).join(), /could not be checked/)
    assert.equal(METHODS.squash.about(pull({ merge: { commits: 2, methods: ['squash'], squashTitle: 'Say it (#7)' } })), 'Turns the 2 commits into one on main, called “Say it (#7)”.')
    assert.equal(METHODS.squash.about(pull()), 'Turns the 2 commits into one on main.')
})

test('forgets why it was not merged once that no longer says anything', () => {
    const unsure = failed({ problem: 'unsure' })
    assert.equal(currentFailure({ failure: unsure }, pull({ readAt: 10 })), unsure)
    // 之后又读到过，还开着，就是没有合
    assert.equal(currentFailure({ failure: unsure }, pull({ readAt: 30 })), undefined)
    const moved = failed({ problem: 'moved', head: 'b', commits: [] })
    assert.equal(currentFailure({ failure: moved }, pull({ head: 'b' })), moved)
    assert.equal(currentFailure({ failure: moved }, pull({ head: 'c' })), undefined)
    assert.match(describeFailure(failed({ problem: 'blocked', block: 'review' }), pull()), /nothing was merged\. Needs 1 more approval\.$/)
    // 之后算出来没有冲突了，不能说成是合并方式不行
    assert.match(describeFailure(failed({ problem: 'blocked', block: 'computing' }), pull()), /still checking for conflicts/)
    assert.match(describeFailure(failed({ problem: 'retargeted' }), pull({ into: 'dev' })), /goes into dev now/)
    assert.match(describeFailure(failed({ problem: 'blocked' }), pull()), /Choose how to merge again/)
})

test('says what is on this computer after merging, and why it cannot be tidied up', () => {
    const folder = { folder: '/Users/ann/web', files: 0, own: 0, ahead: 0 }
    const about = (more: object) => { const { text, row, button } = describeFolder(pull(), { ...folder, ...more }, 'web', (path) => path.replace('/Users/ann', '~')); return [text, row, button?.enabled] }
    assert.deepEqual(about({}), ['web is still on louder', 'Updates main, then deletes louder here. Nothing is lost.', true])
    assert.deepEqual(about({ own: 1 }), ['web is still on louder', 'Updates main. louder stays here, because 1 commit on it is not in this pull request.', true])
    // 说不准的时候不能保证什么都不丢
    assert.deepEqual(about({ own: undefined }).slice(1), ['Updates main, then deletes louder here if everything on it is in this pull request.', true])
    assert.deepEqual(about({ files: 2, own: 1 }).slice(1), ['2 files here are not committed. Commit them first, so nothing gets lost.', false])
    assert.deepEqual(about({ files: 2, blocked: 'busy' }).slice(1), ['A bot is still working here. Wait until it finishes.', false])
    assert.deepEqual(about({ elsewhere: '/Users/ann/other' }).slice(1), ['main is already open in ~/other, so this folder cannot switch to it.', false])

    const after = (result: Parameters<typeof describeLeft>[1]) => { const { text, tone, row, button, output } = describeLeft(pull(), result, 'web'); return [text, tone, row, button?.text, output] }
    assert.deepEqual(after({ ok: true }), ['web is on main now', 'ok', 'main is up to date. louder was deleted here.', undefined, undefined])
    assert.deepEqual(after({ ok: true, kept: true })[2], 'main is up to date. louder is still here.')
    assert.deepEqual(after({ ok: false, switched: true, problem: 'offline', output: 'fatal' }), ['web is on main now', 'ink-2', 'GitHub could not be reached, so main is not up to date yet. louder is still here.', 'Try again', undefined])
    assert.equal(after({ ok: false, switched: true, problem: 'diverged' })[3], undefined)
    assert.deepEqual(after({ ok: false, switched: false, problem: 'gone' }).slice(2), ['main is not on GitHub any more, so there is nothing to switch to.', undefined, undefined])
    assert.deepEqual(after({ ok: false, switched: false, problem: 'failed', output: 'error' }), ['web is still on louder', 'ink-2', 'Git could not switch to main. This is what Git said:', 'Switch to main', 'error'])
})

test('one that was just merged stays in its place until the pane is closed', () => {
    const items = [pull({ key: 'a', createdAt: 2, state: 'merged' }), pull({ key: 'b', createdAt: 1 })]
    const chats = items.map(({ key }) => ({ sessionId: '1', key, folder: '/app' }))
    const order = (kept?: Set<string>) => pullsOfChat({ items, chats }, '1', kept).map(({ pr }) => pr.key)
    assert.deepEqual([order(), order(new Set(['a']))], [['b', 'a'], ['a', 'b']])
    // 没合成，后来又被关掉了的，不留
    items[0] = pull({ key: 'a', createdAt: 2, state: 'closed' })
    assert.deepEqual(order(new Set(['a'])), ['b', 'a'])
})
