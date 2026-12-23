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
 * 检查一个项目的几个文件夹，返回和传入顺序一一对应的说明，没问题的是 null。
 * 说明可以直接给用户看。重叠只记在后加的那个上，先加的不算有问题。
 */
export async function checkFolders(folders: string[]): Promise<(string | null)[]> {
    // 先换成真实路径再比较：两个不同的路径可能通过符号链接指向同一个地方；
    // macOS 和 Windows 的路径不分大小写，realpath 也会换成实际的写法。找不到的是 null
    const real = await Promise.all(folders.map((folder) => realFolder(folder)))
    return folders.map((folder, index) => {
        const current = real[index]
        if (!current) return `${path.basename(folder)} could not be found. It may have been moved or renamed.`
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
