import { join } from 'node:path'
import { app, BrowserWindow, shell, ipcMain, dialog, nativeTheme } from 'electron'
import { registerAgentHandlers } from './agents'
import { registerBotHandlers } from './bots'
import { registerDocHandlers } from './docs'
import { registerMemoryHandlers } from './memory'
import { registerProjectHandlers } from './projects'
import { registerMergeHandlers } from './merging'
import { registerPullRequestHandlers } from './pullRequests'
import { registerRepositoryHandlers } from './repositories'
import { closeBotSessions, closeProjectSessions, registerSessionHandlers } from './sessions'
import { registerSkillHandlers } from './skills'

function createWindow(): void {
    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: 800,
        minHeight: 500,
        show: false,
        // 网页画好之前露出的底色，和界面的页面底色一致（styles.css 的 --color-page），打开时不会闪
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#161617' : '#ffffff',
        // macOS 上隐藏标题栏，保留左上角的红绿灯按钮
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: true,
            contextIsolation: true,
        },
    })

    win.once('ready-to-show', () => win.show())

    // 外部链接用系统浏览器打开，不在 App 里打开。
    // 链接来自 agent 的回复，不可信：只放行网页和邮件。openExternal 什么地址都认，
    // 比如 file: 会直接运行本地程序，其他协议会唤起别的 App
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^(https?:|mailto:)/i.test(url)) {
            // 比如没有装邮件 App 时会失败。不记完整地址，里面可能有私人信息
            shell.openExternal(url).catch((error: unknown) => console.warn('[main] could not open an external link:', error))
        }
        return { action: 'deny' }
    })

    // 不允许窗口跳转到别的页面：preload 会给新页面也装上 window.agentHome，它就能启动 agent 了。
    // 地址不变的是刷新（开发时的热更新也会这样做），放行
    win.webContents.on('will-navigate', (event) => {
        if (event.url !== win.webContents.getURL()) event.preventDefault()
    })

    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (!app.isPackaged && devUrl) {
        void win.loadURL(devUrl)
    } else {
        void win.loadFile(join(__dirname, '../renderer/index.html'))
    }
}

app.whenReady().then(() => {
    /**
     * IPC 频道要在创建窗口之前登记好：网页一加载就可能发请求，晚了就没人接。
     * agent-home:ping 只用来验证 IPC 走通了，界面里没有用到它。
     */
    ipcMain.handle('agent-home:ping', () => {
        return 'pong'
    })

    /**
     * 新建会话时选择 agent 的工作目录。
     * 面板挂在发请求的那个窗口上，在 macOS 上会从标题栏滑下来。
     * 返回值要符合 AgentHomeApi.pickFolder 的约定（string | null），这里写错了 typecheck 查不出来。
     */
    ipcMain.handle('agent-home:pick-folder', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        // 正常使用时不会找不到窗口，真出现了说明程序有问题，报错让网页那边的 await 抛出
        if (!win) {
            throw new Error('Cannot find the window that sent the IPC message')
        }
        const { canceled, filePaths } = await dialog.showOpenDialog(win, {
            properties: ['openDirectory', 'createDirectory'],
        })
        if (canceled) {
            return null
        }
        return filePaths[0] ?? null
    })

    /** 会话相关的频道（创建会话、发消息、回答权限请求等）都在 sessions.ts 里登记 */
    registerSessionHandlers()
    /** 提交、推送和开 PR 的频道在 repositories.ts 里登记 */
    registerRepositoryHandlers()
    /** 看 PR 的检查和审查的频道在 pullRequests.ts 里登记 */
    registerPullRequestHandlers()
    registerMergeHandlers()
    /** 项目相关的频道在 projects.ts 里登记 */
    registerProjectHandlers(closeProjectSessions)
    /** bot 相关的频道在 bots.ts 里登记 */
    registerBotHandlers(closeBotSessions)
    /** 记忆相关的频道在 memory.ts 里登记 */
    registerMemoryHandlers()
    /** 文档相关的频道在 docs.ts 里登记 */
    registerDocHandlers()
    /** skill 相关的频道在 skills.ts 里登记 */
    registerSkillHandlers()
    /** agent 相关的频道在 agents.ts 里登记 */
    registerAgentHandlers()

    createWindow()
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
})

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
})
