/**
 * 权限模式：agent 要做越权操作（联网、改工作目录以外的文件）时，由谁来批准。
 * 这是我们自己的叫法，和具体的 agent 无关。各家 agent 的叫法不同，由接入它的文件负责翻译（Codex 的在 codex.ts）。
 *
 * - ask：来问用户，界面显示权限卡片
 * - auto：由 agent 自己判断，一般不问用户
 * - full-access：不需要批准，什么都能直接做
 */
export const PERMISSION_MODES = ['ask', 'auto', 'full-access'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

/** 没有特别设定时用的权限模式，比如自带的 General。会话实际用的是哪个，界面从 createSession 的结果里得知 */
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'ask'

/** 检查一个值是不是合法的权限模式。网页传来的参数类型不可信，主进程用它检查 */
export function isPermissionMode(value: unknown): value is PermissionMode {
    return PERMISSION_MODES.some((mode) => mode === value)
}
