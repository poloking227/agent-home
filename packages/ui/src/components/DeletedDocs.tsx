import type { DeletedDoc } from '@agent-home/core'
import { describeDeleted } from '../docs/docVersion'
import { DocHeader } from './DocHeader'
import { DocRow } from './DocList'

type DeletedDocsProps = {
    /** 文档列表那里读到的，至少有一篇，最近删的在前 */
    docs: DeletedDoc[]
    onBack: () => void
    onOpen: (doc: DeletedDoc) => void
}

/** 删掉的文档。点一行看它的历史，在那里找回或者彻底删除 */
export function DeletedDocs({ docs, onBack, onOpen }: DeletedDocsProps) {
    return (
        <main className="flex min-w-0 flex-1 flex-col">
            <DocHeader title="Deleted docs" onBack={onBack} />
            <div className="min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable_both-edges]">
                <div className="mx-auto flex max-w-180 flex-col gap-5 pt-7 pb-6">
                    <p className="text-ink-2">Bots can no longer read these docs. Open one to see its history, restore it, or delete it forever.</p>
                    <div className="overflow-hidden rounded-xl border border-line *:border-line *:not-first:border-t">
                        {docs.map((doc) => (
                            <DocRow key={doc.id} title={doc.versions[0]?.title ?? ''} date={describeDeleted(doc)} onOpen={() => onOpen(doc)} />
                        ))}
                    </div>
                </div>
            </div>
        </main>
    )
}
