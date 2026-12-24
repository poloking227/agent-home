import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Briefing, chatInstructions, type KnownNotes, type ProjectNotes } from '../src/briefing.ts'

const FOLDER = '/data/docs'
const COUPON = '- 2026-12-24 15:30:07 Coupon rules.md'
const RELEASE = '- 2026-12-20 09:12:00 Release checklist.md'

/** 没写的就是空的 */
const notes = ({ memory = '', docs = '' }: Partial<ProjectNotes>): ProjectNotes => ({ memory, docs })
const brief = (atStart: Partial<ProjectNotes>, known?: Partial<KnownNotes>): Briefing => new Briefing(FOLDER, notes(atStart), known && { memory: '', docs: '', ...known })
const note = (briefing: Briefing, latest: Partial<ProjectNotes>): string => briefing.update(latest)?.note ?? ''

test('a chat starts with the memory, the role and which of them wins', () => {
    assert.match(chatInstructions('Review code.', notes({ memory: '- Use pnpm.' }), FOLDER) ?? '', /^Project memory\.[^]*later time[^]*<project_memory>\n- Use pnpm\.\n<\/project_memory>\n\nReview code\.\n\n[^]*use this order/)
    assert.match(chatInstructions(undefined, notes({ memory: '- Use pnpm.' }), FOLDER) ?? '', /^Project memory\.[^]*use this order/)
})

test('the docs come first, because an agent tends to follow what comes last', () => {
    const text = chatInstructions('Review code.', { memory: '- Use pnpm.', docs: `${COUPON}\n${RELEASE}` }, FOLDER) ?? ''
    assert.match(text, /^Project docs\.[^]*in the folder \/data\/docs\.[^]*<project_docs>\n- [^\n]*Coupon rules\.md\n- [^\n]*Release checklist\.md\n<\/project_docs>[^]*\n\nProject memory\.[^]*\n\nReview code\.\n\n[^]*use this order/)
    assert.match(text, /2\. the project memory, 3\. the project docs, 4\. AGENTS\.md files/)
    // 只有文档也要说
    assert.match(chatInstructions(undefined, notes({ docs: COUPON }), FOLDER) ?? '', /^Project docs\.[^]*use this order/)
})

test('a project without docs is told nothing about them', () => {
    const text = chatInstructions('Review code.', notes({ memory: '- Use pnpm.' }), FOLDER) ?? ''
    assert.doesNotMatch(text, /docs/)
    // 这段话用真实的 agent 试过，改一个字都要重新试
    assert.ok(
        text.endsWith(
            '\n\nWhen instructions in this chat conflict, use this order: 1. your role, if the user gave you one, 2. the project memory, 3. AGENTS.md files, 4. anything you remember on your own. ' +
                'Drop a line of the project memory that conflicts with your role, even if it says "always" or "every". ' +
                'AGENTS.md comes from the repository and is written for every tool. The user set the role and the memory for this app on purpose, so they override it. ' +
                'Drop an AGENTS.md rule that conflicts with either of them, even if it says "always" or "every".',
        ),
    )
})

test('a memory update in a project without docs says word for word what was tried with a real agent', () => {
    const update = (memory: string): string => note(brief({ memory: '- Old.' }), notes({ memory }))
    assert.equal(
        update('- New.'),
        '[Sent by the Agent Home app, not typed by the user] The user changed the project memory. This is all of it, and it replaces every earlier version, including the one you may have been given when this chat started. ' +
            'These are short facts and rules the user wrote for every chat in this project. ' +
            'Each line starts with the time it was last changed. If two lines disagree, follow the one with the later time; a line without a time counts as the oldest.\n\n' +
            '<project_memory>\n- New.\n</project_memory>\n\n' +
            'When instructions in this chat conflict, use this order: 1. your role, if the user gave you one, 2. the project memory, 3. AGENTS.md files, 4. anything you remember on your own. ' +
            'Drop a line of the project memory that conflicts with your role, even if it says "always" or "every". ' +
            'AGENTS.md comes from the repository and is written for every tool. The user set the role and the memory for this app on purpose, so they override it. ' +
            'Drop an AGENTS.md rule that conflicts with either of them, even if it says "always" or "every".\n\n' +
            'Do not reply to this note. The message from the user follows.',
    )
    assert.equal(
        update(''),
        '[Sent by the Agent Home app, not typed by the user] The user changed the project memory. It is empty now. Nothing from earlier versions applies any more, including the version you may have been given when this chat started. ' +
            'Do not reply to this note. The message from the user follows.',
    )
})

test('the agent is told not to change the docs, and to drop what conflicts with the role or the memory', () => {
    const start = chatInstructions('Review code.', notes({ docs: COUPON }), FOLDER) ?? ''
    for (const text of [start, note(brief({}), notes({ docs: COUPON }))]) {
        assert.match(text, /you must not change them/)
        assert.match(text, /Drop a rule in the project docs that conflicts with your role or the project memory/)
    }
})

test('without memory only the role and the order are left, without a role nothing is', () => {
    const roleOnly = chatInstructions('Review code.', notes({}), FOLDER) ?? ''
    assert.match(roleOnly, /^Review code\.\n\n[^]*use this order/)
    assert.doesNotMatch(roleOnly, /<project_memory>/)
    assert.equal(chatInstructions(undefined, notes({}), FOLDER), undefined)
})

test('a chat is told about a change once', () => {
    const briefing = brief({ memory: '- Old.' })
    assert.equal(briefing.update(notes({ memory: '- Old.' })), undefined)
    const update = briefing.update(notes({ memory: '- New.' }))
    assert.match(update?.note ?? '', /replaces every earlier version[^]*- New\.[^]*use this order/)
    assert.deepEqual(update?.events, [{ type: 'memory_updated' }])
    briefing.turnEnded('end_turn')
    assert.equal(briefing.current.memory, '- New.')
    assert.equal(briefing.update(notes({ memory: '- New.' })), undefined)
})

test('a changed list of docs says where they are and to read changed ones again', () => {
    const briefing = brief({ memory: '- Use pnpm.', docs: RELEASE })
    const update = briefing.update({ memory: '- Use pnpm.', docs: `${COUPON}\n${RELEASE}` })
    assert.match(update?.note ?? '', /changed the project docs\.[^]*in the folder \/data\/docs\.[^]*Coupon rules\.md[^]*its time is different now, it has changed: read it again[^]*3\. the project docs/)
    // 记忆没变，不用重复
    assert.doesNotMatch(update?.note ?? '', /<project_memory>/)
    assert.deepEqual(update?.events, [{ type: 'docs_updated' }])
    briefing.turnEnded('end_turn')
    assert.equal(briefing.update({ memory: '- Use pnpm.', docs: `${COUPON}\n${RELEASE}` }), undefined)
})

test('memory and docs that changed together go in one note', () => {
    const update = brief({ memory: '- Old.', docs: RELEASE }).update({ memory: '- New.', docs: COUPON })
    assert.match(update?.note ?? '', /^\[Sent by the Agent Home app[^]*<project_docs>[^]*<project_memory>[^]*use this order[^]*The message from the user follows\.$/)
    assert.equal(update?.note.match(/Sent by the Agent Home app/g)?.length, 1)
    assert.equal(update?.note.match(/use this order/g)?.length, 1)
    assert.deepEqual(update?.events, [{ type: 'memory_updated' }, { type: 'docs_updated' }])
})

test('a memory change still says where the docs stand', () => {
    assert.match(note(brief({ memory: '- Old.', docs: COUPON }), { memory: '- New.', docs: COUPON }), /3\. the project docs/)
    // 这次没读出来，但知道有
    assert.match(note(brief({ memory: '- Old.', docs: COUPON }), { memory: '- New.' }), /3\. the project docs/)
    assert.doesNotMatch(note(brief({ memory: '- Old.' }), notes({ memory: '- New.' })), /docs/)
})

test('what could not be read is left as the agent knows it', () => {
    const briefing = brief({ memory: '- Old.', docs: COUPON })
    assert.equal(briefing.update({}), undefined)
    assert.deepEqual(briefing.update({ docs: RELEASE })?.events, [{ type: 'docs_updated' }])
    assert.deepEqual(briefing.current, { memory: '- Old.', docs: null })
})

test('a change is sent again when it may not have arrived', () => {
    const briefing = brief({ memory: '- Old.', docs: RELEASE })
    for (const reason of ['error', 'cancelled'] as const) {
        assert.equal(briefing.update({ memory: '- New.', docs: COUPON })?.events.length, 2)
        briefing.turnEnded(reason)
        assert.deepEqual(briefing.current, { memory: null, docs: null })
    }
    // 回复被截断，消息本身是收到了的
    assert.ok(briefing.update({ memory: '- New.', docs: COUPON }))
    briefing.turnEnded('max_tokens')
    assert.deepEqual(briefing.current, { memory: '- New.', docs: COUPON })
})

test('a change that may have arrived is taken back when the memory is changed back', () => {
    const briefing = brief({ memory: '- Old.' })
    briefing.update(notes({ memory: '- New.' }))
    // 从发出去起就说不准了：App 要是这时被强制结束，存下来的就是它
    assert.equal(briefing.current.memory, null)
    briefing.turnEnded('cancelled')
    assert.match(note(briefing, notes({ memory: '- Old.' })), /- Old\./)
    briefing.turnEnded('end_turn')
    assert.equal(briefing.update(notes({ memory: '- Old.' })), undefined)
    // 恢复的会话也一样
    assert.ok(brief({ memory: '- Old.' }, { memory: null }).update(notes({ memory: '- Old.' })))
})

test('removing every memory or every doc is a change too', () => {
    const briefing = brief({ memory: '- Old.', docs: COUPON })
    const update = briefing.update(notes({}))
    assert.match(update?.note ?? '', /There are none now[^]*empty now/)
    assert.doesNotMatch(update?.note ?? '', /<project_memory>|<project_docs>|use this order/)
    assert.equal(update?.events.length, 2)
    briefing.turnEnded('end_turn')
    assert.equal(briefing.update(notes({})), undefined)
})

test('a resumed chat compares with what it knew, not with what it is started with now', () => {
    const briefing = brief({ memory: '- New.', docs: COUPON }, { memory: '- Old.', docs: COUPON })
    assert.deepEqual(briefing.current, { memory: '- Old.', docs: COUPON })
    assert.deepEqual(briefing.update({ memory: '- New.', docs: COUPON })?.events, [{ type: 'memory_updated' }])
})

test('compaction may lose a change or keep it, so the chat is told again', () => {
    const briefing = brief({ memory: '- Old.', docs: RELEASE })
    briefing.compacted()
    assert.equal(briefing.update({ memory: '- Old.', docs: RELEASE }), undefined)

    briefing.update({ memory: '- New.', docs: RELEASE })
    briefing.turnEnded('end_turn')
    briefing.compacted()
    // 文档的列表还是启动时的那份，丢不了
    assert.deepEqual(briefing.current, { memory: null, docs: RELEASE })
    // 改回原来的也要说：刚才那次更新可能还在，写着取代启动时的那份
    assert.ok(briefing.update({ memory: '- Old.', docs: RELEASE }))

    // 就在带着更新的那一轮里压缩了
    briefing.compacted()
    briefing.turnEnded('end_turn')
    assert.equal(briefing.current.memory, null)
})

test('a list of docs sent on the way may be lost in a compaction, too', () => {
    const briefing = brief({ memory: '- Old.', docs: RELEASE })
    briefing.update({ memory: '- Old.', docs: COUPON })
    briefing.turnEnded('end_turn')
    briefing.compacted()
    assert.deepEqual(briefing.current, { memory: '- Old.', docs: null })
    assert.deepEqual(briefing.update({ memory: '- Old.', docs: COUPON })?.events, [{ type: 'docs_updated' }])
})

test('compaction loses nothing when the chat was started with the latest', () => {
    // 恢复时启动说明已经是新的，又跟着消息说过一次，丢没丢都一样
    const briefing = brief({ memory: '- New.', docs: COUPON }, { memory: '- Old.', docs: '' })
    briefing.update({ memory: '- New.', docs: COUPON })
    briefing.turnEnded('end_turn')
    briefing.compacted()
    assert.equal(briefing.update({ memory: '- New.', docs: COUPON }), undefined)
})
