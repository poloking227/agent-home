import type { Doc, DocInfo, DocRef, SaveDocResult } from '@agent-home/core'
import { listDocs, moveDoc, readDoc, saveDoc } from '../bridge.ts'
import { sideOf, type Side } from '../memory/memoryEdit.ts'
import { isSameDoc, keyOf, refOf } from './docRef.ts'

/** 标题最多多少个字，按 length 算。core 保存时也检查，界面不能引入它的运行时代码，所以各写一个，要和 core 的 docStore.ts 里的 MAX_TITLE_LENGTH 一致 */
export const MAX_TITLE_LENGTH = 80

/** 正在写、还没保存的一篇文档 */
export type DocDraft = {
    /** 开始改的时候读到的，新建的没有。保存时靠它发现文件在别处被改过，所以离开再回来接着写，也不能换成新读到的 */
    previous?: Doc
    title: string
    text: string
    /** 放在团队的那边，和 previous 的一样。没有就是自己的 */
    shared?: true
    /** 上次没保存成的原因，显示在标题下面 */
    problem?: Extract<SaveDocResult, { ok: false }>
    /** 原来那一篇已经存不回去了，变成新建的才有，见 keepAsNew。这样的可能有好几篇，都没有原来的标题，所以各起一个键 */
    key?: string
}

/** 一个项目里没保存的文档，每篇各留一份。键见 draftKey */
export class DocDrafts extends Map<string, DocDraft> {
    /** 最近一次保存或者挪动，成没成功都算做完，不会抛出错误。列表要等它做完再读：刚点了 Save 就离开的话，不等会看到保存之前的 */
    saving: Promise<unknown> = Promise.resolve()
    /** 上次用到这些时项目的主文件夹。团队的那些是写给它里面的仓库的，见 enterFolder */
    mainFolder?: string
}

/** 草稿在 DocDrafts 里的键：原来那一篇的键。新建的两边各有一份，当作标题是空的 */
export function draftKey({ previous, shared, key }: DocDraft): string {
    return key ?? keyOf(previous ?? { title: '', shared })
}

/** 有没有改了还没保存的内容。标题前后多打的空格不算，保存时会去掉 */
export function hasChanges({ previous, title, text }: DocDraft): boolean {
    const original = previous ?? { title: '', text: '' }
    // 用户自己放进来的文件，名字前后可能本来就有空格，所以原样的也要比一次
    return text !== original.text || (title !== original.title && title.trim() !== original.title)
}

export function canSave({ title }: DocDraft): boolean {
    return title.trim() !== ''
}

/** 某一篇没保存的内容。打开了没改，或者又改回原样的，不算 */
export function findUnsaved(drafts: DocDrafts, doc: DocRef): DocDraft | undefined {
    const draft = drafts.get(keyOf(doc))
    return draft && hasChanges(draft) ? draft : undefined
}

/**
 * 没保存的内容里，列表上没有能点开的文档的，要单独列出来，否则用户写的东西就找不回来了。除了新建的，还有：
 * 原来的文件在别处被删掉或者改了名的，正在合并冲突、点不开的，以及团队的整个没读出来的。
 */
export function unlistedDrafts(drafts: DocDrafts, docs: DocInfo[]): DocDraft[] {
    return [...drafts.values()].filter((draft) => hasChanges(draft) && !docs.some((doc) => !doc.problem && keyOf(doc) === draftKey(draft)))
}

/** 开始改 previous，它是刚读到的。上次没保存的还在就接着写，它的 previous 仍然是那时候的 */
export function startDraft(drafts: DocDrafts, previous: Doc): DocDraft {
    return resume(drafts, { ...refOf(previous), previous, text: previous.text })
}

/** 开始写新的一篇，放在 side 那边。那边上次新建的还没保存的话就接着写 */
export function startNewDraft(drafts: DocDrafts, side: Side): DocDraft {
    return resume(drafts, { ...refAt(side, ''), text: '' })
}

function refAt(side: Side, title: string): DocRef {
    return side === 'shared' ? { title, shared: true } : { title }
}

function resume(drafts: DocDrafts, fresh: DocDraft): DocDraft {
    const existing = drafts.get(draftKey(fresh))
    const draft = existing && hasChanges(existing) ? existing : fresh
    drafts.set(draftKey(draft), draft)
    return draft
}

/** 原来那一篇已经没有了，或者存不回去了，把写好的变成 side 那边新建的一篇。那边可能正好也有新建的，所以另外起一个键，两份都留着 */
function keepAsNew(drafts: DocDrafts, { title, text }: DocDraft, side: Side): void {
    let count = 1
    while (drafts.has(`new/${count}`)) count += 1
    const draft: DocDraft = { ...refAt(side, title), text, key: `new/${count}` }
    if (hasChanges(draft)) drafts.set(draftKey(draft), draft)
}

/**
 * 打开文档的页面时调用。主文件夹换过了的话，团队的没保存的内容是写给旧仓库的，不能接着存进新的里，都变成自己新建的，
 * 要给新仓库的话用户自己挪过去
 */
export function enterFolder(drafts: DocDrafts, mainFolder: string): void {
    if (drafts.mainFolder !== undefined && drafts.mainFolder !== mainFolder) keepAsOwn(drafts)
    drafts.mainFolder = mainFolder
}

/** 项目不再和团队共享了：团队的没保存的内容存不回去了，都变成自己新建的 */
export function keepAsOwn(drafts: DocDrafts): void {
    for (const [key, draft] of [...drafts]) {
        if (!draft.shared) continue
        drafts.delete(key)
        if (hasChanges(draft)) keepAsNew(drafts, draft, 'own')
    }
}

/** 把一篇挪到另一边，没保存的内容也跟过去。撤销就是把挪好的那一篇再挪一次。不会抛出错误 */
export function moveWithDraft(projectId: string, drafts: DocDrafts, doc: DocRef): Promise<SaveDocResult> {
    const moving = move(projectId, drafts, refOf(doc))
    drafts.saving = moving
    return moving
}

async function move(projectId: string, drafts: DocDrafts, from: DocRef): Promise<SaveDocResult> {
    const result = await moveDoc(projectId, from).catch((error: unknown): SaveDocResult => {
        console.error('[docs] moving failed:', error)
        return { ok: false, error: 'This doc could not be moved. Try again.' }
    })
    if (!result.ok) return result
    const to = refOf(result.doc)
    // 那边以前也有过同名的，在别处被删掉了，但是还有没保存的内容：不是这一篇的，不能接到它上面，也不能被盖掉
    const stray = findUnsaved(drafts, to)
    drafts.delete(keyOf(to))
    if (stray) keepAsNew(drafts, stray, sideOf(to))
    const draft = findUnsaved(drafts, from)
    drafts.delete(keyOf(from))
    if (draft?.previous) {
        const { shared: _, ...rest } = draft
        const moved: DocDraft = { ...rest, previous: { ...to, text: draft.previous.text }, ...(to.shared && { shared: true }) }
        drafts.set(draftKey(moved), moved)
    }
    return result
}

export function changeTitle(draft: DocDraft, title: string): DocDraft {
    return { ...clearProblem(draft), title }
}

/** 去掉没保存成的提示，改了标题或者正要再保存一次时用。文件在别处被改过的留着，要等用户选留哪一份 */
export function clearProblem(draft: DocDraft): DocDraft {
    return draft.problem?.changed ? draft : { ...draft, problem: undefined }
}

/** 保存以后的样子。done 表示都存好了；没存成，或者保存期间又打了字，就要接着写 draft */
type Saved = { draft: DocDraft; done: boolean }

/**
 * 保存一篇，并更新 drafts 里的那一份。不会抛出错误，没存成的原因在 draft.problem 里。
 * @param overwrite 文件在别处被改过也照样保存。只有用户点了 Save anyway 时是 true
 */
export function saveDraft(projectId: string, drafts: DocDrafts, draft: DocDraft, overwrite = false): Promise<Saved> {
    const saving = save(projectId, drafts, draft, overwrite)
    drafts.saving = saving
    return saving
}

async function save(projectId: string, drafts: DocDrafts, sent: DocDraft, overwrite: boolean): Promise<Saved> {
    const result = await write(projectId, sent, overwrite)
    // 等的时候用户可能又打了字，从这里开始用最新的
    const latest = drafts.get(draftKey(sent)) ?? sent
    if (!result.ok) {
        // previous 不变：冲突没解决之前再点 Save，仍然会发现文件在别处被改过
        const draft = { ...latest, problem: result }
        drafts.set(draftKey(draft), draft)
        return { draft, done: false }
    }
    // 接下来和刚存好的比。标题可能变了，新建的也有了标题，所以键也要换
    const saved = refOf(result.doc)
    const draft: DocDraft = { ...saved, previous: { ...saved, text: sent.text }, title: latest.title, text: latest.text }
    const done = !hasChanges(draft)
    drafts.delete(draftKey(sent))
    if (!done) drafts.set(draftKey(draft), draft)
    return { draft, done }
}

async function write(projectId: string, draft: DocDraft, overwrite: boolean): Promise<SaveDocResult> {
    const { previous, title, text, shared } = draft
    try {
        if (!overwrite && previous && !hasChanges(draft)) {
            // 没有改动就不写，日期也不变。但文件要还在：已经在别处被删掉的话接着往下走，让用户决定要不要存回去。正在合并冲突的也往下走，由 core 说明
            const doc = await findInfo(projectId, previous)
            if (doc && !doc.problem) return { ok: true, doc }
        }
        const expected = overwrite && previous ? await readCurrent(projectId, previous) : previous
        return await saveDoc(projectId, { ...refOf({ title, shared }), text }, expected)
    } catch (error) {
        console.error('[docs] saving failed:', error)
        return { ok: false, error: 'This doc could not be saved. Try again.' }
    }
}

/** 文件里现在的样子。已经不在了就没有，这时保存就是新建。正在合并冲突的读不了，原样返回：反正存不进去，由 core 说明 */
async function readCurrent(projectId: string, previous: Doc): Promise<Doc | undefined> {
    const doc = await findInfo(projectId, previous)
    if (doc?.problem) return previous
    return doc && { ...refOf(doc), text: await readDoc(projectId, refOf(doc)) }
}

/** 列表里的这一篇，已经不在了就没有。团队的整个没读出来时说不准在不在，抛出错误 */
async function findInfo(projectId: string, ref: DocRef): Promise<DocInfo | undefined> {
    const { items, sharedFailed } = await listDocs(projectId)
    if (ref.shared && sharedFailed) throw new Error('The shared docs could not be read.')
    return items.find((doc) => isSameDoc(doc, ref))
}
