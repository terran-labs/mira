/**
 * Cave glow worms (#1003). Each test names the bug a player would see if it failed.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { presetCell } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { type RockSample, floorAt, rockField, toLocal, tunnelEndS } from '../../src/world/terrain/caves/cavernShape'
import { cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { caveGlowWorms, glowWormShare } from '../../src/world/terrain/caves/glowWorms/CaveGlowWorms'
import { DISTURB_FLOOR, GLOW_WORM_LOOKS, createGlowWormMaterial, createGlowWormWashMaterial, glowWormCalm } from '../../src/world/terrain/caves/glowWorms/material'
import { GLOW_WORM_MAX, cavernHostsGlowWorms, planGlowWorms } from '../../src/world/terrain/caves/glowWorms/plan'

afterEach(() => { params.set(terrainCaves.def.id, terrainCaves.def.default) })
afterAll(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }) })

function world(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return data
}

describe('cave glow worms (#1003)', () => {
  it('hang from the roof of a damp cave, never at its mouth, in the air or inside the rock', () => {
    const data = world('alpine', 4)
    const hosts = (data.caverns ?? []).filter(c => cavernHostsGlowWorms(data, c))
    expect(hosts.length, 'an Alpine world has a cave that holds glow worms').toBeGreaterThan(0)
    const sample: RockSample = { value: 0, skin: 0 }
    const local = { s: 0, t: 0 }
    let lights = 0
    for (const c of hosts) {
      const colony = planGlowWorms(data, c, GLOW_WORM_LOOKS[1])
      if (!colony) continue
      expect(colony.count).toBeLessThanOrEqual(GLOW_WORM_MAX)
      for (const a of [colony.positions, colony.normals, colony.data, colony.washes]) {
        for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error('non-finite glow worm value')
      }
      lights += colony.count
      const endS = tunnelEndS(c)
      for (let i = 0; i < colony.count; i += 7) {
        const x = colony.positions[i * 3] + c.centreX, y = colony.positions[i * 3 + 1], z = colony.positions[i * 3 + 2] + c.centreZ
        toLocal(c, x, z, local)
        // Past the portal: a light in the mouth is one in daylight and a draught.
        expect(local.s - c.portal, 'a glow worm sits well inside the portal, past the rock a spring mouth reshapes (#819)').toBeGreaterThan(6)
        // Air a step out along the rock's normal and rock a step back: it hangs from a roof that is there.
        const nx = colony.normals[i * 3], ny = colony.normals[i * 3 + 1], nz = colony.normals[i * 3 + 2]
        const probe = (d: number): number => {
          const px = x + nx * d, pz = z + nz * d
          toLocal(c, px, pz, local)
          return rockField(c, local.s, local.t, y + ny * d, cavernRoofAt(data, c, px, pz), sample).value
        }
        expect(probe(0.4), 'air under a glow worm').toBeLessThan(0)
        expect(probe(-0.4), 'rock behind a glow worm').toBeGreaterThan(0)
        toLocal(c, x, z, local)
        const sc = local.s < -c.apron ? -c.apron : local.s > endS ? endS : local.s
        expect(y - floorAt(c, sc), 'a glow worm is overhead, out of the lane').toBeGreaterThan(2)
        expect(colony.normals[i * 3 + 1], 'a glow worm hangs from a roof or an overhang').toBeLessThan(0)
      }
    }
    expect(lights, 'the world has glow worms').toBeGreaterThan(200)
  }, 120000)

  it('hang over the water of a flooded cave, lights and silk, never in it', () => {
    const data = world('alpine', 4)
    let lights = 0, mirrored = 0
    for (const c of (data.caverns ?? []).filter(h => cavernHostsGlowWorms(data, h))) {
      // Flooded deep enough to cover the lower overhangs of its walls.
      const level = floorAt(c, tunnelEndS(c)) + 3.5
      const colony = planGlowWorms(data, c, GLOW_WORM_LOOKS[3], () => level)
      if (!colony) continue
      lights += colony.count
      mirrored += colony.overWater.length
      let lowest = Infinity
      for (let i = 0; i < colony.count; i++) lowest = Math.min(lowest, colony.positions[i * 3 + 1] - colony.data[i * 4 + 2])
      expect(lowest, 'the lowest end of any thread is over the water').toBeGreaterThan(level)
    }
    expect(lights, 'a flooded cave still has glow worms').toBeGreaterThan(100)
    expect(mirrored, 'and the water shows them').toBeGreaterThan(100)
  }, 120000)

  it('shine as brightly deep in a cave as near its mouth', () => {
    // A lit material is multiplied by the share of the sky's light that reaches it, about a tenth 30 m in.
    for (const material of [createGlowWormMaterial(), createGlowWormWashMaterial()]) {
      expect(material.lights, `${material.name} is darkened by the cave it lights`).toBe(false)
      material.dispose()
    }
  })

  it('is the same sky for every player', () => {
    const data = world('alpine', 4)
    const c = (data.caverns ?? []).find(h => cavernHostsGlowWorms(data, h))!
    const a = planGlowWorms(data, c, GLOW_WORM_LOOKS[1])!, b = planGlowWorms(data, c, GLOW_WORM_LOOKS[1])!
    expect(Array.from(a.positions.subarray(0, 300))).toEqual(Array.from(b.positions.subarray(0, 300)))
  }, 120000)

  it('are absent from hot and dry worlds', () => {
    for (const planet of ['volcanic', 'desert']) {
      const data = world(planet, 4)
      expect((data.caverns ?? []).filter(c => cavernHostsGlowWorms(data, c)).length, planet).toBe(0)
    }
  }, 120000)

  it('dim under a disturbance and never go out', () => {
    for (const seed of [0, 0.3, 0.7, 1]) {
      expect(glowWormCalm(0, seed)).toBe(1)
      expect(glowWormCalm(1, seed)).toBeGreaterThanOrEqual(DISTURB_FLOOR - 1e-9)
    }
  })

  it('are drawn at every level on desktop and phone, and default the same on both channels', () => {
    for (const profile of ['desktop', 'mobile'] as const) {
      for (const level of [0, 1, 2, 3, 4, 5] as const) {
        const share = presetCell(glowWormShare.def.id, level, profile) ?? glowWormShare.def.default
        expect(Number(share), `${profile} level ${level}`).toBeGreaterThan(0)
      }
    }
    expect((caveGlowWorms.def as { betaDefault?: unknown }).betaDefault).toBeUndefined()
  })
})
