import { contextBridge } from 'electron'

// The renderer reaches the main process only through this bridge.
// IPC methods (agents, sessions, prompts) will be added here.
contextBridge.exposeInMainWorld('agentHome', {
    platform: process.platform,
})
