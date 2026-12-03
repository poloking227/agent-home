/** 权限请求里的一个选项，界面把它显示成一个按钮 */
export type PermissionOption = {
    /** 用户选中后，把这个 id 发回 core */
    id: string
    /** 按钮上显示的文字，由 agent 提供，比如 "Yes, proceed" */
    label: string
    /**
     * 选项的含义，界面按它决定按钮样式（允许 / 拒绝）。
     * 每次请求给出哪几种选项由 agent 决定，不一定四种都有。
     */
    kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

/**
 * agent 在一轮对话中发出的事件。
 * core 把 ACP 的各种消息翻译成这几种格式，界面只认这几种。
 */
export type AgentEvent =
    /**
     * agent 回复的一小段文字，不是完整消息。
     * 同一条回复会分成很多段陆续到达，它们的 messageId 相同，界面按顺序拼接。
     */
    | { type: 'message_delta'; messageId: string; text: string }
    /**
     * agent 调用了一个工具（读文件、运行命令等）。
     * 同一个 toolCallId 会出现多次，每次只是 status 变了，界面更新已有的那一条，不新增。
     */
    | {
          type: 'tool_call'
          toolCallId: string
          /** 给人看的描述，比如要运行的命令 */
          title: string
          status: 'pending' | 'in_progress' | 'completed' | 'failed'
      }
    /**
     * agent 要做某件事之前先征求用户同意，等用户选择后才会继续。
     * 用户的选择要连同 requestId 一起发回 core。
     */
    | {
          type: 'permission_request'
          requestId: string
          /** 要征求同意的操作，比如要运行的命令 */
          title: string
          options: PermissionOption[]
      }
    /**
     * 这一轮对话结束，界面可以让用户发下一条消息了。
     * 用户拒绝权限请求时，这一轮会直接以 'cancelled' 结束。
     */
    | { type: 'turn_end'; reason: 'end_turn' | 'cancelled' | 'error' }

/**
 * core 发给界面的事件：在 AgentEvent 外面包一层，标明它属于哪个会话。
 * 同时开着多个会话时，界面按 sessionId 把事件分给对应的聊天窗口。
 */
export type SessionEvent = {
    sessionId: string
    event: AgentEvent
}
