// A bare dev server for conifer-lab.html (issue 762): no room server, no build plugins.
import { defineConfig } from 'vite'
export default defineConfig({ publicDir: false, server: { hmr: false }, optimizeDeps: { entries: ['conifer-lab.html'] } })
