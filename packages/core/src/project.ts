/** 一个项目：长期存在的工作空间。概念和规则见 docs/PRODUCT.md */
export type Project = {
    /** 由主进程生成 */
    id: string
    name: string
    /** 文件夹的完整路径，至少一个，互不包含。第一个是主文件夹，命令默认在这里运行 */
    folders: string[]
    /**
     * 现在有没有和团队共享记忆。开着的话，团队的那些放在主文件夹的 .agents/agent-home 里，跟着代码走，自己的仍然只在这台电脑上。
     * 用户没有选过时，看主文件夹里有没有团队的内容，见 AgentHomeApi.hasSharedContent：队友共享以后，代码拉下来就自动用上
     */
    shared: boolean
}

/** 用户在新建或设置窗口里填的内容。没有 id 是新建，有 id 是修改已有的项目 */
export type ProjectDraft = {
    id?: string
    /** 可以是空的，保存时会用主文件夹的名字代替 */
    name: string
    folders: string[]
    /**
     * 窗口里显示的勾，不管用户点没点过都要给。怎么存由 core 决定：没有勾，而且本来就没有共享、主文件夹里也没有团队的内容时，
     * 不算用户选过不用，以后队友共享了照样自动用上；本来共享着、去掉了勾的，以后不再自动用。只改这个设定，不会动任何已有的记忆
     */
    shared: boolean
}

/** 保存的结果。用结果对象而不是抛异常，原因和 CreateSessionResult 一样：界面要直接显示原因 */
export type SaveProjectResult = { ok: true; project: Project } | { ok: false; error: string }
