/** 一个项目：长期存在的工作空间。概念和规则见 docs/PRODUCT.md */
export type Project = {
    /** 由主进程生成 */
    id: string
    name: string
    /** 文件夹的完整路径，至少一个，互不包含。第一个是主文件夹，命令默认在这里运行 */
    folders: string[]
}

/** 用户在新建或设置窗口里填的内容。没有 id 是新建，有 id 是修改已有的项目 */
export type ProjectDraft = {
    id?: string
    /** 可以是空的，保存时会用主文件夹的名字代替 */
    name: string
    folders: string[]
}

/** 保存的结果。用结果对象而不是抛异常，原因和 CreateSessionResult 一样：界面要直接显示原因 */
export type SaveProjectResult = { ok: true; project: Project } | { ok: false; error: string }
