/**
 * Cave glow worms (#1003). Each test names the bug a player would see if it failed.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { presetCell } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { type HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { floorAt, toLocal, tunnelEndS } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { COLONY_CAP, CaveGlowWorms, caveGlowWorms, glowWormShare } from '../../src/world/terrain/caves/glowWorms/CaveGlowWorms'
import { DISTURB_FLOOR, GLOW_WORM_LOOK, createGlowWormMaterial, createGlowWormWashMaterial, glowWormCalm, glowWormUniforms } from '../../src/world/terrain/caves/glowWorms/material'
import { GLOW_WORM_MAX, cavernHostsGlowWorms, planGlowWorms } from '../../src/world/terrain/caves/glowWorms/plan'

afterEach(() => { params.set(terrainCaves.def.id, terrainCaves.def.default); vi.restoreAllMocks() })
afterAll(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }) })

function world(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return data
}

describe('cave glow worms (#1003)', () => {
  it('hang from the roof of a damp cave, overhead and never at its mouth', () => {
    const data = world('alpine', 4)
    const hosts = (data.caverns ?? []).filter(c => cavernHostsGlowWorms(data, c))
    expect(hosts.length, 'an Alpine world has a cave that holds glow worms').toBeGreaterThan(0)
    const local = { s: 0, t: 0 }
    let lights = 0
    for (const c of hosts) {
      const colony = planGlowWorms(data, c, GLOW_WORM_LOOK)
      if (!colony) continue
      expect(colony.count).toBeLessThanOrEqual(GLOW_WORM_MAX)
      for (const a of [colony.positions, colony.normals, colony.data, colony.lit.positions, colony.lit.glow]) {
        for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error('non-finite glow worm value')
      }
      lights += colony.count
      const endS = tunnelEndS(c)
      for (let i = 0; i < colony.count; i += 7) {
        const x = colony.positions[i * 3] + c.centreX, y = colony.positions[i * 3 + 1], z = colony.positions[i * 3 + 2] + c.centreZ
        toLocal(c, x, z, local)
        // Past the portal: a light in the mouth is one in daylight and a draught.
        expect(local.s - c.portal, 'a glow worm sits well inside the portal, past the rock a spring mouth reshapes (#819)').toBeGreaterThan(6)
        const sc = local.s < -c.apron ? -c.apron : local.s > endS ? endS : local.s
        expect(y - floorAt(c, sc), 'a glow worm is overhead, out of the lane').toBeGreaterThan(2)
        expect(colony.normals[i * 3 + 1], 'a glow worm hangs from a roof or an overhang').toBeLessThan(0)
      }
    }
    expect(lights, 'the world has glow worms').toBeGreaterThan(200)
  }, 120000)

  it('hang in front of the rock that is drawn, and light that same rock', () => {
    const data = world('alpine', 4)
    // The two smallest: the largest takes seconds to mesh and is made the same way.
    const hosts = (data.caverns ?? []).filter(c => cavernHostsGlowWorms(data, c)).sort((a, b) => a.clearRadius - b.clearRadius).slice(0, 2)
    let lights = 0, lit = 0
    for (const c of hosts) {
      const original = planGlowWorms(data, c, GLOW_WORM_LOOK)
      if (!original) continue
      // Put a root directly under one of the lights. The colony must
      // move off the skirt without losing lights or leaving the rock.
      const root = { x: original.positions[0], z: original.positions[2], radius: 1 }
      const colony = planGlowWorms(data, c, GLOW_WORM_LOOK, undefined, [root])!
      expect(colony.count).toBe(original.count)
      expect(Math.hypot(colony.positions[0] - root.x, colony.positions[2] - root.z)).toBeGreaterThan(root.radius)
      // Both are measured from the middle of the cavern.
      const { positions: p, indices } = buildCavernVolume(data, c, 1).rock
      const key = (x: number, y: number, z: number): string => `${Math.round(x * 50)},${Math.round(y * 50)},${Math.round(z * 50)}`
      const known = new Set<string>(), over = new Map<string, number[]>()
      for (let q = 0; q < indices.length; q += 3) {
        const v = [indices[q] * 3, indices[q + 1] * 3, indices[q + 2] * 3]
        const xs = v.map(a => p[a]), ys = v.map(a => p[a + 1]), zs = v.map(a => p[a + 2])
        for (let a = 0; a < 3; a++) {
          const b = (a + 1) % 3
          for (const m of [0, 0.5]) {
            const x = xs[a] + (xs[b] - xs[a]) * m, y = ys[a] + (ys[b] - ys[a]) * m, z = zs[a] + (zs[b] - zs[a]) * m
            // And the squares round it, so that a millimetre of rounding is not a miss.
            for (const e of [-0.004, 0.004]) for (const f of [-0.004, 0.004]) for (const g of [-0.004, 0.004]) known.add(key(x + e, y + f, z + g))
          }
        }
        for (let x = Math.floor(Math.min(...xs)); x <= Math.floor(Math.max(...xs)); x++) for (let z = Math.floor(Math.min(...zs)); z <= Math.floor(Math.max(...zs)); z++) {
          const at = over.get(`${x},${z}`)
          if (at) at.push(q)
          else over.set(`${x},${z}`, [q])
        }
      }
      // The first drawn rock straight up from a hand under each light is just over the light.
      let behind = 0
      for (let i = 0; i < colony.count; i++) {
        const x = colony.positions[i * 3], y = colony.positions[i * 3 + 1], z = colony.positions[i * 3 + 2]
        let first = Infinity
        for (const q of over.get(`${Math.floor(x)},${Math.floor(z)}`) ?? []) {
          const a = indices[q] * 3, b = indices[q + 1] * 3, d = indices[q + 2] * 3
          const ax = p[a], az = p[a + 2], bx = p[b] - ax, bz = p[b + 2] - az, dx = p[d] - ax, dz = p[d + 2] - az
          const det = bx * dz - dx * bz
          if (Math.abs(det) < 1e-9) continue
          const e = ((x - ax) * dz - dx * (z - az)) / det, f = (bx * (z - az) - (x - ax) * bz) / det
          if (e < 0 || f < 0 || e + f > 1) continue
          const h = p[a + 1] + e * (p[b + 1] - p[a + 1]) + f * (p[d + 1] - p[a + 1])
          if (h > y - 0.2) first = Math.min(first, h)
        }
        if (first < y) behind++
      }
      expect(behind, 'a glow worm is hidden behind the rock it hangs from').toBe(0)
      let off = 0
      const l = colony.lit.positions
      for (let i = 0; i < l.length; i += 3) if (!known.has(key(l[i], l[i + 1], l[i + 2]))) off++
      expect(off, 'glow is drawn off the rock').toBe(0)
      lights += colony.count
      lit += colony.lit.indices.length / 3
    }
    expect(lights, 'the caves have glow worms').toBeGreaterThan(100)
    expect(lit, 'and they light their rock').toBeGreaterThan(100)
  }, 120000)

  it('hang over the water of a flooded cave, lights and silk, never in it', () => {
    const data = world('alpine', 4)
    let lights = 0, mirrored = 0
    for (const c of (data.caverns ?? []).filter(h => cavernHostsGlowWorms(data, h))) {
      // Flooded deep enough to cover the lower overhangs of its walls.
      const level = floorAt(c, tunnelEndS(c)) + 3.5
      const colony = planGlowWorms(data, c, GLOW_WORM_LOOK, () => level)
      if (!colony) continue
      lights += colony.count
      mirrored += colony.overWater.length
      // Every reflection knows the roof it is seen under, and that roof is over the water.
      expect(colony.lips.length, 'a reflection without its lip').toBe(colony.overWater.length * 3)
      for (let i = 1; i < colony.lips.length; i += 3) if (!(colony.lips[i] > level)) throw new Error('a lip under the water hides every reflection')
      let drowned = 0
      for (let i = 0; i < colony.lit.glow.length; i++) if (colony.lit.positions[i * 3 + 1] < level) drowned = Math.max(drowned, colony.lit.glow[i])
      expect(drowned, 'no glow is seen on rock under the water').toBeLessThan(0.001)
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
    const a = planGlowWorms(data, c, GLOW_WORM_LOOK)!, b = planGlowWorms(data, c, GLOW_WORM_LOOK)!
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

  it('mind a fast vehicle, and not a player who looks round or zooms out', () => {
    const data = world('alpine', 4)
    const camera = new THREE.PerspectiveCamera()
    // Far from every cave, so nothing is planned and only the disturbance runs.
    const c = (data.caverns ?? []).find(h => cavernHostsGlowWorms(data, h))!
    const x = c.centreX + data.size / 2, z = c.centreZ + data.size / 2
    let speed = 0
    const worms = new CaveGlowWorms(new THREE.Scene(), { data } as unknown as HeightSampler, camera, () => -Infinity, () => 1, () => ({ x, z, speed }))
    const drive = (seconds: number, turn: number): number => {
      for (let i = 0; i < seconds * 60; i++) {
        const a = turn * i / 60
        camera.position.set(x + Math.cos(a) * 18, 5, z + Math.sin(a) * 18)
        worms.update(1 / 60)
      }
      return glowWormUniforms.disturb.value.w
    }
    expect(drive(3, 4), 'a parked player spinning a zoomed out camera dims the roof').toBe(0)
    speed = 60
    expect(drive(4, 0), 'an engine at full speed troubles nothing').toBeGreaterThan(0.5)
    worms.dispose()
  }, 120000)

  it('come up when finished beside the player, are whole for one who starts there, and settle', async () => {
    const data = world('alpine', 4)
    const host = (data.caverns ?? []).filter(c => cavernHostsGlowWorms(data, c)).sort((a, b) => a.clearRadius - b.clearRadius).find(c => planGlowWorms(data, c, GLOW_WORM_LOOK))!
    // One more cave than are kept, all in reach at once. A still clock lets a plan finish in one frame.
    const near = Array.from({ length: COLONY_CAP + 1 }, () => ({ ...host }))
    vi.spyOn(performance, 'now').mockReturnValue(0)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(host.centreX, floorAt(host, tunnelEndS(host)) + 2, host.centreZ)
    const make = () => new CaveGlowWorms(new THREE.Scene(), { data: { ...data, caverns: near } } as unknown as HeightSampler, camera)
    const worms = make()
    worms.update(1 / 60)
    expect(worms.built.length).toBe(1)
    expect(worms.built[0].rise, 'a whole roof of lights switches on in one frame').toBe(0)
    let last = 0
    for (let i = 0; i < 300; i++) {
      worms.update(1 / 60)
      const rise = worms.built[0].rise
      if (rise < last || rise - last > 0.05) throw new Error(`a colony jumps from ${last} to ${rise}`)
      last = rise
    }
    expect(last, 'and it comes all the way up').toBe(1)
    const kept = worms.built.map(b => b.cavern)
    expect(kept.length).toBe(COLONY_CAP)
    for (let i = 0; i < 10; i++) worms.update(1 / 60)
    expect(worms.built.map(b => b.cavern).every((c, i) => c === kept[i]), 'four caves close together are planned again for ever').toBe(true)
    worms.dispose()

    const begun = make()
    await begun.warmCpuDuringBatch(async () => {})
    expect(begun.built.map(b => b.rise), 'a player who starts in a cave watches its lights come on').toEqual([1])
    begun.dispose()

    // A late mesh must not keep the entry cover up. Once in range the
    // lights still come on, even if that mesh never arrives (#1383).
    const late = new CaveGlowWorms(new THREE.Scene(), { data: { ...data, caverns: [host] } } as unknown as HeightSampler,
      camera, undefined, undefined, undefined, () => undefined)
    await late.warmCpuDuringBatch(async () => { throw new Error('waiting under cover for an unbuilt roof') })
    expect(late.built).toHaveLength(0)
    late.update(1 / 60)
    expect(late.built[0]?.lights).toBeGreaterThan(0)
    late.dispose()
  }, 120000)

  it('are drawn at every level on desktop and phone, and default the same on both channels', () => {
    for (const profile of ['desktop', 'mobile'] as const) {
      for (const level of [0, 1, 2, 3, 4, 5] as const) {
        const share = presetCell(glowWormShare.def.id, level, profile) ?? glowWormShare.def.default
        expect(Number(share), `${profile} level ${level}`).toBeGreaterThan(0)
      }
    }
    expect(caveGlowWorms.def.default, 'caves hold glow worms').toBe(true)
    expect((caveGlowWorms.def as { betaDefault?: unknown }).betaDefault).toBeUndefined()
  })
})
