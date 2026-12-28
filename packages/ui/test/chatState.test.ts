import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentEvent, DocSavedEvent, FilesChangedEvent, HistoryEntry, MemoryChange, MemorySavedEvent, ModelSettings, SessionEvent } from '@agent-home/core'
import {
    addUserMessage,
    applyEvent,
    changeModelSettings,
    changePermissionMode,
    choosePermission,
    draftSession,
    dropUnsentMessage,
    endTurnLocally,
    failSwitch,
    finishMove,
    finishStarting,
    finishUndo,
    finishUndoChanges,
    isWaitingForUser,
    markSent,
    restoreHistory,
    retryStarting,
    savedSessionView,
    setStatus,
    unsentMessage,
    type ChatItem,
    type SessionView,
} from '../src/chat/chatState.ts'

const PROJECT = { id: 'p', name: 'Shop', folders: ['/work/app'], shared: false }
const GENERAL = { id: 'general', agentId: 'codex' } as const
const SESSION_ID = 'from-main'
const MODEL: ModelSettings = { models: [], modelId: 'm1', efforts: [], effortId: 'low' }

/** 改动传入的数据会直接报错：React 靠"是不是新对象"判断要不要重新渲染，改了旧的界面就不更新 */
function freeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value)
        Object.values(value).forEach(freeze)
    }
    return value
}

/** 一个已经启动好、还没发过消息的会话 */
function ready(): SessionView {
    const draft = draftSession(PROJECT, GENERAL)
    return only(finishStarting([draft], draft.id, { ok: true, sessionId: SESSION_ID, agentId: 'codex', permissionMode: 'ask', modelSettings: MODEL, notice: 'Using the default model.' }))
}

function only(sessions: SessionView[]): SessionView {
    assert.equal(sessions.length, 1)
    return freeze(sessions[0]!)
}

const say = (session: SessionView, text: string): SessionView => only(addUserMessage([session], session.id, text))
const receive = (session: SessionView, ...events: SessionEvent['event'][]): SessionView =>
    events.reduce((current, event) => only(applyEvent([current], { sessionId: SESSION_ID, event })), session)

/** 去掉界面自己生成的 id，它们每次都不一样 */
const withoutIds = (session: SessionView) => session.items.map(({ id: _, ...item }) => item)

const TOOL: AgentEvent = { type: 'tool_call', toolCallId: 't', kind: 'read', title: 'a.ts', status: 'in_progress' }
const REQUEST: AgentEvent = { type: 'permission_request', requestId: 'r', title: 'pnpm test', options: [{ id: 'yes', label: 'Yes', kind: 'allow_once' }] }

test('the first message names the session', () => {
    const session = say(ready(), '  Fix the login\nIt fails on Windows')
    assert.equal(session.title, 'Fix the login')
    assert.equal(session.draft, false)
    assert.equal(session.running, true)
    assert.equal(say(session, 'Thanks').title, 'Fix the login')
})

test('pieces of a reply are joined until something else comes in between', () => {
    const session = receive(
        say(ready(), 'hi'),
        { type: 'thought_delta', messageId: 'a', text: 'Hm' },
        { type: 'message_delta', messageId: 'a', text: 'One ' },
        // codex-acp 有时不给 messageId，接在上一段后面
        { type: 'message_delta', text: 'reply' },
        { type: 'message_delta', messageId: 'b', text: 'Another' },
        TOOL,
        { type: 'message_delta', messageId: 'b', text: 'Done' },
    )
    assert.deepEqual(
        session.items.map((item) => ('text' in item ? `${item.kind}: ${item.text}` : item.kind)),
        ['user: hi', 'thought: Hm', 'agent: One reply', 'agent: Another', 'tool', 'agent: Done'],
    )
})

test('a message that brought new memory says so right below it', () => {
    const session = only(applyEvent([say(ready(), 'hi')], { sessionId: SESSION_ID, event: { type: 'memory_updated' } }))
    assert.deepEqual(withoutIds(session), [{ kind: 'user', text: 'hi' }, { kind: 'memory' }])

    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: PROJECT.folders, permissionMode: 'ask', updatedAt: 1 })
    assert.deepEqual(withoutIds(only(restoreHistory([saved], saved.id, [{ type: 'user', text: 'hi' }, { type: 'memory_updated' }]))), withoutIds(session))
})

test('a message that brought new lists of docs and skills says so below it, after the memory', () => {
    const events = [{ type: 'memory_updated' }, { type: 'docs_updated' }, { type: 'skills_updated' }] as const
    const session = events.reduce((current, event) => only(applyEvent([current], { sessionId: SESSION_ID, event })), say(ready(), 'hi'))
    assert.deepEqual(withoutIds(session), [{ kind: 'user', text: 'hi' }, { kind: 'memory' }, { kind: 'docs' }, { kind: 'skills' }])

    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: PROJECT.folders, permissionMode: 'ask', updatedAt: 1 })
    assert.deepEqual(withoutIds(only(restoreHistory([saved], saved.id, [{ type: 'user', text: 'hi' }, ...events]))), withoutIds(session))
})

test('events only change the session they belong to', () => {
    const session = say(ready(), 'hi')
    assert.equal(applyEvent([session], { sessionId: 'another', event: TOOL })[0], session)
})

test('an update to a tool only changes what it contains', () => {
    const running = receive(say(ready(), 'hi'), TOOL)
    const tool = { kind: 'tool', id: 't', action: 'read', title: 'a.ts' }
    assert.deepEqual(receive(running, { type: 'tool_call_update', toolCallId: 't', title: undefined, status: 'completed' }).items[1], { ...tool, status: 'completed' })
    // 换了 title 时 action 也跟着换，没给就是没有
    assert.deepEqual(receive(running, { type: 'tool_call_update', toolCallId: 't', title: 'Search' }).items[1], {
        ...tool,
        action: undefined,
        title: 'Search',
        status: 'in_progress',
    })
    assert.deepEqual(receive(running, { type: 'tool_call_update', toolCallId: 'unknown', status: 'failed' }).items, running.items)
    assert.equal(receive(running, TOOL).items.length, 2)
})

test('stopping a turn settles everything that was still open', () => {
    const session = receive(say(ready(), 'hi'), TOOL, REQUEST)
    assert.equal(isWaitingForUser(session), true)
    const stopped = receive(session, { type: 'turn_end', reason: 'cancelled' })
    assert.equal(stopped.running, false)
    assert.equal(isWaitingForUser(stopped), false)
    assert.deepEqual(withoutIds(stopped).slice(1), [
        { kind: 'tool', action: 'read', title: 'a.ts', status: 'failed' },
        { kind: 'permission', title: 'pnpm test', options: REQUEST.options, expired: true },
        { kind: 'notice', reason: 'cancelled' },
    ])
})

test('ending a turn leaves earlier turns alone', () => {
    // 正常结束的一轮不会把没完成的工具改成失败；之后停止下一轮，也不能动它
    const first = receive(say(ready(), 'one'), TOOL, { type: 'turn_end', reason: 'end_turn' })
    assert.deepEqual(withoutIds(first)[1], { kind: 'tool', action: 'read', title: 'a.ts', status: 'in_progress' })
    const second = receive(say(first, 'two'), { type: 'turn_end', reason: 'cancelled' })
    assert.deepEqual(second.items[1], first.items[1])
})

test('the session waits until every request is answered', () => {
    let session = receive(say(ready(), 'hi'), REQUEST, { ...REQUEST, requestId: 'r2' })
    // 先回答后面那个：只看最后一项的话，会以为都回答完了
    session = only(choosePermission([session], session.id, 'r2', 'yes'))
    assert.equal(isWaitingForUser(session), true)
    session = only(choosePermission([session], session.id, 'r', 'yes'))
    assert.equal(isWaitingForUser(session), false)
})

test('a restored chat looks the same as when it happened', () => {
    const events: AgentEvent[] = [{ type: 'message_delta', text: 'Let me check.' }, TOOL, REQUEST]
    const end: AgentEvent = { type: 'turn_end', reason: 'cancelled' }
    const asked = receive(say(ready(), 'hi'), ...events)
    const live = receive(only(choosePermission([asked], asked.id, 'r', 'yes')), end)

    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: PROJECT.folders, permissionMode: 'ask', updatedAt: 1 })
    const entries: HistoryEntry[] = [{ type: 'user', text: 'hi' }, ...events, { type: 'permission_answer', requestId: 'r', optionId: 'yes' }, end]
    const restored = only(restoreHistory([freeze(saved)], saved.id, entries))
    assert.deepEqual(withoutIds(restored), withoutIds(live))
    assert.equal(restored.history, undefined)
    assert.equal(restored.running, false)
})

test('a turn cut off by closing the app is shown as interrupted', () => {
    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: PROJECT.folders, permissionMode: 'ask', updatedAt: 1 })
    const restored = only(restoreHistory([saved], saved.id, [{ type: 'user', text: 'hi' }, TOOL, { type: 'interrupted' }]))
    assert.equal(restored.running, false)
    assert.deepEqual(withoutIds(restored).slice(1), [
        { kind: 'tool', action: 'read', title: 'a.ts', status: 'failed' },
        { kind: 'notice', reason: 'interrupted' },
    ])
})

test('a failed switch keeps the old value until the same switch succeeds', () => {
    const session = ready()
    const failed = only(failSwitch([session], session.id, 'permissionMode'))
    assert.equal(failed.permissionMode, 'ask')
    // 换模型成功了，权限模式的失败提示还要留着
    assert.equal(only(changeModelSettings([failed], session.id, MODEL)).switchFailed, 'permissionMode')
    const switched = only(changePermissionMode([failed], session.id, 'auto'))
    assert.equal(switched.permissionMode, 'auto')
    assert.equal(switched.switchFailed, undefined)
})

test('the start notice goes away with a new model, not with a new effort', () => {
    const session = ready()
    assert.equal(only(changeModelSettings([session], session.id, { ...MODEL, effortId: 'high' })).notice, 'Using the default model.')
    assert.equal(only(changeModelSettings([session], session.id, { ...MODEL, modelId: 'm2' })).notice, undefined)
})

test('a chat shows the agent that was really started, also when that is another one after a retry', () => {
    const draft = draftSession(PROJECT, GENERAL)
    const failed = only(finishStarting([say(draft, 'hi')], draft.id, { ok: false, error: 'Codex CLI not found' }))
    assert.equal(failed.agentId, 'codex')
    const retried = only(retryStarting([failed], draft.id, undefined))
    assert.equal(only(finishStarting([retried], draft.id, { ok: true, sessionId: SESSION_ID, agentId: 'antigravity', permissionMode: 'ask' })).agentId, 'antigravity')
})

test('a message sent while the agent fails to start is sent again on retry', () => {
    const draft = draftSession(PROJECT, GENERAL)
    const failed = only(finishStarting([say(draft, 'hi')], draft.id, { ok: false, error: 'Codex CLI not found' }))
    assert.equal(failed.status, 'failed')
    assert.equal(failed.running, false)
    assert.equal(unsentMessage(failed)?.text, 'hi')
    assert.equal(only(retryStarting([failed], draft.id, ['/work/api'])).running, true)

    // 等启动时点了停止：那条消息不能再发出去
    const stopped = only(endTurnLocally([say(draft, 'hi')], draft.id, 'cancelled'))
    assert.equal(unsentMessage(stopped), undefined)
    assert.equal(only(retryStarting([stopped], draft.id, undefined)).running, false)
})

/** codex-acp 把 Codex 的警告变成一段 agent 的文字，没有 messageId。恢复会话期间也会来 */
const WARNING: AgentEvent = { type: 'message_delta', text: 'Warning: Under-development features enabled.\n\n' }

/** 聊过一轮的旧会话，又发了一条消息，正在恢复 */
function resuming(): SessionView {
    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: PROJECT.folders, permissionMode: 'ask', updatedAt: 1 })
    const restored = only(restoreHistory([saved], saved.id, [{ type: 'user', text: 'hi' }, { type: 'message_delta', messageId: 'a', text: 'OK.' }, { type: 'turn_end', reason: 'end_turn' }]))
    assert.equal(unsentMessage(restored), undefined)
    return only(setStatus([say(restored, 'again')], saved.id, 'starting'))
}

test('a message still waits to be sent when something arrives while the chat is resumed', () => {
    const waiting = receive(resuming(), WARNING)
    assert.equal(waiting.items.at(-1)?.kind, 'agent')
    assert.equal(unsentMessage(waiting)?.text, 'again')

    const resumed = only(finishStarting([waiting], waiting.id, { ok: true, sessionId: SESSION_ID, agentId: 'codex', permissionMode: 'ask' }))
    assert.equal(unsentMessage(resumed)?.text, 'again')
    assert.equal(resumed.running, true)
    // 交出去以后就不再等了，否则会发两次
    assert.equal(unsentMessage(only(markSent([resumed], resumed.id))), undefined)

    // 没恢复成的，再试一次时仍然要发
    const failed = only(finishStarting([waiting], waiting.id, { ok: false, error: 'x' }))
    const retried = only(retryStarting([failed], failed.id, undefined))
    assert.equal(retried.running, true)
    assert.equal(unsentMessage(retried)?.text, 'again')
})

test('a message stopped while the chat is resumed is never sent, whatever arrives', () => {
    const stop = (session: SessionView) => only(endTurnLocally([session], session.id, 'cancelled'))
    for (const stopped of [stop(receive(resuming(), WARNING)), receive(stop(resuming()), WARNING)]) {
        assert.equal(unsentMessage(stopped), undefined)
        assert.equal(only(retryStarting([stopped], stopped.id, undefined)).running, false)
        // 停止以后又写了一条，等着发的是新的这条
        assert.equal(unsentMessage(say(stopped, 'something else'))?.text, 'something else')
    }
})

test('only the unsent message is taken to a new chat', () => {
    const waiting = receive(resuming(), WARNING)
    const gone = only(finishStarting([waiting], waiting.id, { ok: false, error: 'x', gone: true }))
    const dropped = only(dropUnsentMessage([gone], gone.id))
    assert.deepEqual(withoutIds(dropped), withoutIds(gone).filter((item) => !(item.kind === 'user' && item.text === 'again')))
    // 再点一次，不能把以前发过的那条当成没发的
    assert.equal(unsentMessage(dropped), undefined)
    assert.equal(only(dropUnsentMessage([dropped], dropped.id)).items.length, dropped.items.length)
})

test('a tool with the same id as the unsent message is not mistaken for it', () => {
    const waiting = resuming()
    // 工具的 id 是 agent 给的，格式由它定
    const earlier: ChatItem = { kind: 'tool', id: waiting.unsentId ?? '', title: 'a.ts', status: 'completed' }
    const session: SessionView = { ...waiting, items: [earlier, ...waiting.items] }
    assert.equal(unsentMessage(session)?.text, 'again')
    assert.deepEqual(only(dropUnsentMessage([session], session.id)).items, session.items.slice(0, -1))
})

const REMEMBERED: MemorySavedEvent = { type: 'memory_saved', changeId: 'm', change: { after: { text: 'Use pnpm.', by: 'Frontend' }, at: 0 } }
const docSaved = (more: Partial<DocSavedEvent> = {}): DocSavedEvent => ({ type: 'doc_saved', title: 'Coupon rules', created: false, note: 'First', historyId: 'h', version: 2, ...more })

test('a memory a bot saved can be undone, or says why not', () => {
    const session = receive(say(ready(), 'hi'), REMEMBERED, { ...REMEMBERED, changeId: 'other' })
    const undo = (result: Parameters<typeof finishUndo>[3], from = session): SessionView => only(finishUndo([from], from.id, 'm', result))
    const state = ({ items }: SessionView) => items.map((item) => item.kind === 'saved-memory' && [item.undone, item.problem])

    const failed = undo({ ok: false, error: 'x' })
    assert.deepEqual(state(failed), [false, [undefined, 'failed'], [undefined, undefined]])
    assert.deepEqual(state(undo({ ok: false, error: 'x', changed: true }))[1], [undefined, 'changed'])
    // 再试一次成功了，原来的说明要去掉
    assert.deepEqual(state(undo({ ok: true }, failed)), [false, [true, undefined], [undefined, undefined]])
})

test('several changes to a doc in one turn are one row, in the next turn another', () => {
    const later = docSaved({ note: 'First; Second', lines: { added: 2, removed: 1 } })
    let session = receive(say(ready(), 'hi'), docSaved(), TOOL, later, docSaved({ historyId: 'another', title: 'Plan' }))
    const docs = ({ items }: SessionView) => items.flatMap((item) => (item.kind === 'saved-doc' ? [[item.doc.title, item.doc.note, item.doc.version]] : []))
    assert.deepEqual(docs(session), [['Coupon rules', 'First; Second', 2], ['Plan', 'First', 2]])
    // 位置不变，还在那个步骤前面
    assert.deepEqual(session.items.map((item) => item.kind), ['user', 'saved-doc', 'tool', 'saved-doc'])

    // 用户插进来改过以后，它再改就是另一版
    session = receive(session, docSaved({ version: 4 }))
    assert.equal(docs(session).length, 3)
    session = receive(say(receive(session, { type: 'turn_end', reason: 'end_turn' }), 'again'), docSaved())
    assert.equal(docs(session).length, 4)
})

test('a saved doc says which side it is on, as of the last change', () => {
    const places = ({ items }: SessionView) => items.flatMap((item) => (item.kind === 'saved-doc' ? [[item.doc.sharing, item.doc.shared]] : []))
    const session = receive(say(ready(), 'hi'), docSaved({ sharing: true, shared: true }), docSaved({ historyId: 'another', sharing: true }), docSaved({ historyId: 'before sharing' }))
    assert.deepEqual(places(session), [[true, true], [true, undefined], [undefined, undefined]])
    // 用户在两次修改之间把它挪走了，还是同一行
    assert.deepEqual(places(receive(session, docSaved({ sharing: true }))), [[true, undefined], [true, undefined], [undefined, undefined]])
})

test('what a bot saved comes back with the history, also what was undone later', () => {
    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: ['/work/app'], permissionMode: 'ask', updatedAt: 1 })
    const entries: HistoryEntry[] = [{ type: 'user', text: 'hi' }, REMEMBERED, docSaved(), docSaved({ note: 'Last' }), { type: 'turn_end', reason: 'end_turn' }, { type: 'memory_undone', changeId: 'm' }]
    const restored = only(restoreHistory([saved], saved.id, entries))
    const { type: _, ...doc } = docSaved({ note: 'Last' })
    assert.deepEqual(withoutIds(restored), [{ kind: 'user', text: 'hi' }, { kind: 'saved-memory', change: REMEMBERED.change, undone: true, problem: undefined }, { kind: 'saved-doc', doc }])
})

const SHARED: MemorySavedEvent = { type: 'memory_saved', changeId: 's', sharing: true, change: { after: { text: 'Use pnpm.', by: 'Frontend', shared: true, file: '1.md' }, at: 0 } }
const MOVED: MemoryChange = { after: { text: 'Use pnpm.', by: 'Frontend' }, at: 2 }
const memoryItems = ({ items }: SessionView) => items.flatMap((item) => (item.kind === 'saved-memory' ? [item] : []))

test('only memories saved while sharing say where they are', () => {
    const [shared, own] = memoryItems(receive(say(ready(), 'hi'), SHARED, REMEMBERED))
    assert.equal(shared?.sharing, true)
    // 没有共享时，和以前完全一样，连这一项都没有
    assert.equal(own && 'sharing' in own, false)
})

test('a saved memory can be moved to the other side, and undone or moved again from there', () => {
    const session = receive(say(ready(), 'hi'), SHARED, REMEMBERED)
    const move = (result: Parameters<typeof finishMove>[3], from = session): SessionView => only(finishMove([from], from.id, 's', result))
    const problem = (from: SessionView) => memoryItems(from)[0]?.problem

    assert.equal(problem(move({ ok: false, error: 'x' })), 'moveFailed')
    assert.equal(problem(move({ ok: false, error: 'x', changed: true })), 'moveChanged')
    const failed = move({ ok: false, error: 'x', notSharing: true })
    assert.equal(problem(failed), 'notSharing')
    // 没挪成的，还是原来的样子
    assert.deepEqual(memoryItems(failed)[0]?.change, SHARED.change)

    // 再试一次成功了：换成新的 change，原来的说明去掉，别的不受影响
    const moved = move({ ok: true, change: MOVED }, failed)
    assert.deepEqual(memoryItems(moved)[0], { kind: 'saved-memory', id: 's', sharing: true, change: MOVED, problem: undefined })
    assert.deepEqual(memoryItems(moved)[1], memoryItems(session)[1])

    // 挪过以后撤销没成，再撤销成功
    const notUndone = only(finishUndo([moved], moved.id, 's', { ok: false, error: 'x', changed: true }))
    assert.equal(problem(notUndone), 'changed')
    const undone = only(finishUndo([notUndone], moved.id, 's', { ok: true }))
    assert.deepEqual(memoryItems(undone)[0], { kind: 'saved-memory', id: 's', sharing: true, change: MOVED, undone: true, problem: undefined })
})

test('a memory moved earlier comes back where it was moved to', () => {
    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: ['/work/app'], permissionMode: 'ask', updatedAt: 1 })
    const back: MemoryChange = { after: { text: 'Use pnpm.', by: 'Frontend', shared: true, file: '2.md' }, at: 0 }
    const entries: HistoryEntry[] = [{ type: 'user', text: 'hi' }, SHARED, REMEMBERED, { type: 'turn_end', reason: 'end_turn' }, { type: 'memory_moved', changeId: 's', change: MOVED }]
    const restore = (...more: HistoryEntry[]) => memoryItems(only(restoreHistory([saved], saved.id, [...entries, ...more])))
    assert.deepEqual(restore().map(({ change }) => change), [MOVED, REMEMBERED.change])
    // 挪了几次，以最后一次为准；之后撤销了也看得出
    const [item] = restore({ type: 'memory_moved', changeId: 's', change: back }, { type: 'memory_undone', changeId: 's' })
    assert.deepEqual([item?.change, item?.undone, item?.sharing], [back, true, true])
})

const CHANGED: FilesChangedEvent = { type: 'files_changed', changeId: 'c', folder: '/work/app', files: [{ path: 'src/a.ts', lines: { added: 2, removed: 1 } }] }
const changedItem = (session: SessionView) => session.items.find((item) => item.kind === 'changes')

test('what a turn changed is shown at its end, one item for each repository', () => {
    const { type: _, changeId: __, ...change } = CHANGED
    const session = receive(say(ready(), 'hi'), TOOL, CHANGED, { ...CHANGED, changeId: 'd', repo: 'api', others: true }, { type: 'changes_not_recorded', repo: 'web' }, { type: 'turn_end', reason: 'cancelled' })
    assert.deepEqual(session.items.map(({ kind }) => kind), ['user', 'tool', 'changes', 'changes', 'not-recorded', 'notice'])
    assert.deepEqual(session.items[2], { kind: 'changes', id: 'c', change })
    assert.deepEqual(session.items[3], { kind: 'changes', id: 'd', change: { ...change, repo: 'api', others: true } })
    assert.deepEqual(withoutIds(session)[4], { kind: 'not-recorded', repo: 'web' })
})

test('changes can be undone and brought back, or say why not', () => {
    const session = receive(say(ready(), 'hi'), CHANGED, { ...CHANGED, changeId: 'd' })
    const undo = (from: SessionView, redo: boolean, result: Parameters<typeof finishUndoChanges>[4]): SessionView => only(finishUndoChanges([from], from.id, 'c', redo, result))
    const state = (from: SessionView) => {
        const item = changedItem(from)
        return item?.kind === 'changes' && [item.undone, item.problem]
    }
    const problem = { ok: false, problem: 'changed', path: 'src/a.ts' } as const
    const failed = undo(session, false, problem)
    assert.deepEqual(state(failed), [undefined, problem])
    const undone = undo(failed, false, { ok: true })
    assert.deepEqual(state(undone), [true, undefined])
    // 没改回来的，还是撤销了的样子
    assert.deepEqual(state(undo(undone, true, problem)), [true, problem])
    assert.deepEqual(state(undo(undone, true, { ok: true })), [undefined, undefined])
    assert.deepEqual(undone.items[2], session.items[2])
})

test('changes come back with the history, also what was undone and brought back later', () => {
    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'general', agentId: 'codex', title: 'hi', folders: ['/work/app'], permissionMode: 'ask', updatedAt: 1 })
    const entries: HistoryEntry[] = [{ type: 'user', text: 'hi' }, CHANGED, { type: 'turn_end', reason: 'end_turn' }, { type: 'changes_undone', changeId: 'c' }]
    const restore = (...more: HistoryEntry[]) => {
        const item = changedItem(only(restoreHistory([saved], saved.id, [...entries, ...more])))
        return item?.kind === 'changes' && item.undone
    }
    assert.equal(restore(), true)
    assert.equal(restore({ type: 'changes_redone', changeId: 'c' }), undefined)
})

test('an agent that leaves a record behind is not started before the first message', () => {
    assert.equal(draftSession(PROJECT, GENERAL).status, 'starting')
    const draft = draftSession(PROJECT, { id: 'b', agentId: 'antigravity' })
    assert.equal(draft.status, 'idle')
    // 没启动过，所以没有权限和模型，输入框不显示那两个按钮；消息留着，等启动好了再交给它
    assert.deepEqual([draft.permissionMode, draft.modelSettings], [undefined, undefined])
    const sent = say(draft, 'Hello')
    assert.deepEqual([sent.draft, sent.running, sent.sent, unsentMessage(sent)?.text], [false, true, false, 'Hello'])
})

test('a saved chat stays with the agent it started with', () => {
    const saved = savedSessionView('p', { id: SESSION_ID, botId: 'b', agentId: 'antigravity', title: 'hi', folders: PROJECT.folders, permissionMode: 'ask', updatedAt: 1 })
    assert.equal(saved.agentId, 'antigravity')
})
