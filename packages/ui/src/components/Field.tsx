import type { ReactNode } from 'react'

/** 窗口里的输入框、多行输入框和下拉框 */
export const INPUT = 'block w-full rounded-lg border border-line bg-page px-3 py-1.5 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-ink/45 disabled:text-ink-3'
/** 放在 Field 里的，和上面的名字隔开一点 */
export const FIELD = `mt-1.5 ${INPUT}`

/** 一项设定：上面是名字，下面是输入框。用 label 包住，点名字也能选中输入框 */
export function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="mt-4 block min-w-0 text-control text-ink-2">
            {label}
            {children}
        </label>
    )
}
