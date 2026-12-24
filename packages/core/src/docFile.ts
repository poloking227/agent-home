import { isUtf8 } from 'node:buffer'

/** 一篇文档的文件：叫什么名字、内容怎么看。docStore.ts 和 docHistory.ts 共用，两边要一样 */

export const nameOf = (title: string): string => `${title}.md`

/** 控制字符（比如换行）和另外两种换行符，会弄乱发给 agent 的列表。还有不成对的半个 emoji，存不进文件名 */
export const CONTROL_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u

/**
 * 把文件的内容变成文字，去掉 BOM。换行都换成 \n：界面的输入框会这样做，不统一的话，没改也会被当成改过。
 * 不是 UTF-8 的返回 undefined：照样读出来是一堆乱码，一保存原来的文字就没了
 */
export function toText(data: Uint8Array): string | undefined {
    return isUtf8(data) ? new TextDecoder().decode(data).replace(/\r\n?/g, '\n') : undefined
}

/** 两份内容算不算一样。只有换行或 BOM 不同的算一样，不是 UTF-8 的要每个字节都一样 */
export function isSameContent(a: Uint8Array, b: Uint8Array): boolean {
    const text = toText(a)
    return text === undefined ? Buffer.compare(a, b) === 0 : text === toText(b)
}
