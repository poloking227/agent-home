/** 上次停在哪个项目的哪个 bot，下次打开 App 时回到那里 */
type LastPlace = { projectId: string; botId: string }

const KEY = 'agent-home:last-place'

/** 存在浏览器的 localStorage 里：只是界面的小习惯，丢了也没关系，不值得为它加一个文件 */
export function saveLastPlace(place: LastPlace): void {
    localStorage.setItem(KEY, JSON.stringify(place))
}

/** 没有存过，或者内容看不懂时返回 undefined。项目和 bot 可能已经删掉了，由调用方检查 */
export function readLastPlace(): LastPlace | undefined {
    try {
        const data = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<LastPlace> | null
        if (typeof data?.projectId === 'string' && typeof data.botId === 'string') return { projectId: data.projectId, botId: data.botId }
    } catch {
        // 内容坏了，当作没有存过
    }
    return undefined
}
