import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** 保存数据时几处共用的小工具 */

/** 项目和 Bot 的 id 会用作文件名，只允许 randomUUID 的格式。id 来自网页，不检查的话 '../..' 会让我们读写或删除别处的文件 */
export const ID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export function isNotFound(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** 把数据写成 JSON 文件，写法见 writeText */
export async function writeJson(file: string, data: unknown): Promise<void> {
    await writeText(file, `${JSON.stringify(data, null, 4)}\n`)
}

/**
 * 写一个文件。先写到临时文件，写完再改名：改名是一步完成的，写到一半被强制结束时，
 * 原来的文件还是完整的；直接写的话会留下半截内容，以后就打不开了。
 * @param inRepository 写在用户的代码仓库里：权限用系统默认的，和别的代码一样；临时文件的名字用点开头，万一留下来也不会被当成内容
 */
export async function writeText(file: string, text: string | Uint8Array, inRepository = false): Promise<void> {
    const temporary = inRepository ? path.join(path.dirname(file), `.${randomUUID()}.tmp`) : `${file}.${randomUUID()}.tmp`
    try {
        await writeFile(temporary, text, inRepository ? {} : { mode: 0o600 })
        await rename(temporary, file)
    } catch (error) {
        // 比如磁盘满了。不清理的话，每重试一次就多一个残留的文件
        await rm(temporary, { force: true }).catch(() => {})
        throw error
    }
}
