import { join } from 'node:path'
import { app, BrowserWindow, shell, ipcMain } from 'electron'

function createWindow(): void {
    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: 800,
        minHeight: 500,
        show: false,
        backgroundColor: '#0a0a0a',
        // macOS: hide the title bar but keep the traffic lights.
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: true,
            contextIsolation: true,
        },
    })

    win.once('ready-to-show', () => win.show())

    // Open external links in the system browser instead of inside the app.
    win.webContents.setWindowOpenHandler(({ url }) => {
        void shell.openExternal(url)
        return { action: 'deny' }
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

    createWindow()
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
})

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
})
