/**
 * Vitest globalSetup: compute a single content hash over every source root that can shape
 * generated terrain (all of `src/world`, all of `shared`, `tests/world/sharedTerrain.ts` and `package-lock.json`)
 * once per `vitest run` so `tests/world/sharedTerrain.ts` can safely reuse generated `TerrainData`
 * across isolated per-file workers via `v8.serialize` / `v8.deserialize` (#706).
 *
 * Any byte change under `src/world/`, `shared/`, or `tests/world/sharedTerrain.ts` produces a
 * brand-new cache directory, guaranteeing zero stale reads while keeping 100% `isolate: true`.
 */
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computeTerrainCacheHash } from '../tools/lib/terrain-cache-hash.mjs'

const CACHE_PREFIX = 'mira-vitest-terrain-v1-'

function pruneOldCaches(keepName: string): void {
  try {
    const base = tmpdir()
    const dirs = readdirSync(base)
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== keepName)
      .map((name) => {
        const full = join(base, name)
        try {
          return { full, mtime: statSync(full).mtimeMs }
        } catch {
          return null
        }
      })
      .filter((d): d is { full: string; mtime: number } => d !== null)
      .sort((a, b) => b.mtime - a.mtime)
    // Keep the 2 most recent prior hashes so concurrent worktrees never delete each other's cache.
    for (const old of dirs.slice(2)) {
      rmSync(old.full, { recursive: true, force: true })
    }
  } catch {
    /* non-fatal cleanup */
  }
}

export default function setup(): void {
  if (process.env.MIRA_NO_TERRAIN_CACHE === '1') return
  const digest = computeTerrainCacheHash(process.cwd())
  const dirName = `${CACHE_PREFIX}${digest}`
  const cacheDir = join(tmpdir(), dirName)
  mkdirSync(cacheDir, { recursive: true })
  process.env.MIRA_TERRAIN_CACHE_DIR = cacheDir
  pruneOldCaches(dirName)
}
