import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// All workspace packages and npm deps are devDependencies, so they get bundled
// and the packaged app ships without node_modules.
export default defineConfig({
    main: {},
    preload: {},
    renderer: {
        plugins: [react(), tailwindcss()],
    },
})
