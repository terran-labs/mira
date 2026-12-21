// A bare dev server for star-bloom-lab.html (issue 802 study): no room server, no build plugins.
import { defineConfig } from 'vite'
export default defineConfig({ publicDir: false, server: { hmr: false }, optimizeDeps: { entries: ['star-bloom-lab.html'] } })
