import { expect, it } from 'vitest'
import { fireflyGlades } from '../../shared/previewParams'
import { FLORA } from '../../src/world/terrain/flora'
import { phash2, pperlin } from '../../src/world/terrain/noise'
import { fireflyHeight } from '../../src/world/terrain/fireflies'

it.each([2, 3, 0, 5, 8])('samples whole glades and legacy cells on terrain look %i', look => {
  const layer = FLORA[look].layers(100).find(layer => layer.motes)!
  const saved = fireflyGlades.value
  const plant = { scale: 0, lx: 0, lz: 0, r: 0, g: 0, b: 0, shape: 0 }
  const glades = look === 2 || look === 3
  let original = 0, preview = 0, low = Infinity, high = 0
  const groups = new Uint16Array(32 * 32)
  try {
    for (let x = 0; x < 256; x++) for (let z = 0; z < 256; z++) {
      const noise = (n: number, seed: number) => 0.5 + 0.5 * pperlin(x*n/256, z*n/256, seed, n, n)
      const ground = { x: x*1.6, z: z*1.6, y: 10, treeLine: 100, rock: 0, flow: 0.2,
        patch: noise(5, 13), region: noise(2, 4242), clump: 0, clumpD: 0, outX: 0, outZ: 0, pocket: 0 }
      const hash = phash2(x, z, 4, 256)
      fireflyGlades.value = 0
      plant.scale = plant.lz = 0
      layer.grow(ground, hash, plant)
      const legacy = plant.scale
      if (legacy) original++
      fireflyGlades.value = 1
      plant.scale = plant.lz = 0
      layer.grow(ground, hash, plant)
      if (!glades && (plant.scale !== legacy || plant.lz !== 0)) throw Error('Legacy cell changed')
      if (!plant.scale) continue
      preview++
      groups[(x >> 3)*32 + (z >> 3)]++
      const height = fireflyHeight.value * plant.lz
      low = Math.min(low, height)
      high = Math.max(high, height)
    }
    if (glades) {
      const empty = groups.filter(count => !count).length / groups.length
      console.log({look, empty, original, preview, largest: Math.max(...groups), low, high})
      expect(empty).toBeGreaterThan(0.5)
      expect(preview).toBeLessThan(original)
      expect(Math.max(...groups)).toBeGreaterThanOrEqual(15)
      expect(high).toBeGreaterThan(4.5)
      expect(low).toBeLessThan(1.2)
    } else expect(preview).toBe(original)
  } finally { fireflyGlades.value = saved }
})
