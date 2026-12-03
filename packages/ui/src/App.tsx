export function App() {
    return (
        <div className="flex h-full flex-col items-center justify-center gap-2 bg-neutral-950 text-neutral-100">
            {/* Top strip doubles as the window drag handle on macOS. */}
            <div className="fixed inset-x-0 top-0 h-10 [-webkit-app-region:drag]" />
            <h1 className="text-2xl font-semibold">Agent Home</h1>
            <p className="text-sm text-neutral-500">空壳已就绪</p>
        </div>
    )
}
