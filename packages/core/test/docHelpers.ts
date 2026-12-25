import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { DocHistory, DocInfo } from '../src/doc.ts'
import type { DocWorkspace } from './helpers.ts'

/** 测试文档的历史用的小工具，docHistory.test.ts 和 docFaults.test.ts 共用。文件名不带 .test，所以不会被当成测试运行 */

/** 在 App 里保存一篇，一定要存得上。原来有的话算修改，from 是改名之前的标题 */
export async function save({ store, projectId, folder }: DocWorkspace, title: string, text: string, from = title): Promise<DocInfo> {
    // 不能用 existsSync 找文件：在不分大小写的磁盘上，只有大小写不同的也算找到
    const exists = existsSync(folder) && (await readdir(folder)).includes(`${from}.md`)
    const saved = await store.save(projectId, { title, text }, exists ? { title: from, text: await readFile(path.join(folder, `${from}.md`), 'utf8') } : undefined)
    assert.ok(saved.ok, JSON.stringify(saved))
    return saved.doc
}

/** 在 App 外面删掉一篇 */
export async function removeOutside({ folder }: DocWorkspace, title: string): Promise<void> {
    await rm(path.join(folder, `${title}.md`))
}

/** 把历史写成容易看的样子，最新的在前，比如 "2 outside Notes: the text"。恢复出来的，后面写着是第几版 */
export async function show({ historyFolder }: DocWorkspace, { id, versions }: DocHistory): Promise<string[]> {
    return Promise.all(
        versions.map(async ({ number, by, title, restored }) => {
            const text = await readFile(path.join(historyFolder, id, `${number}.md`), 'utf8')
            return `${number} ${by} ${title}: ${text}${restored === undefined ? '' : ` (version ${restored})`}`
        }),
    )
}

/** 一篇文档的历史，写成容易看的样子 */
export async function showDoc(opened: DocWorkspace, title: string): Promise<string[]> {
    return show(opened, await opened.store.readHistory(opened.projectId, { title }))
}

/** 删掉的每一篇，写成容易看的样子 */
export async function showDeleted(opened: DocWorkspace): Promise<string[][]> {
    return Promise.all((await opened.store.listDeleted(opened.projectId)).map((history) => show(opened, history)))
}

/** 文件夹里现在有哪些文件，标题和内容。写到一半的临时文件也会在里面 */
export async function readDocs(folder: string): Promise<Record<string, string>> {
    const names = await readdir(folder)
    return Object.fromEntries(await Promise.all(names.map(async (name) => [name.replace(/\.md$/, ''), await readFile(path.join(folder, name), 'utf8')] as const)))
}
