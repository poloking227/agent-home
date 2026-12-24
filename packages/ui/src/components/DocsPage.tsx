import { useState } from 'react'
import { draftKey, startDraft, type DocDraft, type DocDrafts } from '../docs/docDraft'
import { DocEditor } from './DocEditor'
import { DocList } from './DocList'
import { DocView } from './DocView'

type DocsPageProps = {
    projectId: string
    projectName: string
    /** 项目里没保存的文档。App 替它留着，离开这个页面再回来还在。写的页面直接改它 */
    drafts: DocDrafts
}

/** 停在哪一页。fromEditor 表示不写了才来的（保存好了或者放弃了），不是点进来的 */
type Place = { page: 'list'; fromEditor?: boolean } | { page: 'open'; title: string; fromEditor?: boolean } | { page: 'edit'; draft: DocDraft }

/** 项目的文档。总是从列表开始，点进去看一篇，再点 Edit 才能改 */
export function DocsPage({ projectId, projectName, drafts }: DocsPageProps) {
    const [place, setPlace] = useState<Place>({ page: 'list' })
    const backToList = () => setPlace({ page: 'list' })
    const edit = (draft: DocDraft) => setPlace({ page: 'edit', draft })

    /** 不写了：改的回到那一篇，新建的回到列表 */
    function discard(draft: DocDraft) {
        drafts.delete(draftKey(draft))
        setPlace(draft.previous ? { page: 'open', title: draft.previous.title, fromEditor: true } : { page: 'list', fromEditor: true })
    }

    switch (place.page) {
        case 'list':
            return (
                <DocList
                    projectId={projectId}
                    projectName={projectName}
                    drafts={drafts}
                    fromEditor={place.fromEditor}
                    onOpen={(title) => setPlace({ page: 'open', title })}
                    onEdit={edit}
                />
            )
        case 'open':
            return (
                <DocView
                    projectId={projectId}
                    title={place.title}
                    fromEditor={place.fromEditor}
                    onBack={backToList}
                    onEdit={(doc) => edit(startDraft(drafts, doc))}
                    onGone={() => setPlace({ page: 'list', fromEditor: true })}
                />
            )
        case 'edit':
            return (
                <DocEditor
                    projectId={projectId}
                    drafts={drafts}
                    initialDraft={place.draft}
                    onBack={backToList}
                    // 保存要等一会儿，这期间已经去了别的页面的话，留在那里
                    onSaved={(title) => setPlace((now) => (now === place ? { page: 'open', title, fromEditor: true } : now))}
                    onDiscard={discard}
                />
            )
    }
}
