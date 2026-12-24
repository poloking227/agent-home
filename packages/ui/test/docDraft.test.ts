import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentHomeApi, Doc } from '@agent-home/core'
import { canSave, changeTitle, clearProblem, DocDrafts, draftKey, findUnsaved, hasChanges, saveDraft, startDraft, unlistedDrafts, type DocDraft } from '../src/docs/docDraft.ts'

const A: Doc = { title: 'Coupon rules', text: 'Once per customer.' }
const CHANGED = { ok: false, changed: true, error: 'Changed outside.' } as const
const TAKEN = { ok: false, error: 'Taken.' } as const

/** 假的主进程：files 是文件夹里的文档，保存的规则和 core 的 DocStore 一样，只写这里用得到的。返回每次保存时收到了什么 */
function fakeMain(files: Record<string, string>): { doc: Doc; previous?: Doc }[] {
    const received: { doc: Doc; previous?: Doc }[] = []
    const agentHome: Pick<AgentHomeApi, 'listDocs' | 'readDoc' | 'saveDoc'> = {
        listDocs: async () => Object.keys(files).map((title) => ({ title, updatedAt: 1 })),
        readDoc: async (_projectId, title) => files[title] ?? assert.fail(`${title} does not exist`),
        saveDoc: async (_projectId, doc, previous) => {
            received.push({ doc, previous })
            const title = doc.title.trim()
            if (title !== previous?.title && title in files) return TAKEN
            if (previous && files[previous.title] !== previous.text) return CHANGED
            if (previous) delete files[previous.title]
            files[title] = doc.text
            return { ok: true, doc: { title, updatedAt: 2 } }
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
function editA(change: Partial<Doc>): { drafts: DocDrafts; draft: DocDraft } {
    const drafts = new DocDrafts()
    return { drafts, draft: type(drafts, { ...startDraft(drafts, A), ...change }) }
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
    const added = type(drafts, { ...startDraft(drafts), title: 'Gift cards' })
    assert.equal(startDraft(drafts), added)
    assert.equal(findUnsaved(drafts, A.title), draft)
})

test('a doc that was opened but not changed leaves nothing behind', () => {
    const { drafts } = editA({})
    startDraft(drafts)
    assert.equal(findUnsaved(drafts, A.title), undefined)
    assert.deepEqual(unlistedDrafts(drafts, []), [])
    // 下次从新读到的开始
    const newer = { ...A, text: 'Changed outside.' }
    assert.deepEqual(startDraft(drafts, newer), { previous: newer, ...newer })
})

test('what you wrote is listed on its own when there is no file for it', () => {
    const { drafts, draft } = editA({ text: 'Twice.' })
    const added = type(drafts, { ...startDraft(drafts), text: 'No title yet' })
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
    const draft = type(drafts, { ...startDraft(drafts), title: 'Gift cards', text: 'One' })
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
    assert.equal(findUnsaved(drafts, A.title)?.text, A.text)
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
    assert.equal(findUnsaved(drafts, A.title)?.text, 'Twice.')
})

test('the list can wait for a save that is still going on', async () => {
    const files = { [A.title]: A.text }
    fakeMain(files)
    const { drafts, draft } = editA({ text: 'Twice.' })
    void saveDraft('p', drafts, draft)
    assert.equal(findUnsaved(drafts, A.title), draft)
    await drafts.saving
    assert.equal(findUnsaved(drafts, A.title), undefined)
    assert.deepEqual(files, { [A.title]: 'Twice.' })
})
