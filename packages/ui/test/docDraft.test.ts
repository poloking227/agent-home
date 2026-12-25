import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentHomeApi, Doc, DocInfo, DocRef } from '@agent-home/core'
import {
    canSave,
    changeTitle,
    clearProblem,
    DocDrafts,
    draftKey,
    enterFolder,
    findUnsaved,
    hasChanges,
    keepAsOwn,
    moveWithDraft,
    saveDraft,
    startDraft,
    startNewDraft,
    unlistedDrafts,
    type DocDraft,
} from '../src/docs/docDraft.ts'
import { keyOf } from '../src/docs/docRef.ts'

const A: Doc = { title: 'Coupon rules', text: 'Once per customer.' }
/** 团队的，正好和 A 重名 */
const TEAM_A: Doc = { ...A, text: 'Twice per customer.', shared: true }
const CHANGED = { ok: false, changed: true, error: 'Changed outside.' } as const
const TAKEN = { ok: false, error: 'Taken.' } as const

/**
 * 假的主进程：files 是文件夹里的文档，键和 keyOf 的一样，所以团队的前面有 shared/。保存和挪动的规则和 core 的 DocStore 一样，只写这里用得到的。
 * 返回每次保存时收到了什么
 */
function fakeMain(files: Record<string, string>): { doc: Doc; previous?: Doc }[] {
    const received: { doc: Doc; previous?: Doc }[] = []
    const docs = () => Object.keys(files).map((key): DocInfo => (key.startsWith('shared/') ? { title: key.slice(7), shared: true, updatedAt: 1 } : { title: key, updatedAt: 1 }))
    const agentHome: Pick<AgentHomeApi, 'listDocs' | 'readDoc' | 'saveDoc' | 'moveDoc'> = {
        listDocs: async () => ({ items: docs(), sharing: true }),
        readDoc: async (_projectId, doc) => files[keyOf(doc)] ?? assert.fail(`${keyOf(doc)} does not exist`),
        saveDoc: async (_projectId, doc, previous) => {
            received.push({ doc, previous })
            const { text, ...ref } = { ...doc, title: doc.title.trim() }
            if (ref.title !== previous?.title && docs().some(({ title }) => title === ref.title)) return TAKEN
            if (previous && files[keyOf(previous)] !== previous.text) return CHANGED
            if (previous) delete files[keyOf(previous)]
            files[keyOf(ref)] = text
            return { ok: true, doc: { ...ref, updatedAt: 2 } }
        },
        moveDoc: async (_projectId, { title, shared }) => {
            const [from, to]: DocRef[] = shared ? [{ title, shared }, { title }] : [{ title }, { title, shared: true }]
            if (!from || !to || keyOf(to) in files) return TAKEN
            files[keyOf(to)] = files[keyOf(from)] ?? assert.fail(`${keyOf(from)} does not exist`)
            delete files[keyOf(from)]
            return { ok: true, doc: { ...to, updatedAt: 1 } }
        },
    }
    Object.assign(globalThis, { window: { agentHome } })
    return received
}

/** 像写的页面那样，每打一个字都记进 drafts */
function type(drafts: DocDrafts, draft: DocDraft): DocDraft {
    drafts.set(draftKey(draft), draft)
    return draft
}

/** 正在改 A，已经改成了 change */
function editA(change: Partial<Doc>, drafts = new DocDrafts()): { drafts: DocDrafts; draft: DocDraft } {
    return { drafts, draft: type(drafts, { ...startDraft(drafts, A), ...change }) }
}

/** 正在改团队的那篇，已经改成了 change */
function editTeamA(change: Partial<Doc>, drafts = new DocDrafts()): { drafts: DocDrafts; draft: DocDraft } {
    return { drafts, draft: type(drafts, { ...startDraft(drafts, TEAM_A), ...change }) }
}

test('only the title and the text decide whether something changed', () => {
    assert.equal(hasChanges({ previous: A, ...A, problem: TAKEN }), false)
    assert.equal(hasChanges({ previous: A, ...A, text: `${A.text}\n` }), true)
    assert.equal(hasChanges({ previous: A, ...A, title: 'Coupons' }), true)
    assert.equal(hasChanges({ title: '', text: '' }), false)
    assert.equal(hasChanges({ title: '', text: 'x' }), true)

    // 标题前后的空格保存时会去掉，多打的不算；文件名里本来就有的，没动过也不算
    assert.equal(hasChanges({ previous: A, ...A, title: ` ${A.title} ` }), false)
    assert.equal(hasChanges({ title: ' ', text: '' }), false)
    assert.equal(hasChanges({ previous: { title: ' a', text: '' }, title: ' a', text: '' }), false)
    assert.equal(hasChanges({ previous: { title: ' a', text: '' }, title: 'a', text: '' }), true)
})

test('a doc needs a title, but not a text', () => {
    assert.equal(canSave({ title: ' ', text: 'x' }), false)
    assert.equal(canSave({ title: 'x', text: '' }), true)
})

test('writing goes on where it stopped, still compared with what was read back then', () => {
    const { drafts, draft } = editA({ text: 'Twice.' })
    assert.equal(startDraft(drafts, { ...A, text: 'Changed outside.' }), draft)
    assert.deepEqual(draft.previous, A)

    // 新建的另外留一份
    const added = type(drafts, { ...startNewDraft(drafts, 'own'), title: 'Gift cards' })
    assert.equal(startNewDraft(drafts, 'own'), added)
    assert.equal(findUnsaved(drafts, A), draft)
})

test('a doc that was opened but not changed leaves nothing behind', () => {
    const { drafts } = editA({})
    startNewDraft(drafts, 'own')
    assert.equal(findUnsaved(drafts, A), undefined)
    assert.deepEqual(unlistedDrafts(drafts, []), [])
    // 下次从新读到的开始
    const newer = { ...A, text: 'Changed outside.' }
    assert.deepEqual(startDraft(drafts, newer), { previous: newer, ...newer })
})

test('what you wrote is listed on its own when there is no file for it', () => {
    const { drafts, draft } = editA({ text: 'Twice.' })
    const added = type(drafts, { ...startNewDraft(drafts, 'own'), text: 'No title yet' })
    assert.deepEqual(unlistedDrafts(drafts, [{ title: A.title, updatedAt: 1 }]), [added])
    // 原来的文件在别处改了名
    assert.deepEqual(unlistedDrafts(drafts, [{ title: 'Renamed', updatedAt: 1 }]), [draft, added])
})

test('typing in the title clears why it was not saved, but not a conflict', () => {
    assert.deepEqual(changeTitle({ previous: A, ...A, problem: TAKEN }, 'New'), { previous: A, title: 'New', text: A.text, problem: undefined })
    assert.deepEqual(changeTitle({ previous: A, ...A, problem: CHANGED }, 'New'), { previous: A, title: 'New', text: A.text, problem: CHANGED })
    assert.equal(clearProblem({ previous: A, ...A, problem: TAKEN }).problem, undefined)
    assert.equal(clearProblem({ previous: A, ...A, problem: CHANGED }).problem, CHANGED)
})

test('saving writes the doc and removes the draft', async () => {
    const files = { [A.title]: A.text }
    const received = fakeMain(files)
    const { drafts, draft } = editA({ title: ' Coupons ', text: 'Twice.' })
    const saved = await saveDraft('p', drafts, draft)
    assert.equal(saved.done, true)
    // 标题用保存后的，前后的空格去掉了
    assert.equal(draftKey(saved.draft), 'Coupons')
    assert.deepEqual(files, { Coupons: 'Twice.' })
    assert.deepEqual(received, [{ doc: { title: ' Coupons ', text: 'Twice.' }, previous: A }])
    assert.equal(drafts.size, 0)
})

test('what is typed while saving is kept, as a change to the version just saved', async () => {
    const files = { [A.title]: A.text }
    fakeMain(files)
    const { drafts, draft } = editA({ title: 'Coupons', text: 'Twice.' })
    const saving = saveDraft('p', drafts, draft)
    type(drafts, { ...draft, text: 'Twice. Not on gift cards.' })
    const { draft: rest, done } = await saving
    assert.equal(done, false)
    assert.deepEqual(rest, { previous: { title: 'Coupons', text: 'Twice.' }, title: 'Coupons', text: 'Twice. Not on gift cards.' })
    // 按新的标题记，才能和列表对上
    assert.deepEqual([...drafts], [['Coupons', rest]])
    assert.deepEqual(files, { Coupons: 'Twice.' })

    // 接着保存，不会以为文件在别处被改过
    assert.equal((await saveDraft('p', drafts, rest)).done, true)
    assert.deepEqual(files, { Coupons: 'Twice. Not on gift cards.' })
})

test('a new doc still being written after it was saved goes on as that doc', async () => {
    const files: Record<string, string> = {}
    const received = fakeMain(files)
    const drafts = new DocDrafts()
    const draft = type(drafts, { ...startNewDraft(drafts, 'own'), title: 'Gift cards', text: 'One' })
    const saving = saveDraft('p', drafts, draft)
    type(drafts, { ...draft, title: 'Gift cards and vouchers' })
    const { draft: rest } = await saving
    assert.deepEqual([...drafts], [['Gift cards', rest]])
    await saveDraft('p', drafts, rest)
    assert.deepEqual(files, { 'Gift cards and vouchers': 'One' })
    assert.deepEqual(received.map(({ previous }) => previous), [undefined, { title: 'Gift cards', text: 'One' }])
})

test('undoing a change while it is being saved is a change too', async () => {
    fakeMain({ [A.title]: A.text })
    const { drafts, draft } = editA({ text: 'Twice.' })
    const saving = saveDraft('p', drafts, draft)
    // 改回了原来的样子，但这时文件里已经是 Twice. 了
    type(drafts, { ...draft, text: A.text })
    assert.deepEqual(await saving, { done: false, draft: { previous: { ...A, text: 'Twice.' }, ...A } })
    assert.equal(findUnsaved(drafts, A)?.text, A.text)
})

test('everything typed is kept when saving fails', async (t) => {
    const files = { [A.title]: A.text, Coupons: '' }
    fakeMain(files)
    const { drafts, draft } = editA({ title: 'Coupons' })
    const saving = saveDraft('p', drafts, draft)
    const latest = type(drafts, { ...draft, text: 'Twice.' })
    assert.deepEqual(await saving, { done: false, draft: { ...latest, problem: TAKEN } })
    assert.deepEqual([...drafts], [[A.title, { ...latest, problem: TAKEN }]])
    assert.deepEqual(files, { [A.title]: A.text, Coupons: '' })

    // 主进程出错时，invoke 会抛出错误
    t.mock.method(console, 'error', () => {})
    Object.assign(globalThis, { window: { agentHome: { saveDoc: () => Promise.reject(new Error('Broken')) } } })
    const failed = await saveDraft('p', drafts, latest)
    assert.deepEqual(failed, { done: false, draft: { ...latest, problem: { ok: false, error: 'This doc could not be saved. Try again.' } } })
})

test('a doc changed outside is not replaced until the user says so', async () => {
    const files = { [A.title]: 'Changed outside.' }
    const received = fakeMain(files)
    const { drafts, draft } = editA({ text: 'Twice.' })
    const first = await saveDraft('p', drafts, draft)
    const second = await saveDraft('p', drafts, first.draft)
    for (const refused of [first, second]) assert.deepEqual(refused, { done: false, draft: { ...draft, problem: CHANGED } })
    assert.deepEqual(files, { [A.title]: 'Changed outside.' })

    assert.equal((await saveDraft('p', drafts, second.draft, true)).done, true)
    assert.deepEqual(files, { [A.title]: 'Twice.' })
    assert.deepEqual(received.at(-1)?.previous, { title: A.title, text: 'Changed outside.' })
})

test('saving anyway creates the doc again when it was deleted outside', async () => {
    const files: Record<string, string> = { Other: '' }
    const received = fakeMain(files)
    const { drafts, draft } = editA({ text: 'Twice.' })
    const refused = await saveDraft('p', drafts, draft)
    assert.equal(refused.draft.problem, CHANGED)
    assert.equal((await saveDraft('p', drafts, refused.draft, true)).done, true)
    assert.deepEqual(files, { Other: '', [A.title]: 'Twice.' })
    assert.deepEqual(received.at(-1), { doc: { title: A.title, text: 'Twice.' }, previous: undefined })
})

test('the conflict is still there when saving anyway fails for another reason', async () => {
    const files = { [A.title]: 'Changed outside.', Coupons: '' }
    fakeMain(files)
    const { drafts, draft } = editA({ title: 'Coupons', text: 'Twice.' })
    const refused = await saveDraft('p', drafts, draft, true)
    assert.equal(refused.draft.problem, TAKEN)
    const renamed = type(drafts, changeTitle(refused.draft, 'My coupons'))
    assert.equal((await saveDraft('p', drafts, renamed)).draft.problem, CHANGED)
    assert.deepEqual(files, { [A.title]: 'Changed outside.', Coupons: '' })
})

test('saving without a change writes nothing', async () => {
    // 别处改过也一样：自己什么都没改，没有要选的，看到的就是那边的
    for (const text of [A.text, 'Changed outside.']) {
        const files = { [A.title]: text }
        const received = fakeMain(files)
        const { drafts, draft } = editA({ title: `${A.title} ` })
        const saved = await saveDraft('p', drafts, draft)
        assert.deepEqual([saved.done, draftKey(saved.draft)], [true, A.title])
        assert.equal(drafts.size, 0)
        assert.deepEqual([files, received], [{ [A.title]: text }, []])
    }
})

test('saving without a change still asks when the doc was deleted outside', async () => {
    const files: Record<string, string> = {}
    fakeMain(files)
    const { drafts, draft } = editA({})
    const refused = await saveDraft('p', drafts, draft)
    assert.deepEqual([refused.done, refused.draft.problem], [false, CHANGED])
    assert.equal((await saveDraft('p', drafts, refused.draft, true)).done, true)
    assert.deepEqual(files, { [A.title]: A.text })
})

test('what is typed while an unchanged doc is looked up is kept', async () => {
    const files = { [A.title]: A.text }
    fakeMain(files)
    const { drafts, draft } = editA({})
    const saving = saveDraft('p', drafts, draft)
    type(drafts, { ...draft, text: 'Twice.' })
    assert.deepEqual(await saving, { done: false, draft: { previous: A, title: A.title, text: 'Twice.' } })
    assert.equal(findUnsaved(drafts, A)?.text, 'Twice.')
})

test('the list can wait for a save that is still going on', async () => {
    const files = { [A.title]: A.text }
    fakeMain(files)
    const { drafts, draft } = editA({ text: 'Twice.' })
    void saveDraft('p', drafts, draft)
    assert.equal(findUnsaved(drafts, A), draft)
    await drafts.saving
    assert.equal(findUnsaved(drafts, A), undefined)
    assert.deepEqual(files, { [A.title]: 'Twice.' })
})

test('without sharing, drafts are still kept by title alone', () => {
    const { drafts } = editA({ text: 'Twice.' })
    startNewDraft(drafts, 'own')
    assert.deepEqual([...drafts.keys()], [A.title, ''])
    assert.equal([...drafts.values()].some((draft) => 'shared' in draft || 'key' in draft), false)
})

test('a doc of your own and a shared one with the same title are written separately', async () => {
    const files = { [keyOf(A)]: A.text, [keyOf(TEAM_A)]: TEAM_A.text }
    const received = fakeMain(files)
    const { drafts, draft: own } = editA({ text: 'Mine.' })
    const { draft: team } = editTeamA({ text: 'Ours.' }, drafts)
    assert.deepEqual([findUnsaved(drafts, A), findUnsaved(drafts, TEAM_A)], [own, team])

    const saved = await saveDraft('p', drafts, team)
    assert.deepEqual([saved.done, saved.draft.previous], [true, { ...TEAM_A, text: 'Ours.' }])
    assert.deepEqual(files, { [keyOf(A)]: A.text, [keyOf(TEAM_A)]: 'Ours.' })
    assert.deepEqual(received, [{ doc: { ...TEAM_A, text: 'Ours.' }, previous: TEAM_A }])
    assert.deepEqual([findUnsaved(drafts, A), findUnsaved(drafts, TEAM_A)], [own, undefined])

    // 自己的那篇在别处被改过，留哪一份看的也是自己的
    files[keyOf(A)] = 'Changed outside.'
    const refused = await saveDraft('p', drafts, own)
    assert.equal((await saveDraft('p', drafts, refused.draft, true)).done, true)
    assert.deepEqual(files, { [keyOf(A)]: 'Mine.', [keyOf(TEAM_A)]: 'Ours.' })
})

test('there is one new doc on each side', async () => {
    const files: Record<string, string> = {}
    fakeMain(files)
    const drafts = new DocDrafts()
    const own = type(drafts, { ...startNewDraft(drafts, 'own'), title: 'Test shop' })
    const team = type(drafts, { ...startNewDraft(drafts, 'shared'), title: 'Gift cards', text: 'One' })
    assert.deepEqual([startNewDraft(drafts, 'own'), startNewDraft(drafts, 'shared')], [own, team])
    assert.deepEqual(unlistedDrafts(drafts, []), [own, team])

    // 存的时候又打了字，接着写的仍然是团队的
    const saving = saveDraft('p', drafts, team)
    type(drafts, { ...team, text: 'Two' })
    const { draft: rest } = await saving
    const previous: Doc = { title: 'Gift cards', text: 'One', shared: true }
    assert.deepEqual([findUnsaved(drafts, previous), rest], [rest, { title: 'Gift cards', text: 'Two', shared: true, previous }])
    assert.deepEqual([files, unlistedDrafts(drafts, [{ ...previous, updatedAt: 1 }])], [{ 'shared/Gift cards': 'One' }, [own]])
})

test('unsaved changes move with the doc, and come back when that is undone', async () => {
    const files: Record<string, string> = { [keyOf(A)]: A.text }
    const received = fakeMain(files)
    const { drafts, draft } = editA({ title: 'Coupons', text: 'Twice.' })
    const team = { title: A.title, shared: true } as const

    const moved = await moveWithDraft('p', drafts, { ...A, text: 'not sent' } as DocRef)
    assert.deepEqual(moved, { ok: true, doc: { ...team, updatedAt: 1 } })
    assert.deepEqual([...drafts], [[keyOf(team), { ...draft, shared: true, previous: { ...team, text: A.text } }]])

    assert.equal((await moveWithDraft('p', drafts, team)).ok, true)
    assert.deepEqual([...drafts], [[A.title, draft]])

    // 挪过去再存，存在那一边，也不会以为在别处被改过
    await moveWithDraft('p', drafts, A)
    const after = findUnsaved(drafts, team)
    assert.equal(after && (await saveDraft('p', drafts, after)).done, true)
    assert.deepEqual(files, { 'shared/Coupons': 'Twice.' })
    assert.deepEqual(received, [{ doc: { title: 'Coupons', text: 'Twice.', shared: true }, previous: { ...team, text: A.text } }])
})

test('unsaved changes stay where they are when the doc could not be moved', async (t) => {
    fakeMain({ [keyOf(A)]: A.text, [keyOf(TEAM_A)]: TEAM_A.text })
    const { drafts, draft } = editA({ text: 'Twice.' })
    assert.equal(await moveWithDraft('p', drafts, A), TAKEN)
    assert.deepEqual([...drafts], [[A.title, draft]])

    t.mock.method(console, 'error', () => {})
    Object.assign(globalThis, { window: { agentHome: { moveDoc: () => Promise.reject(new Error('Broken')) } } })
    assert.deepEqual(await moveWithDraft('p', drafts, A), { ok: false, error: 'This doc could not be moved. Try again.' })
    assert.deepEqual([...drafts], [[A.title, draft]])
})

test('moving a doc does not touch what was written for another doc with that title', async () => {
    // 团队的那篇在别处被删掉了，写了一半的还在
    fakeMain({ [keyOf(A)]: A.text })
    const { drafts } = editTeamA({ text: 'Ours.' })
    editA({ text: 'Mine.' }, drafts)
    const result = await moveWithDraft('p', drafts, A)
    assert.equal(findUnsaved(drafts, TEAM_A)?.text, 'Mine.')
    const rest = unlistedDrafts(drafts, result.ok ? [result.doc] : [])
    assert.deepEqual(rest.map(({ key: _, ...draft }) => draft), [{ title: A.title, text: 'Ours.', shared: true }])
})

test('the list can wait for a move that is still going on', async () => {
    fakeMain({ [keyOf(A)]: A.text })
    const { drafts } = editA({ text: 'Twice.' })
    void moveWithDraft('p', drafts, A)
    await drafts.saving
    assert.deepEqual([findUnsaved(drafts, A), findUnsaved(drafts, TEAM_A)?.text], [undefined, 'Twice.'])
})

test('what was written for shared docs becomes your own when the project stops sharing', async () => {
    const { drafts, draft: own } = editA({ text: 'Mine.' })
    editTeamA({ text: 'Ours.' }, drafts)
    startDraft(drafts, { title: 'Only opened', text: '', shared: true })
    const added = type(drafts, { ...startNewDraft(drafts, 'own'), title: 'Test shop' })
    type(drafts, { ...startNewDraft(drafts, 'shared'), title: 'Gift cards', text: 'One', problem: TAKEN })

    keepAsOwn(drafts)
    assert.deepEqual([findUnsaved(drafts, A), startNewDraft(drafts, 'own')], [own, added])
    const rest = () => unlistedDrafts(drafts, [{ title: A.title, updatedAt: 1 }])
    const [, team, teamNew] = rest()
    assert.ok(team && teamNew)
    assert.deepEqual(rest().map(({ title, text, shared, previous, problem }) => [title, text, shared, previous, problem]), [
        ['Test shop', '', undefined, undefined, undefined],
        [A.title, 'Ours.', undefined, undefined, undefined],
        ['Gift cards', 'One', undefined, undefined, undefined],
    ])
    // 再读一次列表也不变
    keepAsOwn(drafts)
    assert.deepEqual(rest(), [added, team, teamNew])

    // 接着写，再存成自己新的一篇，别的不受影响
    const files: Record<string, string> = { [keyOf(A)]: A.text }
    const received = fakeMain(files)
    const renamed = type(drafts, changeTitle(team, 'Team coupon rules'))
    assert.equal((await saveDraft('p', drafts, renamed)).done, true)
    assert.deepEqual(received, [{ doc: { title: 'Team coupon rules', text: 'Ours.' }, previous: undefined }])
    assert.deepEqual(rest(), [added, teamNew])
})

test('what was written for shared docs that stopped being shared does not end up in one shared later', () => {
    const { drafts } = editTeamA({ text: 'Ours.' })
    keepAsOwn(drafts)
    // 又共享了，团队的那篇还在
    assert.equal(findUnsaved(drafts, TEAM_A), undefined)
    editTeamA({ text: 'Again.' }, drafts)
    keepAsOwn(drafts)
    assert.deepEqual(unlistedDrafts(drafts, []).map(({ text }) => text), ['Ours.', 'Again.'])
})

test('what was written for one repository does not end up in another one', () => {
    const drafts = new DocDrafts()
    enterFolder(drafts, '/shop')
    const own = type(drafts, { ...startDraft(drafts, A), text: 'Mine.' })
    editTeamA({ text: 'Ours.' }, drafts)
    type(drafts, { ...startNewDraft(drafts, 'shared'), title: 'Gift cards', text: 'One' })
    // 再打开一次页面，还是同一个文件夹
    enterFolder(drafts, '/shop')
    assert.equal(findUnsaved(drafts, TEAM_A)?.text, 'Ours.')

    enterFolder(drafts, '/other')
    assert.equal(findUnsaved(drafts, TEAM_A), undefined)
    assert.equal(startNewDraft(drafts, 'shared').text, '')
    assert.equal(findUnsaved(drafts, A), own)
    assert.deepEqual(unlistedDrafts(drafts, [{ title: A.title, updatedAt: 1 }]).map(({ title, text, shared, previous }) => [title, text, shared, previous]), [
        [A.title, 'Ours.', undefined, undefined],
        ['Gift cards', 'One', undefined, undefined],
    ])
})

test('what you wrote stays visible when the shared doc cannot be opened', async () => {
    const { drafts, draft } = editTeamA({ text: 'Ours.' })
    const info: DocInfo = { title: A.title, updatedAt: 1, shared: true }
    assert.deepEqual(unlistedDrafts(drafts, [info]), [])
    assert.deepEqual(unlistedDrafts(drafts, [{ ...info, problem: 'conflict' }]), [draft])
    // 团队的整个没读出来，列表里只有自己的，其中一篇还重名
    assert.deepEqual(unlistedDrafts(drafts, [{ title: A.title, updatedAt: 1 }]), [draft])
})

test('saving anyway does not take a doc for deleted when the shared docs cannot be read', async (t) => {
    t.mock.method(console, 'error', () => {})
    const saves: (Doc | undefined)[] = []
    const agentHome: Pick<AgentHomeApi, 'listDocs' | 'readDoc' | 'saveDoc'> = {
        listDocs: async () => ({ items: [], sharing: true, sharedFailed: true }),
        readDoc: () => assert.fail('it cannot be read'),
        saveDoc: async (_projectId, doc, previous) => {
            saves.push(previous)
            return { ok: true, doc: { ...doc, updatedAt: 2 } }
        },
    }
    Object.assign(globalThis, { window: { agentHome } })
    const { drafts, draft } = editTeamA({ text: 'Ours.' })
    const { draft: next, done } = await saveDraft('p', drafts, { ...draft, problem: CHANGED }, true)
    assert.deepEqual([done, next.problem, next.text], [false, { ok: false, error: 'This doc could not be saved. Try again.' }, 'Ours.'])
    assert.equal(findUnsaved(drafts, TEAM_A), next)
    // 没有 previous 就是新建
    assert.deepEqual(saves, [])
})

test('a doc with a merge conflict is never reported as saved', async () => {
    const conflict = { ok: false, error: 'It has a merge conflict.' } as const
    const saves: (Doc | undefined)[] = []
    const agentHome: Pick<AgentHomeApi, 'listDocs' | 'readDoc' | 'saveDoc'> = {
        listDocs: async () => ({ items: [{ title: A.title, updatedAt: 1, shared: true, problem: 'conflict' }], sharing: true }),
        readDoc: () => assert.fail('it cannot be read'),
        saveDoc: async (_projectId, _doc, previous) => {
            saves.push(previous)
            return conflict
        },
    }
    Object.assign(globalThis, { window: { agentHome } })
    const { drafts, draft } = editTeamA({})
    assert.equal((await saveDraft('p', drafts, draft)).draft.problem, conflict)
    assert.equal((await saveDraft('p', drafts, { ...draft, text: 'Ours.' }, true)).draft.problem, conflict)
    assert.deepEqual(saves, [TEAM_A, TEAM_A])
})
