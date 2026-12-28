import type { PullRequestCheck, PullRequestInfo, PullRequestReview } from '@agent-home/core'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describePlace, mustWait, overlaps } from '../src/pulls/pullRequestPlace.ts'
import { countToFix, describeCheck, describeHidden, describeSent, describeStatus, formatReadAt, groupChecks, hasTrouble, listOpen, mostUrgent, nameOf, pullsOfChat } from '../src/pulls/pullRequestView.ts'

const pull = (number: number, more: Partial<PullRequestInfo> = {}): PullRequestInfo => ({ key: `acme/web#${number}`, repository: 'acme/web', number, title: 'Louder', url: '', branch: 'louder', into: 'main', createdAt: number, updatedAt: number, checks: [], reviews: [], unresolved: 0, readAt: 1, ...more })
const checks = (...results: PullRequestCheck['result'][]): PullRequestCheck[] => results.map((result, index) => ({ name: String(index), result }))
const review = (said: PullRequestReview['said'], you?: true): PullRequestReview => ({ who: 'li', said, ...(you && { you }) })

test('one status for a pull request: what needs work, then what is waiting, then what is done', () => {
    const all = { conflict: true, checks: checks('failed', 'running', 'cancelled', 'passed'), reviews: [review('changes'), review('approved'), review('asked')], unresolved: 2, draft: true as const }
    const cases: [Partial<PullRequestInfo>, string, string][] = [
        [{ ...all, state: 'merged' }, 'Merged', 'ok'],
        [{ ...all, state: 'closed' }, 'Closed', 'ink-2'],
        [all, 'Conflicts', 'bad'],
        [{ ...all, conflict: false }, 'Checks failed', 'bad'],
        // 还在跑的时候，不急着说有取消的
        [{ ...all, conflict: undefined, checks: checks('running', 'cancelled') }, 'Changes requested', 'warn'],
        [{ ...all, by: 'li', conflict: false, checks: [] }, 'Changes requested', 'ink-2'],
        [{ checks: checks('cancelled', 'passed') }, 'Checks cancelled', 'bad'],
        [{ checks: checks('waiting', 'passed'), reviews: [review('approved')], unresolved: 1 }, 'Checks running', 'ink-2'],
        [{ checks: checks('passed'), reviews: [review('approved')], unresolved: 1 }, '1 comment', 'ink-2'],
        [{ checks: checks('passed'), draft: true }, 'Draft', 'ink-3'],
        [{ by: 'li', reviews: [review('approved'), review('asked', true)] }, 'Your review requested', 'warn'],
        // 别人已经要求改了，还是要请你审
        [{ by: 'li', reviews: [review('changes'), review('asked', true)] }, 'Your review requested', 'warn'],
        // 批准了，但是还不够
        [{ reviews: [review('approved')], needsReview: true }, 'Waiting for review', 'ink-2'],
        [{ checks: checks('passed'), reviews: [review('approved'), review('asked')] }, 'Approved', 'ok'],
        [{ checks: checks('passed'), reviews: [review('asked')] }, 'Waiting for review', 'ink-2'],
        [{ checks: checks('passed', 'skipped'), reviews: [review('commented')] }, 'Checks passed', 'ok'],
        [{ checks: checks('skipped') }, 'Open', 'ink-2'],
        [{}, 'Open', 'ink-2'],
    ]
    for (const [more, text, tone] of cases) assert.deepEqual(describeStatus(pull(1, more)), { text, tone }, text)
    assert.equal(mostUrgent([pull(1, { checks: checks('passed') }), pull(2, { conflict: true }), pull(3, { draft: true })])?.number, 2)
    assert.equal(mostUrgent([]), undefined)
})

test('the list puts yours first, and counts only what you have to fix', () => {
    const items = [
        pull(1, { conflict: true }),
        pull(2, { reviews: [review('changes')], updatedAt: 9 }),
        pull(3, { conflict: true, draft: true }),
        pull(4, { by: 'li', conflict: true }),
        pull(5, { conflict: true, state: 'merged' }),
        pull(6, { conflict: true }),
        // 取消了的没有什么可以修
        pull(7, { checks: checks('cancelled'), updatedAt: 0 }),
    ]
    const listed = [1, 2, 3, 4, 5, 7].map((number) => `acme/web#${number}`)
    const { mine, others } = listOpen({ items, listed })
    assert.deepEqual([mine.map(({ number }) => number), others.map(({ number }) => number)], [[2, 3, 1, 7], [4]])
    assert.equal(countToFix({ items, listed }), 2)
})

test('a chat has the open ones first', () => {
    const place = (number: number, sessionId = 'a') => ({ sessionId, key: `acme/web#${number}`, folder: '/web' })
    const chats = [place(1), place(2), place(3), place(9), place(4, 'b')]
    const items = [pull(1), pull(2, { state: 'merged' }), pull(3), pull(4)]
    assert.deepEqual(pullsOfChat({ items, chats }, 'a').map(({ pr }) => pr.number), [3, 1, 2])
    assert.deepEqual(pullsOfChat({ items, chats }, undefined), [])
})

test('writes the repository only when it is needed to tell them apart', () => {
    const items = [pull(1), pull(2, { repository: 'li/WEB' }), pull(3, { repository: 'acme/api' })]
    assert.deepEqual(items.map((item) => nameOf(item, { several: true, items })), ['acme/web #1', 'li/WEB #2', 'api #3'])
    assert.equal(nameOf(pull(1), { several: false, items: [] }), '#1')
})

test('checks that passed fold away when others need attention, or when there are many', () => {
    const group = (...results: PullRequestCheck['result'][]) => {
        const { shown, folded, summary } = groupChecks({ checks: checks(...results) })
        return [shown.map(({ result }) => result), folded.length, summary.text]
    }
    assert.deepEqual(group(), [[], 0, 'No checks have run'])
    assert.deepEqual(group('passed', 'skipped', 'failed', 'running'), [['failed', 'running'], 2, '1 of 4 failed'])
    assert.deepEqual(group('passed', 'running'), [['running', 'passed'], 0, '1 of 2 finished'])
    assert.deepEqual(group('passed', 'cancelled'), [['cancelled', 'passed'], 0, '1 of 2 cancelled'])
    assert.deepEqual(group('passed', 'passed'), [['passed', 'passed'], 0, 'All 2 passed'])
    assert.deepEqual(group(...Array<'passed'>(6).fill('passed')), [[], 6, 'All 6 passed'])
    assert.deepEqual(group('failed'), [['failed'], 0, 'Failed'])
    // 跳过的不能说成过了
    assert.deepEqual(group('skipped'), [['skipped'], 0, 'Skipped'])
    assert.deepEqual(group('passed', 'skipped'), [['passed', 'skipped'], 0, '1 passed, 1 skipped'])
})

test('says how long a check took, and what was sent to the bot', () => {
    assert.deepEqual([
        describeCheck({ name: '', result: 'failed', seconds: 24 }),
        describeCheck({ name: '', result: 'passed', seconds: 170 }),
        describeCheck({ name: '', result: 'passed', seconds: 3900 }),
        describeCheck({ name: '', result: 'cancelled', seconds: 5 }),
        describeCheck({ name: '', result: 'passed' }),
    ], ['Failed after 24 sec', 'Passed in 3 min', 'Passed in 1 h 5 min', 'Cancelled', 'Passed'])
    assert.equal(describeSent({ what: 'checks', count: 1 }), 'Sent with the output of 1 failed check')
    assert.equal(describeSent({ what: 'comments', count: 2 }), 'Sent with 2 comments')
    assert.match(describeSent({ what: 'comments', count: 0 }), /could not be read/)
})

test('bots can be asked only when there is something to fix', () => {
    assert.deepEqual([{}, { conflict: true }, { unresolved: 1 }, { reviews: [review('changes')] }, { conflict: true, state: 'closed' as const }, { checks: checks('cancelled') }].map((more) => hasTrouble(pull(1, more))), [false, true, true, true, false, false])
})

test('says when a fix is not in the pull request yet, or the folder is on another branch', () => {
    const place = { folder: 'web', branch: 'louder', bot: 'Frontend', uncommitted: 0, ahead: 0 }
    const pr = pull(1, { conflict: true })
    assert.deepEqual(describePlace(pr, place), [])
    assert.deepEqual(describePlace(pr, { ...place, uncommitted: 1, ahead: 1 }), ['1 file changed here is not in this pull request yet. Commit and push to run the checks again.'])
    assert.deepEqual(describePlace(pr, { ...place, ahead: 2 }), ['2 commits made here are not in this pull request yet. Push to run the checks again.'])
    assert.deepEqual(describePlace(pr, { ...place, branch: 'main' }), ['web is on main now, so Frontend switches it to louder first.'])
    // 没有要修的，没有 bot 能修，或者已经合并了
    assert.deepEqual([describePlace(pull(1), { ...place, branch: 'main' }), describePlace(pr, { ...place, branch: 'main', bot: undefined }), describePlace({ ...pr, state: 'merged' }, { ...place, ahead: 1 })], [[], [], []])
})

test('does not switch the branch under another bot', () => {
    const pr = pull(1, { conflict: true })
    const place = { folder: 'web', branch: 'main', bot: 'Frontend', uncommitted: 0, ahead: 0, taken: true }
    assert.deepEqual(describePlace(pr, place), ['Another chat is working in web on main. Frontend can switch it to louder when that finishes.'])
    // 已经在那个分支上了就不用换
    assert.deepEqual([mustWait(pr, place), mustWait(pr, { ...place, branch: 'louder' }), mustWait(pr, { ...place, taken: false }), mustWait(pr, { taken: true })], [true, false, false, false])
    assert.deepEqual([overlaps('/a/web', '/a/web/'), overlaps('/a/web/src', '/a/web'), overlaps('/a/web', '/a/web-2'), overlaps('C:\\a\\web', 'C:\\a\\web\\src')], [true, true, false, true])
})

test('says since when, and which repositories are missing', () => {
    const now = new Date(2026, 11, 24, 18).getTime()
    assert.equal(formatReadAt(new Date(2026, 11, 24, 15, 12).getTime(), now), '3:12 PM')
    assert.equal(formatReadAt(new Date(2026, 11, 23, 15, 12).getTime(), now), 'Dec 23, 3:12 PM')
    assert.equal(describeHidden({ repo: 'api', why: 'elsewhere', where: 'GitLab' }), 'api is on GitLab. Only pull requests on GitHub are shown here.')
    assert.match(describeHidden({ repo: 'api', why: 'elsewhere' }), /not on GitHub/)
    assert.match(describeHidden({ repo: 'web', why: 'fork', where: 'acme/web' }), /are in acme\/web/)
    assert.match(describeHidden({ repo: 'web', why: 'denied' }), /cannot open it/)
})
