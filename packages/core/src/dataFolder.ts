import { renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { isNotFound } from './storage.ts'

/** 用户目录下存数据的文件夹 */
const FOLDER = '.hutling'
/** 产品还没有名字时用的，是开发代号 */
const OLD_FOLDER = '.agent-home'

/**
 * 存过东西没有。全部数据都在 projects 里，见 ProjectStore；只看文件夹在不在的话，会把用户自己放在那里的东西当成数据。
 * 打不开的（比如没有权限）当成有，读项目时会说明打不开。当成没有的话，用户看到的是空的，以为项目全没了。
 */
function hasData(folder: string): boolean {
    try {
        return statSync(path.join(folder, 'projects')).isDirectory()
    } catch (error) {
        // ENOTDIR：folder 自己是一个文件
        return !isNotFound(error) && !(error instanceof Error && 'code' in error && error.code === 'ENOTDIR')
    }
}

/**
 * 找到 App 存数据的文件夹，返回完整路径，可能还不存在。启动时调用一次，要在读写任何数据之前。
 *
 * 数据还在旧的文件夹里时，把它改成现在的名字。改名是一步完成的，不会只搬过来一半。
 * - 两个都存过东西时用新的，旧的不动：分不清用户要的是哪一份，不能合并，更不能删。
 * - 没改成时（比如 Windows 上，里面的文件正被别的程序打开着）接着用旧的，下次启动再试。用新的话，用户会以为项目全没了。
 * @param home 用户目录
 */
export function findDataFolder(home: string): string {
    const folder = path.join(home, FOLDER)
    const old = path.join(home, OLD_FOLDER)
    if (hasData(folder) || !hasData(old)) return folder
    try {
        renameSync(old, folder)
        return folder
    } catch (error) {
        // 同时打开了两个 App，另一个刚刚改好
        if (hasData(folder)) return folder
        console.warn('[storage] could not rename the old data folder, still using it:', error)
        return old
    }
}
