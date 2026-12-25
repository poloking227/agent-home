import { isUtf8 } from 'node:buffer'

/** 一篇文档的文件：叫什么名字、内容怎么看。docStore.ts 和 docHistory.ts 共用，两边要一样 */

export const nameOf = (title: string): string => `${title}.md`

/** 一个文件名看起来是不是文档。点开头的是系统或编辑器自己用的 */
export const isDocName = (name: string): boolean => name.endsWith('.md') && !name.startsWith('.')

/** 控制字符（比如换行）和另外两种换行符，会弄乱发给 agent 的列表。还有不成对的半个 emoji，存不进文件名 */
export const CONTROL_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u

/**
 * 把文件的内容变成文字，去掉 BOM。换行都换成 \n：界面的输入框会这样做，不统一的话，没改也会被当成改过。
 * 不是 UTF-8 的返回 undefined：照样读出来是一堆乱码，一保存原来的文字就没了
 */
export function toText(data: Uint8Array): string | undefined {
    return isUtf8(data) ? new TextDecoder().decode(data).replace(/\r\n?/g, '\n') : undefined
}

/**
 * 把写好的文字变成要存的内容，换行和开头的 BOM 照 before 的样子。写进代码仓库时用：都换成 \n 的话，
 * 原来用 \r\n 的文件只改一个字，git 里也是整篇都变了，队友很容易合并冲突。两种换行混着的没法照着来，用 \n
 */
export function toDataLike(text: string, before: Uint8Array): Uint8Array {
    const old = new TextDecoder('utf-8', { ignoreBOM: true }).decode(before)
    const usesCrlf = old.includes('\r\n') && !/(^|[^\r])\n/.test(old)
    const lines = text.replace(/\r\n?/g, '\n')
    return Buffer.from((old.startsWith('\ufeff') ? '\ufeff' : '') + (usesCrlf ? lines.replaceAll('\n', '\r\n') : lines))
}

/** 两份内容算不算一样。只有换行或 BOM 不同的算一样，不是 UTF-8 的要每个字节都一样 */
export function isSameContent(a: Uint8Array, b: Uint8Array): boolean {
    const text = toText(a)
    return text === undefined ? Buffer.compare(a, b) === 0 : text === toText(b)
}
