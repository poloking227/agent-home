/** 引入图片得到的是它的地址，由 Vite 处理。ui 没有依赖 Vite，所以要自己告诉 TypeScript */
declare module '*.svg' {
    const url: string
    export default url
}
