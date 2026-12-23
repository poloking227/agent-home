/** 菜单里的一项：一个模型，或者一种推理强度。都由 agent 提供，我们不写死有哪些模型，agent 出了新模型会自动出现 */
export type ModelChoice = {
    /** 切换时传回去的标识，比如 'gpt-6.3-astra' */
    id: string
    /** 显示的名字，比如 '6.3 Astra' */
    label: string
    description?: string
}

/** 一个可选的模型。efforts 是它支持的推理强度，还没选它就能知道，设定 bot 时要用；问不到时没有 */
export type AgentModel = ModelChoice & { efforts?: ModelChoice[] }

/** 一个会话的模型设置：有哪些可选，现在选的是哪个 */
export type ModelSettings = {
    models: AgentModel[]
    /** 当前模型的 id */
    modelId: string
    /** 当前模型支持的推理强度。不同模型支持的不一样，换模型后要用新的；模型不支持调节时是空数组 */
    efforts: ModelChoice[]
    /** 当前推理强度的 id，模型不支持调节时没有 */
    effortId?: string
}
