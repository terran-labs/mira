// The game's vite config with a private cache, for rendering the score offline (music.mjs). A shared
// node_modules/.vite must never be rewritten by this tool.
import { loadConfigFromFile, mergeConfig } from 'vite'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
export default async env => {
  const loaded = await loadConfigFromFile(env, join(repo, 'vite.config.ts'), repo)
  return mergeConfig(loaded?.config ?? {}, {
    root: repo,
    cacheDir: process.env.MIRA_VITE_CACHE ?? join(repo, 'tools/cinema-edit/.cache/vite'),
    server: { hmr: false, watch: null },
    clearScreen: false,
  })
}
