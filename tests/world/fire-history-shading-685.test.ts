// #685 Fire history shading: packed into layer 2 of the shared bank array texture (0 extra bindings, #772).
// When standalone (no active LavaBankField), the previous world's DataArrayTexture is disposed on swap/clear;
// when a LavaBankField is active, layer 2 syncs in place without disturbing layers 0 and 1.
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { currentFireHistory, fireHistoryOwner, fireHistoryTexture, releaseFireHistory, setFireHistory, terrainFireHistory } from '../../src/world/terrain/fireHistoryShading'
import { LavaBankField } from '../../src/world/terrain/lavaBanks'
import type { FireHistory } from '../../src/world/terrain/fireHistory'

const fake = (n: number, fill = 0): FireHistory => {
  const texels = new Uint8Array(n * n * 4)
  if (fill) texels.fill(fill)
  return { n, cell: 8, size: n * 8, texels, sources: [] }
}

afterEach(() => setFireHistory(null))

describe('Fire history shading', () => {
  it('is off by default, so the default look is unchanged', () => {
    expect(terrainFireHistory.def.default).toBe(0)
  })
  it('loads one world at a time and disposes the previous standalone array texture', () => {
    let disposed = 0
    const spy = (THREE.DataArrayTexture.prototype as unknown as { dispose(): void }).dispose
    ;(THREE.DataArrayTexture.prototype as unknown as { dispose(): void }).dispose = function (this: unknown) { disposed++; return spy.call(this) }
    try {
      const a = fake(16, 128), b = fake(32, 200)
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
      ;(THREE.DataArrayTexture.prototype as unknown as { dispose(): void }).dispose = spy
    }
  })
  it('syncs history into layer 2 of an active LavaBankField without creating extra bindings', () => {
    const field = new LavaBankField()
    try {
      field.setSources({ worldSize: 0, discs: [{ x: 0, z: 0, radius: 10, surface: 5 }], strips: [] })
      field.update(0, 0, 1)
      expect(fireHistoryTexture()).toBe(field.texture)
      const h = fake(16, 255)
      setFireHistory(h)
      expect(fireHistoryTexture()).toBe(field.texture)
      const data = field.texture.image.data as Uint16Array
      const layerLen = field.texture.image.width * field.texture.image.height * 4
      // Layer 2 (HISTORY_LAYER) received the 1.0 (255/255) half-float payload.
      expect(THREE.DataUtils.fromHalfFloat(data[2 * layerLen])).toBeCloseTo(1, 2)
      setFireHistory(null)
      expect(THREE.DataUtils.fromHalfFloat(data[2 * layerLen])).toBe(0)
    } finally {
      setFireHistory(null)
      field.dispose()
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
