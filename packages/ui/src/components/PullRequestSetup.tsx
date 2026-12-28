import type { ProjectPullRequests } from '@agent-home/core'
import { EmptyState } from './EmptyState'
import { ErrorText } from './ErrorText'

/** 看不了的原因，占满一整块。登录由 gh 自己处理，我们碰不到密码 */
export function PullRequestSetup({ problem, onRetry }: { problem: NonNullable<ProjectPullRequests['problem']>; onRetry: () => void }) {
    if (problem === 'failed') {
        return (
            <EmptyState title="Pull requests could not be loaded" action="Try again" onAction={onRetry}>
                GitHub could not be reached. Check your connection, then try again.
            </EmptyState>
        )
    }
    if (problem === 'signed-out') {
        return (
            <EmptyState title="Sign in to GitHub first" action="Try again" onAction={onRetry}>
                <ErrorText text="Run `gh auth login` in a terminal and sign in there, then try again. Agent Home never sees your password." />
            </EmptyState>
        )
    }
    // Windows 上没有 Homebrew。装好以后，正开着的 App 还不知道它在哪里
    const isWindows = window.agentHome?.platform === 'win32'
    return (
        <EmptyState title="Install the GitHub CLI first" action="Try again" onAction={onRetry}>
            <ErrorText
                text={`Agent Home reads pull requests with gh, GitHub’s own command line tool. Install it with \`${isWindows ? 'winget install --id GitHub.cli' : 'brew install gh'}\`, then run \`gh auth login\` in a terminal.${isWindows ? ' Restart Agent Home when you are done.' : ''}`}
            />
        </EmptyState>
    )
}
