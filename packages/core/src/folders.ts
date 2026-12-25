import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

/** child 是否在 parent 里面（不含两者相同）。两个都要是完整路径 */
export function isInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child)
    // 只有 '..' 本身或 '../' 开头才是在外面；'..config' 这样的文件夹名是合法的。
    // 不能用 startsWith(parent) 判断：'app-old' 也以 'app' 开头，但不在它里面
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/**
 * 两个路径是不是同一个文件夹。写法可能不一样：项目里存的是用户选的，可能经过符号链接；
 * 恢复的会话存的是 agent 报告的真实路径。写法不同、又有一个找不到时，当作不是
 */
export async function isSameFolder(a: string, b: string): Promise<boolean> {
    if (a === b) return true
    const [first, second] = await Promise.all([realFolder(a), realFolder(b)])
    return first !== null && first === second
}

/**
 * 检查一个项目的几个文件夹，返回和传入顺序一一对应的说明，没问题的是 null。
 * 说明可以直接给用户看。重叠只记在后加的那个上，先加的不算有问题。
 *
 * @param dataDir App 自己存数据的地方（~/.agent-home），项目的文件夹不能和它重叠：
 *   在它里面的话，删除项目时会把用户的文件一起删掉；包含它的话，agent 不经用户同意就能改项目的记忆等资产
 */
export async function checkFolders(folders: string[], dataDir: string): Promise<(string | null)[]> {
    // 先换成真实路径再比较：两个不同的路径可能通过符号链接指向同一个地方；
    // macOS 和 Windows 的路径不分大小写，realpath 也会换成实际的写法。找不到的是 null
    const real = await Promise.all(folders.map((folder) => realFolder(folder)))
    // 第一次使用时 dataDir 还没建，换不成真实路径，就用原来的
    const reserved = (await realFolder(dataDir)) ?? dataDir
    return folders.map((folder, index) => {
        const current = real[index]
        if (!current) return `${path.basename(folder)} could not be found. It may have been moved or renamed.`
        if (current === reserved || isInside(current, reserved)) return `${path.basename(folder)} is where Agent Home keeps its own data. Choose another folder.`
        if (isInside(reserved, current)) return `${path.basename(folder) || folder} contains the folder where Agent Home keeps its own data. Choose a folder inside it instead.`
        for (let i = 0; i < index; i++) {
            const other = real[i]
            const otherFolder = folders[i]
            if (!other || !otherFolder) continue
            if (other === current) return `${path.basename(folder)} is already in this project.`
            if (isInside(current, other)) return overlap(folder, otherFolder)
            if (isInside(other, current)) return overlap(otherFolder, folder)
        }
        return null
    })
}

function overlap(inner: string, outer: string): string {
    return `${path.basename(inner)} is inside ${path.basename(outer)}, which is also in this project. Remove one of them.`
}

async function realFolder(folder: string): Promise<string | null> {
    if (!path.isAbsolute(folder)) return null
    try {
        const real = await realpath(folder)
        return (await stat(real)).isDirectory() ? real : null
    } catch {
        return null
    }
}
