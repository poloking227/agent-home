import type { AgentInfo } from '@agent-home/core'
import { useEffect, useState } from 'react'
import codexLogo from '../assets/agents/codex.svg'
import { listAgents, shortPath } from '../bridge'

/**
 * 选择 bot 用哪个 agent，并显示它在本机的位置和版本。
 * 目前只有 Codex，所以固定选中它；以后有多个时每个一行，点了切换。
 */
export function AgentPicker() {
    /** null 表示还在查，查一次要几百毫秒。没查成时是空数组，只显示名字 */
    const [agents, setAgents] = useState<AgentInfo[] | null>(null)

    // 每次打开窗口都重新查，用户可能刚装好或者升级了
    useEffect(() => {
        let ignore = false
        listAgents()
            .catch((error: unknown): AgentInfo[] => {
                console.error('[agents] listing agents failed:', error)
                return []
            })
            .then((result) => {
                if (!ignore) setAgents(result)
            })
        return () => {
            ignore = true
        }
    }, [])

    const codex = agents?.find((agent) => agent.id === 'codex')
    const missing = codex !== undefined && codex.path === undefined

    return (
        <>
            <div className="mt-4 text-[13px] text-ink-2">Runs on</div>
            <div role="radiogroup" aria-label="Runs on" className="mt-1.5 overflow-hidden rounded-xl border border-line">
                <button type="button" role="radio" aria-checked="true" className="flex w-full items-center gap-2.5 bg-selected px-3 py-2 text-left focus-visible:-outline-offset-2">
                    <img src={codexLogo} alt="" className="size-5 shrink-0" />
                    <span className="min-w-0 flex-1">
                        <span className="block">Codex</span>
                        {agents === null && <span className="block text-xs text-ink-2">Looking for Codex</span>}
                        {codex?.path && (
                            <span title={codex.path} className="block truncate font-mono text-xs text-ink-2">
                                {shortPath(codex.path)}
                            </span>
                        )}
                        {missing && <span className="block text-xs text-bad">Not found on this computer</span>}
                    </span>
                    {codex?.version && <span className="shrink-0 text-xs text-ink-2">{codex.version}</span>}
                </button>
            </div>
            {missing && (
                <p role="status" className="mt-2 text-[13px] text-ink-2 [&_code]:font-mono [&_code]:text-[12.5px] [&_code]:select-text">
                    Install it with{' '}
                    {/* Windows 上没有 Homebrew */}
                    {window.agentHome?.platform !== 'win32' && (
                        <>
                            <code>brew install codex</code> or{' '}
                        </>
                    )}
                    <code>npm install -g @openai/codex</code>, then open this window again.
                </p>
            )}
        </>
    )
}
