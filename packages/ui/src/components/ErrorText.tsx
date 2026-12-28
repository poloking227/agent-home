/**
 * 出错的说明，比如启动失败的原因。按原文显示，只有反引号里的命令用等宽字体。
 * 不能用 Markdown：里面可能有文件路径，像 _project_ 这样的文件夹名会被当成斜体，显示成别的名字。
 */
export function ErrorText({ text }: { text: string }) {
    // 按反引号切开后，第奇数段（从 0 数）就是反引号里面的
    return text.split('`').map((part, index) =>
        index % 2 === 1 ? (
            <code key={index} className="rounded-sm bg-hover px-1 py-0.5 font-mono text-code select-text">
                {part}
            </code>
        ) : (
            <span key={index} className="wrap-anywhere whitespace-pre-wrap select-text">
                {part}
            </span>
        ),
    )
}
