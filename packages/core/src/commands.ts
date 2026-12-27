/**
 * 一条消息是不是 agent 的命令，比如 "/compact"。认法和 codex-acp 一样：不管大小写，斜杠前后可以有空格。
 * @param names agent 报来的命令，不在里面的只是普通的文字，比如 "/login 打不开"。没有给的话，斜杠后面是一个词就算，"/Users/…" 这样的路径不算
 */
export function matchesCommand(text: string, names?: string[]): boolean {
    const name = /^\s*\/\s*([\w-]+)(?=\s|$)/.exec(text)?.[1]?.toLowerCase()
    return name !== undefined && (names?.includes(name) ?? true)
}
