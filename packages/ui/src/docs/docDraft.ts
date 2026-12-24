import type { Doc, DocInfo, SaveDocResult } from '@agent-home/core'
import { listDocs, readDoc, saveDoc } from '../bridge.ts'

/** 标题最多多少个字，按 length 算。core 保存时也检查，界面不能引入它的运行时代码，所以各写一个，要和 core 的 docStore.ts 里的 MAX_TITLE_LENGTH 一致 */
export const MAX_TITLE_LENGTH = 80

/** 正在写、还没保存的一篇文档 */
export type DocDraft = {
    /** 开始改的时候读到的，新建的没有。保存时靠它发现文件在别处被改过，所以离开再回来接着写，也不能换成新读到的 */
    previous?: Doc
    title: string
    text: string
    /** 上次没保存成的原因，显示在标题下面 */
    problem?: Extract<SaveDocResult, { ok: false }>
}

/** 一个项目里没保存的文档，每篇各留一份。键是原来的标题，新建的那篇是空字符串 */
export class DocDrafts extends Map<string, DocDraft> {
    /** 最近一次保存，成没成功都算做完，不会抛出错误。列表要等它做完再读：刚点了 Save 就离开的话，不等会看到保存之前的 */
    saving: Promise<unknown> = Promise.resolve()
}

/** 草稿在 DocDrafts 里的键 */
export function draftKey({ previous }: DocDraft): string {
    return previous?.title ?? ''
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
export function findUnsaved(drafts: DocDrafts, title: string): DocDraft | undefined {
    const draft = drafts.get(title)
    return draft && hasChanges(draft) ? draft : undefined
}

/**
 * 没保存的内容里，列表上没有对应文档的，要单独列出来。除了新建的，还有原来的文件在别处被删掉或者改了名的，
 * 不列出来的话，用户写的东西就找不回来了。
 */
export function unlistedDrafts(drafts: DocDrafts, docs: DocInfo[]): DocDraft[] {
    return [...drafts.values()].filter((draft) => hasChanges(draft) && !docs.some(({ title }) => title === draftKey(draft)))
}

/** 开始写。previous 是刚读到的，新建时没有。上次没保存的还在就接着写，它的 previous 仍然是那时候的 */
export function startDraft(drafts: DocDrafts, previous?: Doc): DocDraft {
    const draft = findUnsaved(drafts, previous?.title ?? '') ?? { previous, title: previous?.title ?? '', text: previous?.text ?? '' }
    drafts.set(draftKey(draft), draft)
    return draft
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
    const draft: DocDraft = { previous: { title: result.doc.title, text: sent.text }, title: latest.title, text: latest.text }
    const done = !hasChanges(draft)
    drafts.delete(draftKey(sent))
    if (!done) drafts.set(draftKey(draft), draft)
    return { draft, done }
}

async function write(projectId: string, draft: DocDraft, overwrite: boolean): Promise<SaveDocResult> {
    const { previous, title, text } = draft
    try {
        if (!overwrite && previous && !hasChanges(draft)) {
            // 没有改动就不写，日期也不变。但文件要还在：已经在别处被删掉的话接着往下走，让用户决定要不要存回去
            const doc = (await listDocs(projectId)).find((item) => item.title === previous.title)
            if (doc) return { ok: true, doc }
        }
        const expected = overwrite && previous ? await readCurrent(projectId, previous.title) : previous
        return await saveDoc(projectId, { title, text }, expected)
    } catch (error) {
        console.error('[docs] saving failed:', error)
        return { ok: false, error: 'This doc could not be saved. Try again.' }
    }
}

/** 文件里现在的样子。已经不在了就没有，这时保存就是新建 */
async function readCurrent(projectId: string, title: string): Promise<Doc | undefined> {
    const docs = await listDocs(projectId)
    return docs.some((doc) => doc.title === title) ? { title, text: await readDoc(projectId, title) } : undefined
}
