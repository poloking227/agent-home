import type { DocRef } from './doc.ts'
import { isTaken, readTitles, type DocSide } from './docFolder.ts'
import { isSameFolder } from './folders.ts'
import type { StoredProject } from './projectStore.ts'
import { locate } from './teamFolder.ts'

/** 项目的文档分两边放：自己的在 App 的文件夹里，团队的在代码仓库里。这里是要用的在哪一边，只给 DocStore 用 */

/** 轮到这次读写时，项目是什么样子 */
export type Opened = {
    /** 项目存数据的文件夹 */
    projectFolder: string
    project: StoredProject
    sharing: boolean
    own: DocSide
}

/** bot 在哪个会话里写，用来决定放在哪一边、能不能动团队的 */
export type BotPlace = {
    /** 会话的主文件夹。项目后来换了的话，会话还在旧的里面工作，新仓库的文档它不能动 */
    mainFolder: string
    /** 是给谁的，看 bot 写明的 place 或者原因，见 projectTools.ts。会话启动时项目没有共享的话不会问它，没有这一项，当作 me */
    for?: 'team' | 'me'
}

/** 给用户看的，后面接着写没有做什么 */
export const NOT_SHARING = 'This project is not shared with a team any more'

/** 告诉 agent 的话 */
export const TEAM_UNREADABLE = 'The docs shared with the team could not be read, so nothing was saved. Tell the user.'
const OTHER_REPOSITORY = 'This doc belongs to a repository that this chat does not work in, so it was left as it is. Tell the user.'
/** 没有问过 bot 是给谁的会话，add_memory 也没有 place，不能提 */
const forTeam = (hasPlace: boolean): string =>
    `This doc is for the whole team, so it was left as it is. If what you want to save is only about the user, add a line for them with add_memory${hasPlace ? ' and the place "me"' : ''} instead.`

/** 找到团队的那一边，可能还没有建。读不出来，或者指到了仓库外面时抛出错误。项目要是共享着的 */
export async function locateTeam(folders: string[]): Promise<DocSide> {
    const { root, folder } = await locate(folders[0] ?? '', 'docs')
    return { folder, sharedIn: root }
}

/** 团队的那一边，和里面有哪些文档。读不出来时是 undefined：自己的照常能用 */
export async function openTeam({ project }: Opened): Promise<{ side: DocSide; titles: string[] } | undefined> {
    try {
        const side = await locateTeam(project.folders)
        return { side, titles: await readTitles(side.folder) }
    } catch (error) {
        console.warn('[doc-store] the shared docs could not be read:', error)
        return undefined
    }
}

/** 指明的那一篇在哪一边。项目没有共享时不能去看主文件夹，抛出错误 */
export async function sideOf({ project, sharing, own }: Opened, { shared }: DocRef): Promise<DocSide> {
    if (!shared) return own
    if (!sharing) throw new Error(`${NOT_SHARING}.`)
    return locateTeam(project.folders)
}

/** 另一边有没有叫这个名字的，side 是这一边。团队的读不出来时查不了，当作没有：不能因此连自己的也不让存 */
export async function isTakenOnOtherSide({ project, sharing, own }: Opened, side: DocSide, title: string): Promise<boolean> {
    if (!sharing) return false
    if (side.sharedIn !== undefined) return isTaken(own.folder, title)
    try {
        return await isTaken((await locateTeam(project.folders)).folder, title)
    } catch (error) {
        console.warn('[doc-store] the titles of the shared docs could not be checked:', error)
        return false
    }
}

/** 会话是不是在项目现在的主文件夹里工作 */
export const isWorkingIn = ({ mainFolder }: BotPlace, { project }: Opened): Promise<boolean> => isSameFolder(mainFolder, project.folders[0] ?? '')

/**
 * bot 要改的是哪一篇，不能改的话返回告诉它的原因。title 是列表里的文件名，所以先去掉 .md 来找；没有这一篇，才当成标题本身就带着 .md。
 * 两边都有时，写明是给团队的就用团队的，否则用自己的；只有团队的，没有写明就不让动：用户个人的事会写进代码仓库
 */
export async function findForBot(opened: Opened, title: string, place?: BotPlace): Promise<{ side: DocSide; title: string } | string> {
    const { own, sharing } = opened
    const team = sharing ? await openTeam(opened) : undefined
    const ownTitles = await readTitles(own.folder)
    for (const name of [title.replace(/\.md$/i, ''), title]) {
        const isOwn = ownTitles.includes(name)
        if (team?.titles.includes(name) && (place?.for === 'team' || !isOwn)) {
            if (place && !(await isWorkingIn(place, opened))) return OTHER_REPOSITORY
            return place?.for === 'team' ? { side: team.side, title: name } : forTeam(place?.for !== undefined)
        }
        if (isOwn) return { side: own, title: name }
    }
    return sharing && !team ? TEAM_UNREADABLE : 'There is no project doc with this title.'
}
