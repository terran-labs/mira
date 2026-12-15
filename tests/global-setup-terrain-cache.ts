/**
 * Vitest globalSetup: compute a single content hash over all terrain, planet, and shared-parameter
 * sources once per `vitest run` so `tests/world/sharedTerrain.ts` can safely reuse generated
 * `TerrainData` across isolated per-file workers via `v8.serialize` / `v8.deserialize` (#706).
 *
 * Any byte change to terrain generation, planet recipes, or shared params produces a brand-new
 * cache directory, guaranteeing zero stale reads while keeping 100% `isolate: true` per file.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const CACHE_PREFIX = 'mira-vitest-terrain-v1-'

function hashFiles(root: string, targets: readonly string[]): string {
  const hash = createHash('sha256')
  const walk = (abs: string, rel: string) => {
    const st = statSync(abs)
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) {
        walk(join(abs, name), rel ? `${rel}/${name}` : name)
      }
      return
    }
    if (!/\.(?:ts|js|mjs|mts|json)$/.test(abs)) return
    hash.update(rel)
    hash.update('\0')
    hash.update(readFileSync(abs))
    hash.update('\0')
  }
  for (const target of targets) {
    const abs = resolve(root, target)
    try {
      walk(abs, target)
    } catch {
      /* optional path */
    }
  }
  return hash.digest('hex').slice(0, 16)
}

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
  const root = process.cwd()
  const digest = hashFiles(root, [
    'src/world/terrain',
    'src/world/architecture',
    'src/world/planets.ts',
    'src/world/planetMap.ts',
    'src/world/seaLevel.ts',
    'src/world/curve.ts',
    'src/world/water',
    'shared',
  ])
  const dirName = `${CACHE_PREFIX}${digest}`
  const cacheDir = join(tmpdir(), dirName)
  mkdirSync(cacheDir, { recursive: true })
  process.env.MIRA_TERRAIN_CACHE_DIR = cacheDir
  pruneOldCaches(dirName)
}
