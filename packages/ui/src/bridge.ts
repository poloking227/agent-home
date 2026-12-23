import type { AgentHomeApi, CreateSessionResult } from '@agent-home/core'

/**
 * 告诉 TypeScript：网页的 window 上有一个 agentHome，它符合 AgentHomeApi 的约定。
 * 这个对象是 preload 放上去的，ui 自己的代码里看不到它是怎么来的，所以要在这里声明。
 *
 * 写成可选（?:）是因为 ui 也会在普通浏览器里单独预览，那时没有 preload，window.agentHome 不存在。
 * 在 Electron 里它一定存在。
 */
declare global {
    interface Window {
        agentHome?: AgentHomeApi
    }
}

/**
 * 让用户选择一个文件夹作为工作目录，取消时返回 null。
 * 在 Electron 里弹出系统面板；在浏览器里预览时没有桥，直接返回一个假路径，方便调界面。
 */
export async function pickFolder(): Promise<string | null> {
    if (!window.agentHome) {
        return '/Users/demo/Projects/preview-project'
    }
    return window.agentHome.pickFolder()
}

/**
 * 在 cwd 里启动一个 agent 会话，要等几秒。
 * 在浏览器里预览时没有主进程，直接返回失败，界面会像真的启动失败那样显示这句话。
 */
export async function createSession(cwd: string): Promise<CreateSessionResult> {
    if (!window.agentHome) {
        return { ok: false, error: 'The browser preview cannot connect to an agent. Run pnpm dev and use the desktop window.' }
    }
    return window.agentHome.createSession(cwd)
}

/** 取路径的最后一段作为文件夹名，同时兼容 macOS 的 / 和 Windows 的 \ */
export function folderName(path: string): string {
    return path.split(/[\\/]/).filter((part) => part !== '').at(-1) ?? path
}
