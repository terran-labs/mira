import { createHash } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deserialize, serialize } from 'node:v8'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import type { TerrainSettings } from '../../src/world/terrain/settings'

const MAX_CACHED_WORLDS = 24
const worlds = new Map<string, TerrainData>()

/**
 * Copy deserialized TypedArrays and DataViews onto independent exact-length ArrayBuffers.
 * `v8.deserialize(Buffer)` returns views aliased into the entire serialized file buffer,
 * which makes `Buffer.from(arr.buffer)` include unrelated fields and breaks parity with
 * fresh `generateTerrain()` (#2079).
 */
function detachDeserializedBuffers<T>(
  value: T,
  seen = new WeakSet<object>(),
  seenBuffers = new WeakSet<ArrayBufferLike>(),
): T {
  if (!value || typeof value !== 'object') return value
  if (ArrayBuffer.isView(value)) {
    const owned = value.byteOffset === 0 && value.byteLength === value.buffer.byteLength && !seenBuffers.has(value.buffer)
    if (owned) {
      seenBuffers.add(value.buffer)
      return value
    }
    if (value instanceof DataView) {
      const copy = new DataView(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
      seenBuffers.add(copy.buffer)
      return copy as unknown as T
    }
    const copy = (value as unknown as { slice(): ArrayBufferView }).slice()
    seenBuffers.add(copy.buffer)
    return copy as unknown as T
  }
  if (seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = detachDeserializedBuffers(value[i], seen, seenBuffers)
    return value
  }
  if (value instanceof Map) {
    for (const [k, v] of value.entries()) value.set(k, detachDeserializedBuffers(v, seen, seenBuffers))
    return value
  }
  if (value instanceof Set) {
    const entries = Array.from(value, v => detachDeserializedBuffers(v, seen, seenBuffers))
    value.clear()
    for (const v of entries) value.add(v)
    return value
  }
  for (const k of Object.keys(value)) {
    const obj = value as Record<string, unknown>
    obj[k] = detachDeserializedBuffers(obj[k], seen, seenBuffers)
  }
  return value
}

/** Clear only the in-process cache so tests can exercise the on-disk cache path directly. */
export function clearSharedTerrainMemoryCache(): void {
  worlds.clear()
}

/**
 * One generated world per seed and settings, cached in memory within a file and across isolated
 * workers via a source-hashed `v8.serialize` cache in `/tmp` (initialized by Vitest globalSetup
 * in `tests/global-setup-terrain-cache.ts`, #706). Generation is a pure function of
 * `(seed, settings, options)`, which tests/world/terrain.test.ts and determinism tests still
 * verify directly via `generateTerrain`. The returned world is shared: read it, never write to it.
 */
export function sharedTerrain(
  seed: number,
  settings: TerrainSettings,
  options?: { resolution?: number; size?: number; sealed?: boolean },
): TerrainData {
  const key = `${seed}|${options?.resolution ?? ''}|${options?.size ?? ''}|${options?.sealed ? 1 : 0}|${JSON.stringify(settings)}`
  let world = worlds.get(key)
  if (world) return world

  const cacheDir = process.env.MIRA_NO_TERRAIN_CACHE === '1' ? undefined : process.env.MIRA_TERRAIN_CACHE_DIR
  const cacheFile = cacheDir ? join(cacheDir, `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.v8`) : null

  if (cacheFile) {
    try {
      world = detachDeserializedBuffers(deserialize(readFileSync(cacheFile)) as TerrainData)
    } catch {
      /* cache miss or concurrent write */
    }
  }

  if (!world) {
    world = generateTerrain(seed, settings, options)
    if (options?.sealed) sealSeam(world)
    if (cacheFile) {
      const tmp = `${cacheFile}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
      try {
        writeFileSync(tmp, serialize(world))
        renameSync(tmp, cacheFile)
      } catch {
        try { unlinkSync(tmp) } catch { /* ignored */ }
      }
    }
  }

  if (worlds.size >= MAX_CACHED_WORLDS) {
    const oldest = worlds.keys().next().value
    if (oldest !== undefined) worlds.delete(oldest)
  }
  worlds.set(key, world)
  return world
}
