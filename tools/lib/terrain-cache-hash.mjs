/**
 * Deterministic content hash over every source directory that can shape generated terrain
 * (all of `src/world`, all of `shared`, `tests/world/sharedTerrain.ts`, and `package-lock.json`
 * so a dependency upgrade invalidates it too, #706).
 *
 * Hashing whole roots rather than a hand-maintained allow-list guarantees that editing
 * `src/world/planetRecipes.ts` or adding a new world/shared module automatically invalidates
 * the cross-worker Vitest terrain cache so stale terrain can never pass tests.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Source roots hashed recursively for terrain cache invalidation. */
export const TERRAIN_CACHE_ROOTS = Object.freeze([
  'src/world',
  'shared',
  'tests/world/sharedTerrain.ts',
  'package-lock.json',
])

const SOURCE_FILE = /\.(?:ts|tsx|js|mjs|mts|cjs|json)$/

/**
 * Compute a 16-hex-character SHA-256 prefix over all source files under `roots` inside `rootDir`.
 * @param {string} rootDir
 * @param {readonly string[]} [roots]
 * @returns {string}
 */
export function computeTerrainCacheHash(rootDir, roots = TERRAIN_CACHE_ROOTS) {
  const hash = createHash('sha256')
  const walk = (abs, rel) => {
    const st = statSync(abs)
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) {
        walk(join(abs, name), rel ? `${rel}/${name}` : name)
      }
      return
    }
    if (!SOURCE_FILE.test(abs)) return
    hash.update(rel)
    hash.update('\0')
    hash.update(readFileSync(abs))
    hash.update('\0')
  }
  for (const target of roots) {
    const abs = resolve(rootDir, target)
    try {
      walk(abs, target)
    } catch {
      /* optional path in minimal fixtures */
    }
  }
  return hash.digest('hex').slice(0, 16)
}
