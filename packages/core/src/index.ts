/**
 * @agent-home/core — runs in the Electron main process (Node).
 * Will hold agent detection, session management and the ACP adapter.
 */
export const CORE_VERSION = '0.1.0'

export type { PermissionOption, AgentEvent, SessionEvent } from './event'

export type { AgentHomeApi } from './api'
