// The cave fields' value noise (src/world/terrain/caves/field.ts noise3), which keeps the eight
// lattice values of recent cells, against the noise as it was written before, bit for bit, and
// the spring hoods and cavern volumes built from it, pinned to the bit. Bugs it catches: a
// cached cell handed to another seed or cell (a slot shared by two seeds, a cell key compared
// loosely), and any change to the meshes a cave is built from.
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { hash2 } from '../../src/world/terrain/noise'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { fbm3, noise3 } from '../../src/world/terrain/caves/field'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { buildSpringHood } from '../../src/world/terrain/caves/hoodVolume'

/** noise3 as it was before its cell cache: every call hashes its cell. */
function noise3Reference(x: number, y: number, z: number, seed: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z)
  const fx = x - x0, fy = y - y0, fz = z - z0
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
  const w = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  const x1 = x0 + 1, y1 = y0 + 1, z1 = z0 + 1
  const zSeed = seed ^ 0x51ed270b
  const h00 = hash2(x0, y0, seed) | 0, h10 = hash2(x1, y0, seed) | 0
  const h01 = hash2(x0, y1, seed) | 0, h11 = hash2(x1, y1, seed) | 0
  const c000 = hash2(h00, z0, zSeed) & 0xffffff, c100 = hash2(h10, z0, zSeed) & 0xffffff
  const c010 = hash2(h01, z0, zSeed) & 0xffffff, c110 = hash2(h11, z0, zSeed) & 0xffffff
  const c001 = hash2(h00, z1, zSeed) & 0xffffff, c101 = hash2(h10, z1, zSeed) & 0xffffff
  const c011 = hash2(h01, z1, zSeed) & 0xffffff, c111 = hash2(h11, z1, zSeed) & 0xffffff
  const a = c000 + (c100 - c000) * u, b = c010 + (c110 - c010) * u
  const c = c001 + (c101 - c001) * u, d = c011 + (c111 - c011) * u
  const lo = a + (b - a) * v, hi = c + (d - c) * v
  return (lo + (hi - lo) * w) * (1 / 0x7fffff) - 1
}
function fbm3Reference(x: number, y: number, z: number, seed: number, octaves: number): number {
  let sum = 0, amp = 0.5, norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise3Reference(x, y, z, seed + o * 131)
    norm += amp
    x = x * 2 + 17.3; y = y * 2 - 9.1; z = z * 2 + 4.7
    amp *= 0.5
  }
  return sum / norm
}

const fnv = (h: number, a: ArrayLike<number>, f32 = true): number => {
  const b = new Uint8Array((f32 ? new Float32Array(Array.from(a)) : new Uint32Array(Array.from(a))).buffer)
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619) >>> 0
  return h
}

describe('cave noise', () => {
  it('gives exactly the uncached noise, through runs of one cell, seeds sharing a slot and negative cells', () => {
    let seed = 7
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    // Seeds 8 apart share a slot; seeds 131 apart are an fbm's octaves; one is negative.
    const seeds = [3, 11, 19, 3 + 131, 3 + 262, 74, -5, 1 << 30]
    for (let i = 0; i < 200000; i++) {
      // Mostly short walks down a column (the way the fields are sampled), sometimes a jump.
      const s = seeds[(i * 7 + (i >> 5)) % seeds.length]
      const x = i % 97 < 90 ? 12.3 + (i % 13) * 0.01 : (rand() - 0.5) * 400
      const y = (i % 31) * 0.15 - 2.2 + (rand() < 0.05 ? (rand() - 0.5) * 50 : 0)
      const z = i % 89 < 80 ? -7.7 : (rand() - 0.5) * 400
      expect(noise3(x, y, z, s)).toBe(noise3Reference(x, y, z, s))
      if (i % 5 === 0) expect(fbm3(x * 0.16 + 5, y * 0.2, z * 0.16 - 3, s, 3)).toBe(fbm3Reference(x * 0.16 + 5, y * 0.2, z * 0.16 - 3, s, 3))
    }
  })

  it('builds spring hoods and a cavern volume to the bit as before', () => {
    let hoods = 2166136261, caverns = 2166136261
    for (const [planet, s] of [['volcanic', 1], ['volcanic', 3]] as const) {
      applyPlanet(planet, s, { nameSeed: 1 }); params.set(terrainCaves.def.id, 1)
      const data = generateTerrain(s, currentTerrainSettings()); sealSeam(data)
      const ground = new HeightSampler(data)
      for (const cave of data.caves ?? []) {
        const m = buildSpringHood(data, ground, cave)
        for (const a of [m.positions, m.normals, m.volcanic, m.skin, m.light, m.glow, [m.joinGap]]) hoods = fnv(hoods, a)
        hoods = fnv(hoods, m.indices, false)
      }
      for (const c of data.caverns ?? []) {
        const v = buildCavernVolume(data, c)
        caverns = fnv(caverns, v.collider.vertices); caverns = fnv(caverns, v.collider.indices, false)
        caverns = fnv(caverns, v.rock.positions); caverns = fnv(caverns, v.rock.normals); caverns = fnv(caverns, v.rock.indices, false)
      }
    }
    // Updated from ec6a4045 after #615 filtered out volcanic 1's 66 m floating sheer-cliff cave.
    expect(hoods.toString(16)).toBe('d054712a')
    expect(caverns.toString(16)).toBe('75b77538')
  })
})
