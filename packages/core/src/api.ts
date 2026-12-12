/**
 * 网页里 window.agentHome 的约定：preload 按它把功能放到桥上，界面按它调用。
 * 改这个类型就是改界面和主进程之间的约定，preload、主进程、界面要一起改。
 *
 * 注意：它只检查 preload 交出去的对象长什么样，检查不到主进程实际回复了什么。
 * ipcRenderer.invoke 的返回类型是 Promise<any>，频道名也只是字符串，
 * 主进程回复的类型不对、或两边频道名写得不一样，typecheck 都发现不了。
 */
export type AgentHomeApi = {
    /** 当前系统，即 Node 的 process.platform：'darwin' 是 macOS，'win32' 是 Windows */
    platform: string
    /** 测试 IPC 是否走通，主进程回复 'pong' */
    ping: () => Promise<string>

    /**
     * 弹出系统的"选择文件夹"面板，返回选中文件夹的完整路径。
     * 用户点了取消时返回 null，这不是错误，调用方直接忽略就行。
     */
    pickFolder: () => Promise<string | null>
}
