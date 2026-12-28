import { useLayoutEffect, useRef } from 'react'

/** git 或者提交前的检查说的原话，太长时在里面滚动。原因一般在最后，所以一开始就翻到底 */
export function CommandOutput({ text }: { text: string }) {
    const ref = useRef<HTMLPreElement>(null)
    useLayoutEffect(() => {
        if (ref.current) ref.current.scrollTop = ref.current.scrollHeight
    }, [text])
    return (
        <pre
            ref={ref}
            // 能滚动的要能用键盘选中，否则只用键盘的人看不全
            tabIndex={0}
            className="mt-2 max-h-30 overflow-auto rounded-lg bg-card px-3 py-2 font-mono text-code wrap-anywhere whitespace-pre-wrap text-ink select-text focus-visible:-outline-offset-2"
        >
            {text}
        </pre>
    )
}
