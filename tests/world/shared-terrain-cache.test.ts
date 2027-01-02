/**
 * Regression test for sharedTerrain disk cache TypedArray buffer isolation (PR #2079).
 *
 * The bug this catches: `v8.deserialize(readFileSync(cacheFile))` returns TypedArrays that alias
 * one shared backing ArrayBuffer covering the whole `.v8` file instead of owning exact-length
 * buffers like fresh `generateTerrain()`. Any caller reading `arr.buffer` (such as Mars height
 * parity checks across two settings) passed on a cold run and failed on a warm disk cache.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { clearSharedTerrainMemoryCache, sharedTerrain } from './sharedTerrain'

function collectTypedArrays(value: unknown, out: ArrayBufferView[] = [], seen = new WeakSet<object>()): ArrayBufferView[] {
  if (!value || typeof value !== 'object') return out
  if (ArrayBuffer.isView(value)) {
    out.push(value)
    return out
  }
  if (seen.has(value)) return out
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) collectTypedArrays(item, out, seen)
  } else if (value instanceof Map) {
    for (const item of value.values()) collectTypedArrays(item, out, seen)
  } else if (value instanceof Set) {
    for (const item of value.values()) collectTypedArrays(item, out, seen)
  } else {
    for (const item of Object.values(value)) collectTypedArrays(item, out, seen)
  }
  return out
}

describe('sharedTerrain disk cache buffer isolation', () => {
  const prevCacheDir = process.env.MIRA_TERRAIN_CACHE_DIR
  const prevNoCache = process.env.MIRA_NO_TERRAIN_CACHE
  const tmpCacheDir = mkdtempSync(join(tmpdir(), 'mira-shared-terrain-cache-'))

  afterAll(() => {
    clearSharedTerrainMemoryCache()
    if (prevCacheDir === undefined) delete process.env.MIRA_TERRAIN_CACHE_DIR
    else process.env.MIRA_TERRAIN_CACHE_DIR = prevCacheDir
    if (prevNoCache === undefined) delete process.env.MIRA_NO_TERRAIN_CACHE
    else process.env.MIRA_NO_TERRAIN_CACHE = prevNoCache
    rmSync(tmpCacheDir, { recursive: true, force: true })
  })

  it('gives every disk-restored TypedArray its own exact ArrayBuffer and matches fresh generateTerrain across repeated warm reads', () => {
    process.env.MIRA_TERRAIN_CACHE_DIR = tmpCacheDir
    delete process.env.MIRA_NO_TERRAIN_CACHE

    applyPlanet('ares', 4, { nameSeed: 1, fresh: true })
    const base = currentTerrainSettings()
    const offSettings = { ...base, marsButtes: 0 }
    const onSettings = { ...base, marsButtes: 1 }
    const opts = { resolution: 65, size: 256 }

    const freshOff = generateTerrain(4, offSettings, opts)
    const freshOn = generateTerrain(4, onSettings, opts)

    // Cold pass populates the on-disk .v8 cache.
    clearSharedTerrainMemoryCache()
    sharedTerrain(4, offSettings, opts)
    sharedTerrain(4, onSettings, opts)
    expect(readdirSync(tmpCacheDir).filter(f => f.endsWith('.v8'))).toHaveLength(2)

    // Two consecutive warm disk-cache passes verify full parity and independent backing ArrayBuffers.
    for (let pass = 0; pass < 2; pass++) {
      clearSharedTerrainMemoryCache()
      const warmOff = sharedTerrain(4, offSettings, opts)
      const warmOn = sharedTerrain(4, onSettings, opts)

      expect(Buffer.from(warmOn.heights.buffer).equals(Buffer.from(warmOff.heights.buffer))).toBe(true)
      expect(Buffer.from(warmOff.heights.buffer).equals(Buffer.from(freshOff.heights.buffer))).toBe(true)
      expect(Buffer.from(warmOn.heights.buffer).equals(Buffer.from(freshOn.heights.buffer))).toBe(true)
      expect(warmOff.heights).toEqual(freshOff.heights)
      expect(warmOn.heights).toEqual(freshOn.heights)

      for (const terrain of [warmOff, warmOn]) {
        const views = collectTypedArrays(terrain)
        expect(views.length).toBeGreaterThanOrEqual(4)
        const buffers = new Set<ArrayBufferLike>()
        for (const view of views) {
          expect(view.byteOffset).toBe(0)
          expect(view.byteLength).toBe(view.buffer.byteLength)
          if (view.byteLength > 0) {
            expect(buffers.has(view.buffer)).toBe(false)
            buffers.add(view.buffer)
          }
        }
      }
    }
  })
})
