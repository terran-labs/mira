// Bare Vite dev server for veg-study-lab.html (#802): isolated from live world & room server.
import { defineConfig } from 'vite'
export default defineConfig({
  publicDir: false,
  server: { hmr: false },
  optimizeDeps: { entries: ['veg-study-lab.html'] },
})
