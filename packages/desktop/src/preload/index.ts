import { contextBridge, ipcRenderer } from 'electron'
import type { AgentHomeApi } from '@agent-home/core'

/**
 * 网页能用的全部功能：这个对象会出现在网页的 window.agentHome 上。
 * 网页不能直接用 Node 和 Electron，需要做的事都经过这里交给主进程。
 * 每加一个方法，主进程里要用 ipcMain.handle 登记同名频道。
 */
const api: AgentHomeApi = {
    /** 当前系统：'darwin' 是 macOS，'win32' 是 Windows */
    platform: process.platform,
    /** 测试用，返回主进程回复的 'pong'。invoke 返回的是 Promise，网页里要 await */
    ping: () => ipcRenderer.invoke('agent-home:ping'),

    /** 弹出选择文件夹面板，返回路径，取消时返回 null */
    pickFolder: () => ipcRenderer.invoke('agent-home:pick-folder'),
}

contextBridge.exposeInMainWorld('agentHome', api)
