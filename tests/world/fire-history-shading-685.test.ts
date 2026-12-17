// #685 Fire history shading: one shared texture node, swapped per world. The previous world's texture
// must be disposed when another world's history (or none) is loaded, so no texture outlives its world.
import { afterEach, describe, expect, it } from 'vitest'
import { currentFireHistory, fireHistoryOwner, releaseFireHistory, setFireHistory, terrainFireHistory } from '../../src/world/terrain/fireHistoryShading'
import type { FireHistory } from '../../src/world/terrain/fireHistory'

const fake = (n: number): FireHistory => ({ n, cell: 8, size: n * 8, texels: new Uint8Array(n * n * 4), sources: [] })

afterEach(() => setFireHistory(null))

describe('Fire history shading', () => {
  it('is off by default, so the default look is unchanged', () => {
    expect(terrainFireHistory.def.default).toBe(0)
  })
  it('loads one world at a time and disposes the previous texture', async () => {
    const THREE = await import('three/webgpu')
    let disposed = 0
    const spy = (THREE.DataTexture.prototype as unknown as { dispose(): void }).dispose
    ;(THREE.DataTexture.prototype as unknown as { dispose(): void }).dispose = function (this: unknown) { disposed++; return spy.call(this) }
    try {
      const a = fake(16), b = fake(32)
      setFireHistory(a)
      expect(currentFireHistory()).toBe(a)
      setFireHistory(a)
      expect(disposed).toBe(0)
      setFireHistory(b)
      expect(currentFireHistory()).toBe(b)
      expect(disposed).toBe(1)
      setFireHistory(null)
      expect(currentFireHistory()).toBeNull()
      expect(disposed).toBe(2)
      setFireHistory(null)
      expect(disposed).toBe(2)
    } finally {
      ;(THREE.DataTexture.prototype as unknown as { dispose(): void }).dispose = spy
    }
  })
  it('lets an old terrain release only its own history, never a newer world\'s', () => {
    const oldTerrain = {}, newTerrain = {}
    const a = fake(16), b = fake(16)
    setFireHistory(a, oldTerrain)
    setFireHistory(b, newTerrain)
    releaseFireHistory(oldTerrain)
    expect(currentFireHistory()).toBe(b)
    releaseFireHistory(newTerrain)
    expect(currentFireHistory()).toBeNull()
  })
  it('hands the slider to a new world even when it starts with the trial off', () => {
    // ProceduralTerrain follows terrain.fireHistory only while it is the owner. A new world takes
    // ownership as it is set up, with or without a history, so a stale terrain's slider listener
    // can no longer load its old world's grid.
    const oldTerrain = {}, newTerrain = {}
    setFireHistory(fake(16), oldTerrain)
    setFireHistory(null, newTerrain)
    expect(fireHistoryOwner()).toBe(newTerrain)
    expect(fireHistoryOwner()).not.toBe(oldTerrain)
    expect(currentFireHistory()).toBeNull()
  })
})
