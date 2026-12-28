import type { AgentId, AgentInfo } from '@agent-home/core'
import type { ReactNode } from 'react'
import { AGENT_IDS, AGENTS } from '../agents'
import antigravityLogo from '../assets/agents/antigravity.svg'
import codexLogo from '../assets/agents/codex.svg'
import { shortPath } from '../bridge'
import { CheckIcon } from './icons'

const LOGOS: Record<AgentId, string> = { codex: codexLogo, antigravity: antigravityLogo }

type AgentPickerProps = {
    /** 本机的 agent，null 表示还在查。没查成时是空数组，只显示名字 */
    agents: AgentInfo[] | null
    value: AgentId
    onChange: (id: AgentId) => void
}

/** 选择 bot 用哪个 agent，每个一行，并显示它在本机的位置和版本 */
export function AgentPicker({ agents, value, onChange }: AgentPickerProps) {
    const chosen = agents?.find((agent) => agent.id === value)

    return (
        <>
            <div className="mt-4 text-control text-ink-2">Runs on</div>
            <div role="radiogroup" aria-label="Runs on" className="mt-1.5 divide-y divide-line overflow-hidden rounded-xl border border-line">
                {AGENT_IDS.map((id) => {
                    const { name } = AGENTS[id]
                    const agent = agents?.find((item) => item.id === id)
                    const selected = id === value
                    return (
                        <button
                            key={id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => !selected && onChange(id)}
                            className={`flex w-full items-center gap-2.5 px-3 py-2 text-left focus-visible:-outline-offset-2 ${selected ? 'bg-selected' : 'hover:bg-hover'}`}
                        >
                            <img src={LOGOS[id]} alt="" className="size-5 shrink-0" />
                            <span className="min-w-0 flex-1">
                                <span className="block">{name}</span>
                                {agents === null && <span className="block text-xs text-ink-2">Looking for {name}</span>}
                                {agent?.path && (
                                    <span title={agent.path} className="block truncate font-mono text-xs text-ink-2">
                                        {shortPath(agent.path)}
                                    </span>
                                )}
                                {/* 没选中的那个没装，不影响这个 bot，不用标红 */}
                                {agent && !agent.path && <span className={`block text-xs ${selected ? 'text-bad' : 'text-ink-2'}`}>Not found on this computer</span>}
                            </span>
                            {agent?.version && <span className="shrink-0 text-xs text-ink-2">{agent.version}</span>}
                            {/* 没选中的也占着位置，版本才能对齐 */}
                            <CheckIcon className={`size-4 shrink-0 text-link ${selected ? '' : 'invisible'}`} />
                        </button>
                    )
                })}
            </div>
            {chosen && !chosen.path && (
                <p role="status" className="mt-2 text-control wrap-anywhere text-ink-2 [&_code]:font-mono [&_code]:text-code [&_code]:select-text">
                    Install it with {installHelp(value)}, then {isWindows() ? 'restart Agent Home' : 'open this window again'}.
                </p>
            )}
        </>
    )
}

/** Windows 上刚装好的程序，正在运行的 App 找不到：它的 PATH 是打开时的，重启才会更新 */
function isWindows(): boolean {
    return window.agentHome?.platform === 'win32'
}

/** 怎么安装。Windows 上没有 Homebrew，也不能直接运行 install.sh */
function installHelp(id: AgentId): ReactNode {
    const isWin = isWindows()
    if (id === 'antigravity') {
        return isWin ? (
            <>
                <code>irm https://antigravity.google/cli/install.ps1 | iex</code> in PowerShell
            </>
        ) : (
            <>
                <code>brew install --cask antigravity-cli</code> or <code>curl -fsSL https://antigravity.google/cli/install.sh | bash</code>
            </>
        )
    }
    return (
        <>
            {!isWin && (
                <>
                    <code>brew install codex</code> or{' '}
                </>
            )}
            <code>npm install -g @openai/codex</code>
        </>
    )
}
