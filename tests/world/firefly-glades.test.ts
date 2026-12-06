/**
 * Firefly swarms (terrain.fireflyGlades, issues 361 and 369). The owner, 5 December 2026: dark
 * stretches between distinct swarms. The owner, 6 December 2026: far fewer of them, flying
 * higher, and even inside a swarm only its most intense regions anywhere near dense.
 *
 * What must stay true, with no count pinned: a swarm is mostly thin with a few thick hearts,
 * its flies reach from the grass to well overhead, the volcanic embers are untouched, and
 * with the setting off every world plants exactly what it shipped with.
 */
import { expect, it } from 'vitest'
import { fireflyGlades } from '../../shared/previewParams'
import { FLORA, GLADE_COLUMN } from '../../src/world/terrain/flora'
import { phash2, pperlin } from '../../src/world/terrain/noise'
import { fireflyHeight } from '../../src/world/terrain/fireflies'

const N = 256, GROUP = 8 // cells a side (1.6 m each), and cells a side of one counted square (12.8 m)
const ALPINE = 2, ISLES = 3, MIRE = 8

it.each([ALPINE, ISLES, MIRE, 0, 5])('plants swarms, embers and shipped cells on terrain look %i', look => {
  const layer = FLORA[look].layers(100).find(layer => layer.motes)!
  const saved = fireflyGlades.value
  const plant = { scale: 0, lx: 0, lz: 0, r: 0, g: 0, b: 0, shape: 0 }
  const swarms = look === ALPINE || look === ISLES || look === MIRE
  let shipped = 0, preview = 0
  const heights: number[] = []
  const groups = new Uint16Array((N / GROUP) ** 2)
  try {
    for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) {
      const noise = (n: number, seed: number) => 0.5 + 0.5 * pperlin(x*n/N, z*n/N, seed, n, n)
      // Patch, region and pocket noise at about the wavelengths the ground cover gives them.
      const ground = { x: x*1.6, z: z*1.6, y: 10, treeLine: 100, rock: 0, flow: 0.2,
        patch: noise(5, 13), region: noise(2, 4242), clump: 0, clumpD: 0, outX: 0, outZ: 0, pocket: noise(23, 34) }
      const hash = phash2(x, z, 4, N)
      fireflyGlades.value = 0
      plant.scale = plant.lz = plant.lx = 0
      layer.grow(ground, hash, plant)
      const legacy = plant.scale
      // As shipped: no fly carries a swarm height, so the material flies it as it always has.
      if (plant.lz !== 0) throw Error('A shipped cell gained a swarm height')
      if (legacy) shipped++
      fireflyGlades.value = 1
      plant.scale = plant.lz = plant.lx = 0
      layer.grow(ground, hash, plant)
      if (!swarms && (plant.scale !== legacy || plant.lz !== 0 || (legacy && plant.lx !== 1))) throw Error('An ember changed')
      if (!plant.scale) continue
      preview++
      groups[(x / GROUP | 0) * (N / GROUP) + (z / GROUP | 0)]++
      heights.push(fireflyHeight.def.default * plant.lz)
    }
    if (!swarms) { expect(preview).toBe(shipped); return }

    // Far fewer flies than the even scatter the world ships with.
    expect(preview).toBeGreaterThan(0)
    expect(preview).toBeLessThan(shipped / 2)
    // Mostly thin, with rare thick hearts: the typical lit square holds a small share of what
    // the thickest does, and squares half as thick as the thickest are a minority of the lit ones.
    const lit = [...groups].filter(count => count > 0).sort((a, b) => a - b)
    const median = lit[lit.length >> 1], thickest = lit[lit.length - 1]
    expect(thickest).toBeGreaterThanOrEqual(median * 4)
    expect(lit.filter(count => count >= thickest / 2).length).toBeLessThan(lit.length / 4)
    // The meadows keep dark ground between swarms; the Mire's wet ground is never all dark.
    const dark = 1 - lit.length / groups.length
    if (look === MIRE) expect(dark).toBeLessThan(0.5)
    else expect(dark).toBeGreaterThan(0.4)
    // From the grass to well overhead, with most of them low. The old ceiling was about 6 m.
    heights.sort((a, b) => a - b)
    expect(heights[heights.length - 1]).toBeGreaterThan(11)
    expect(heights[heights.length - 1]).toBeLessThanOrEqual(fireflyHeight.def.default * (GLADE_COLUMN.stray + 1.3))
    expect(heights[0]).toBeLessThan(1.2)
    expect(heights.filter(h => h < 2.5).length).toBeGreaterThan(heights.length / 3)
    expect(heights.filter(h => h > 8).length).toBeGreaterThan(heights.length * 0.02)
  } finally { fireflyGlades.value = saved }
})
