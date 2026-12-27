import type { DeletedDoc, DocRef } from '@agent-home/core'
import { useState } from 'react'
import { folderName } from '../bridge'
import { draftKey, enterFolder, startDraft, type DocDraft, type DocDrafts } from '../docs/docDraft'
import { refOf } from '../docs/docRef'
import { sideOf, type Side } from '../memory/memoryEdit'
import { DeletedDocs } from './DeletedDocs'
import { DocEditor } from './DocEditor'
import { DocHistory } from './DocHistory'
import { DocList } from './DocList'
import { DocView } from './DocView'

type DocsPageProps = {
    projectId: string
    projectName: string
    /** 主文件夹，团队的文档在它里面 */
    mainFolder: string
    /** 项目里没保存的文档。App 替它留着，离开这个页面再回来还在。写的页面直接改它 */
    drafts: DocDrafts
    /** 从哪一页开始，从聊天里点了 bot 改过的文档时有。没有就是列表 */
    start?: DocsStart
}

/** 从聊天里点过来，直接打开的那一页。deleted 是这一篇已经删掉了，docs 是删掉的全部 */
export type DocsStart = { doc: DocRef; version?: number } | { deleted: DeletedDoc; docs: DeletedDoc[]; version?: number }

/**
 * 停在哪一页。returned 表示在别的页面做完一件事才来的（存好了、放弃了、恢复了、彻底删除了），不是点进来的。
 * 列表的 returned 是把焦点放到哪一组。
 * 后面两页是删掉的文档，docs 是全部，doc 是正在看的一篇。都是文档列表那里读到的，不再读；那里没有读出来时 docs 是 null
 */
type Place =
    | { page: 'list'; returned?: Side }
    | { page: 'open'; doc: DocRef; returned?: boolean }
    | { page: 'edit'; draft: DocDraft }
    | { page: 'history'; doc: DocRef; openVersion?: number }
    | { page: 'deleted'; docs: DeletedDoc[] | null; returned?: boolean }
    | { page: 'deleted-history'; doc: DeletedDoc; docs: DeletedDoc[]; openVersion?: number }

/** 有 version 的去历史里，并且展开那一版；没有的打开来看 */
function firstPlace(start: DocsStart | undefined): Place {
    if (!start) return { page: 'list' }
    if ('deleted' in start) return { page: 'deleted-history', doc: start.deleted, docs: start.docs, openVersion: start.version }
    return start.version === undefined ? { page: 'open', doc: start.doc } : { page: 'history', doc: start.doc, openVersion: start.version }
}

/** 项目的文档。平时从列表开始，点进去看一篇，再点 Edit 才能改，点 History 看以前的版本 */
export function DocsPage({ projectId, projectName, mainFolder, drafts, start }: DocsPageProps) {
    const repo = folderName(mainFolder)
    const [place, setPlace] = useState<Place>(() => {
        // 换了主文件夹会重新打开这个页面，见 App 的 teamKey
        enterFolder(drafts, mainFolder)
        return firstPlace(start)
    })
    const backToList = () => setPlace({ page: 'list' })
    const edit = (draft: DocDraft) => setPlace({ page: 'edit', draft })
    /** 做完一件事，从这一页去 next。保存、恢复这些要等一会儿，这期间已经去了别的页面的话，留在那里 */
    const leaveFor = (next: Place) => setPlace((now) => (now === place ? next : now))
    /** 存好了，或者恢复好了，去看这一篇 */
    const showResult = (doc: DocRef) => leaveFor({ page: 'open', doc, returned: true })

    /** 不写了：改的回到那一篇，新建的回到列表 */
    function discard(draft: DocDraft) {
        drafts.delete(draftKey(draft))
        setPlace(draft.previous ? { page: 'open', doc: refOf(draft.previous), returned: true } : { page: 'list', returned: sideOf(draft) })
    }

    /** 彻底删除了一篇，rest 是剩下的。一篇也不剩的话，没有 Deleted docs 可看，回到列表 */
    function handleDeletedForever(rest: DeletedDoc[]) {
        leaveFor(rest.length > 0 ? { page: 'deleted', docs: rest, returned: true } : { page: 'list', returned: 'own' })
    }

    switch (place.page) {
        case 'list':
            return (
                <DocList
                    projectId={projectId}
                    projectName={projectName}
                    repo={repo}
                    drafts={drafts}
                    returned={place.returned}
                    onOpen={(doc) => setPlace({ page: 'open', doc })}
                    onEdit={edit}
                    onOpenDeleted={(docs) => setPlace({ page: 'deleted', docs })}
                />
            )
        case 'open':
            return (
                <DocView
                    projectId={projectId}
                    doc={place.doc}
                    returned={place.returned}
                    onBack={backToList}
                    onHistory={() => setPlace({ page: 'history', doc: place.doc })}
                    onEdit={(doc) => edit(startDraft(drafts, doc))}
                    onGone={() => setPlace({ page: 'list', returned: sideOf(place.doc) })}
                />
            )
        case 'edit':
            return <DocEditor projectId={projectId} repo={repo} drafts={drafts} initialDraft={place.draft} onBack={backToList} onSaved={showResult} onDiscard={discard} />
        case 'history':
            return (
                <DocHistory
                    projectId={projectId}
                    repo={repo}
                    doc={place.doc}
                    openVersion={place.openVersion}
                    drafts={drafts}
                    onBack={backToList}
                    onUp={() => setPlace({ page: 'open', doc: place.doc })}
                    onRestored={showResult}
                />
            )
        case 'deleted':
            return (
                <DeletedDocs
                    projectId={projectId}
                    repo={repo}
                    initialDocs={place.docs}
                    returned={place.returned}
                    onBack={backToList}
                    onOpen={(doc, docs) => setPlace({ page: 'deleted-history', doc, docs })}
                />
            )
        case 'deleted-history':
            return (
                <DocHistory
                    projectId={projectId}
                    repo={repo}
                    doc={refOf({ title: place.doc.versions[0]?.title ?? '', shared: place.doc.shared })}
                    deleted={place.doc}
                    openVersion={place.openVersion}
                    drafts={drafts}
                    onBack={backToList}
                    onUp={() => setPlace({ page: 'deleted', docs: place.docs })}
                    onRestored={showResult}
                    onDeletedForever={() => handleDeletedForever(place.docs.filter(({ id }) => id !== place.doc.id))}
                />
            )
    }
}
