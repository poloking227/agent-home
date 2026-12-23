import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// workspace 里的包和 npm 依赖都放在 devDependencies，会被打包进产物，
// 所以安装包里不带 node_modules。
export default defineConfig({
    main: {},
    preload: {},
    renderer: {
        plugins: [react(), tailwindcss()],
    },
})
