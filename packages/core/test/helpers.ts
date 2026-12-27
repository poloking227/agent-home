import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { DocStore } from '../src/docStore.ts'
import { MemoryStore } from '../src/memoryStore.ts'
import { ProjectStore } from '../src/projectStore.ts'

/** 几个测试文件共用的准备工作。文件名不带 .test，所以不会被当成测试运行 */

export type Workspace = {
    /** 这次测试专用的临时目录，下面几个都在它里面 */
    root: string
    /** 相当于 ~/.agent-home，一开始不存在，和第一次使用时一样 */
    dataDir: string
    /** 相当于用户的代码文件夹 */
    app: string
    projects: ProjectStore
}

/** 每个测试用自己的临时目录，结束后删掉。绝不能用默认的位置，那是用户真实的数据 */
export async function createWorkspace(t: TestContext): Promise<Workspace> {
    const created = await mkdtemp(path.join(tmpdir(), 'agent-home-test-'))
    t.after(() => rm(created, { recursive: true, force: true }))
    // macOS 的临时目录本身是符号链接（/var → /private/var），换成真实路径，否则比较路径时会对不上
    const root = await realpath(created)
    const dataDir = path.join(root, 'data')
    const app = path.join(root, 'app')
    await mkdir(app)
    return { root, dataDir, app, projects: new ProjectStore(dataDir) }
}

/** 新建一个项目，返回它的 id。没有给 shared 就是没点过那个勾 */
export async function createProject({ projects, app }: Workspace, name = 'Shop', shared?: boolean): Promise<string> {
    const saved = await projects.save({ name, folders: [app], shared })
    if (!saved.ok) throw new Error(`Could not create the test project: ${saved.error}`)
    return saved.project.id
}

/** 不让预料之中的日志混进测试结果，返回一个函数，告诉你记了几次 */
export function muteConsole(t: TestContext, method: 'warn' | 'error'): () => number {
    const muted = t.mock.method(console, method, () => {})
    return () => muted.mock.callCount()
}

export type DocWorkspace = Workspace & {
    projectId: string
    store: DocStore
    /** 文档所在的文件夹，一开始不存在 */
    folder: string
    /** 历史所在的文件夹，一开始也不存在 */
    historyFolder: string
    titles: () => Promise<string[]>
}

/** 测试文档用的，已经建好了一个项目 */
export async function openProject(t: TestContext): Promise<DocWorkspace> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace)
    const store = new DocStore(workspace.projects)
    const projectFolder = path.join(workspace.dataDir, 'projects', projectId)
    return {
        ...workspace,
        projectId,
        store,
        folder: path.join(projectFolder, 'docs'),
        historyFolder: path.join(projectFolder, 'doc-history'),
        titles: async () => (await store.list(projectId)).items.map((doc) => doc.title),
    }
}

export type SharedDocWorkspace = DocWorkspace & {
    /** 团队的文档所在的文件夹，一开始不存在 */
    team: string
    /** 问过几次 git */
    asked: () => number
    /** 让假的 git 说这些文件还没有合并完。undefined 是问不到 git */
    setUnmerged: (files: string[] | undefined) => void
}

/** 测试共享的文档用的，项目已经打开了共享。不问真的 git，一开始哪个文件都没有冲突 */
export async function openSharedDocs(t: TestContext): Promise<SharedDocWorkspace> {
    const opened = await openProject(t)
    const saved = await opened.projects.save({ id: opened.projectId, name: 'Shop', folders: [opened.app], shared: true })
    if (!saved.ok) throw new Error(saved.error)
    let unmerged: string[] | undefined = []
    let count = 0
    const store = new DocStore(opened.projects, async () => {
        count++
        return unmerged
    })
    return {
        ...opened,
        store,
        titles: async () => (await store.list(opened.projectId)).items.map((doc) => doc.title),
        team: path.join(opened.app, '.agents', 'agent-home', 'docs'),
        asked: () => count,
        setUnmerged: (files) => (unmerged = files),
    }
}

/** 测试里用户的 git 名字。不能用真的去问 git，每台电脑上的设置不一样 */
export const YOU = 'poloking'

export type SharedWorkspace = Workspace & {
    projectId: string
    store: MemoryStore
    /** 自己的记忆，一开始不存在 */
    own: string
    /** 团队的记忆所在的文件夹，一开始也不存在 */
    team: string
}

/** 测试共享的记忆用的，已经建好了一个打开了共享的项目 */
export async function openShared(t: TestContext): Promise<SharedWorkspace> {
    const workspace = await createWorkspace(t)
    const projectId = await createProject(workspace, 'Shop', true)
    return {
        ...workspace,
        projectId,
        store: new MemoryStore(workspace.projects, async () => YOU),
        own: path.join(workspace.dataDir, 'projects', projectId, 'memory.md'),
        team: path.join(workspace.app, '.agents', 'agent-home', 'memory'),
    }
}

/** 直接写进文件夹里，和用户自己放进去的一样 */
export async function putFiles(folder: string, files: Record<string, string | Uint8Array>): Promise<void> {
    await mkdir(folder, { recursive: true })
    for (const [name, content] of Object.entries(files)) await writeFile(path.join(folder, name), content)
}

/** 用 t.mock 换掉 fs 的函数以后调用，测试结束时恢复。被测试的文件里 import 进来的名字不会自己跟着换 */
export function applyFsMocks(t: TestContext): void {
    syncBuiltinESMExports()
    t.after(() => {
        t.mock.restoreAll()
        syncBuiltinESMExports()
    })
}
