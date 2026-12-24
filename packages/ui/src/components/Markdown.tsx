import { memo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'

/**
 * 这几个放在组件外面，只创建一次。写在组件里的话，每次渲染都是新对象，
 * React 会以为换了组件，把里面的元素拆掉重建（表现为选中的文字丢失、滚动位置跳动）。
 */
const REMARK_PLUGINS = [remarkGfm]
const HIGHLIGHT = [rehypeHighlight]
const NO_HIGHLIGHT: [] = []

const COMPONENTS: Components = {
    // 网页和邮件链接交给主进程，用系统浏览器打开（target="_blank" 会触发 setWindowOpenHandler）。
    // agent 还常用链接的写法提到本地文件，那种点了打不开，就只显示文字，路径放在悬停提示里
    a({ href, children }) {
        if (!href || !/^(https?:|mailto:)/i.test(href)) return <span title={href}>{children}</span>
        return (
            <a href={href} target="_blank" rel="noreferrer" title={href}>
                {children}
            </a>
        )
    },
    // 图片只显示说明文字：远程图片会让对方知道你看了这条消息，CSP 本来也不允许加载
    img({ alt, src }) {
        return <span title={typeof src === 'string' ? src : undefined}>[{alt || 'image'}]</span>
    },
    // 表格可能比聊天区宽，外面套一层让它自己横向滚动
    table({ children }) {
        return (
            <div className="markdown-table">
                <table>{children}</table>
            </div>
        )
    },
}

/**
 * 把 Markdown 显示成带格式的内容，agent 的回复和项目的文档都用它。样式在 styles.css 的 .markdown 里。
 * 内容来自 agent 或者用户拿来的文件，不可信：react-markdown 不会执行里面的 HTML，标签会原样显示成文字。不要加 rehype-raw，那会放开这个限制。
 *
 * 用 memo 包住：流式回复时每来几个字，整个聊天记录都会重新渲染一遍，
 * 文字没变的消息直接用上次的结果，不用再解析。
 *
 * streaming 表示这段文字还在增加，此时代码先不上色，写完再上：每来几个字都要把整段重新处理一遍，
 * 上色占了大部分时间（1000 行代码约 29 毫秒，不上色约 3 毫秒），会让长回复变卡。
 */
export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
    return (
        <div className="markdown select-text">
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={streaming ? NO_HIGHLIGHT : HIGHLIGHT} components={COMPONENTS}>
                {text}
            </ReactMarkdown>
        </div>
    )
})
