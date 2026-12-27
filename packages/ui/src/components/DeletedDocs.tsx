import type { DeletedDoc } from '@agent-home/core'
import { useState } from 'react'
import { listDeletedDocs } from '../bridge'
import { describeDeleted } from '../docs/docVersion'
import { DocHeader } from './DocHeader'
import { DocRow } from './DocList'
import { EmptyState } from './EmptyState'

type DeletedDocsProps = {
    projectId: string
    /** 主文件夹的名字，团队的文档在它里面 */
    repo: string
    /** 文档列表那里读到的，最近删的在前。null 是没有读出来，在这里说明，可以再读一次 */
    initialDocs: DeletedDoc[] | null
    /** 刚彻底删除了一篇回来的。那里的按钮没了，所以把焦点放到第一篇上 */
    returned?: boolean
    onBack: () => void
    /** docs 是全部，看完回到这里时还要用 */
    onOpen: (doc: DeletedDoc, docs: DeletedDoc[]) => void
}

/** 删掉的文档。点一行看它的历史，在那里找回或者彻底删除 */
export function DeletedDocs({ projectId, repo, initialDocs, returned, onBack, onOpen }: DeletedDocsProps) {
    const [docs, setDocs] = useState(initialDocs)

    /** 再读一次。其实一篇也没有的话，没有什么可看的，回到列表 */
    async function reload() {
        try {
            const loaded = await listDeletedDocs(projectId)
            if (loaded.length > 0) setDocs(loaded)
            else onBack()
        } catch (error) {
            console.error('[docs] loading the deleted docs failed:', error)
        }
    }

    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <DocHeader title="Deleted docs" onBack={onBack} />
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                {docs === null ? (
                    <div className="flex min-h-full flex-col">
                        <EmptyState title="Deleted docs could not be loaded" action="Try again" onAction={() => void reload()}>
                            They are still on this computer. Check that you can open the .agent-home folder in your home folder.
                        </EmptyState>
                    </div>
                ) : (
                    <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                        <p className="text-ink-2">Bots can no longer read these docs. Open one to see its history, restore it, or delete it forever.</p>
                        <div className="overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t">
                            {docs.map((doc, index) => (
                                <DocRow key={doc.id} title={doc.versions[0]?.title ?? ''} date={describeDeleted(doc, repo)} autoFocus={returned && index === 0} onOpen={() => onOpen(doc, docs)} />
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </main>
    )
}
