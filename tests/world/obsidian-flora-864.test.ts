import * as T from 'three/webgpu'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { floraLivingArrival } from '../../shared/livingArrivalParams'
import { obsidianFloraBudget, obsidianFloraReach } from '../../shared/obsidianFloraParams'
import { params } from '../../shared/params'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { presetFor } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { nearEnclosurePlan } from '../../src/world/terrain/caves/enclosurePlan'
import { shadowQuality } from '../../src/world/sky/skyParams'
import { bankAt } from '../../src/world/terrain/lavaBanks'
import { createObsidianGrove } from '../../src/world/terrain/obsidianFlora/grove'
import { ObsidianFlora } from '../../src/world/terrain/obsidianFlora/ObsidianFlora'
import { growPlant } from '../../src/world/terrain/obsidianFlora/plants'
import {
  ARRIVAL_CLEAR, LANE_HALF, LANE_LENGTH, LAVA_CLEAR, OBSIDIAN_KINDS, OBSIDIAN_SHAPE, PAD_CLEAR_LOW, PAD_CLEAR_TALL,
  arrivalForward, obsidianPlantSites,
} from '../../src/world/terrain/obsidianFlora/sites'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { validateShaderMesh } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
function world(seed: number, on = 1, planet: 'obsidian' | 'volcanic' = 'obsidian') {
  applyPlanet(planet, seed)
  params.set(floraLivingArrival.def.id, on)
  snapSeaLevel()
  return new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
}
afterAll(() => {
  for (const p of [floraLivingArrival, obsidianFloraReach, obsidianFloraBudget, shadowQuality]) params.set(p.def.id, p.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('the shapes', () => {
  it('stay inside the room the placement keeps for them, so no crown grows through its neighbour', () => {
    for (const kind of OBSIDIAN_KINDS) for (const tier of [0, 1, 2] as const) {
      const geo = growPlant(kind, tier), p = geo.getAttribute('position')
      let reach = 0
      for (let i = 0; i < p.count; i++) reach = Math.max(reach, Math.hypot(p.getX(i), p.getZ(i)))
      expect(reach, `${kind} ${tier}`).toBeLessThanOrEqual(OBSIDIAN_SHAPE[kind].radius)
      expect(geo.boundingBox!.max.y, `${kind} ${tier}`).toBeLessThanOrEqual(OBSIDIAN_SHAPE[kind].height)
      // Rooted under the ground.
      expect(geo.boundingBox!.min.y, `${kind} ${tier}`).toBeLessThan(0)
      for (const name of ['position', 'normal', 'pigment', 'flesh'])
        expect((geo.getAttribute(name).array as Float32Array).every(Number.isFinite), `${kind} ${tier} ${name}`).toBe(true)
      geo.dispose()
    }
  })
})

describe.each(SEEDS)('seed', seed => {
  let sampler: HeightSampler
  let sites: ReturnType<typeof obsidianPlantSites>
  beforeAll(() => {
    sampler = world(seed)
    sites = obsidianPlantSites(sampler.data, sampler)
  })

  it('gives every player the same plants, of every kind', () => {
    expect(obsidianPlantSites(sampler.data, sampler)).toEqual(sites)
    expect(new Set(sites.map(s => s.kind)).size).toBe(OBSIDIAN_KINDS.length)
  })

  it('never stands a plant on a pad, in the arrival lane, on a road or base, in lava or on its banks', () => {
    const { data } = sampler, start = materializationPointOf(sampler), f = arrivalForward(start.heading)
    const banks = {
      worldSize: data.size, strips: data.lava.rivers.map(r => ({ points: r.points, half: r.width / 2 })),
      discs: [...data.lava.pools, ...(data.lava.lake ? [data.lava.lake] : [])],
    }
    const hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    const wrong: string[] = []
    for (const s of sites) {
      const low = s.kind === 'fern' || s.kind === 'moss', at = `${s.kind} ${s.x.toFixed(1)} ${s.z.toFixed(1)}`
      for (const pad of [start, ...data.layout.spawns]) {
        const clear = wrapDistance(pad.x, pad.z, start.x, start.z, data.size) < 1 ? ARRIVAL_CLEAR : low ? PAD_CLEAR_LOW : PAD_CLEAR_TALL
        if (wrapDistance(pad.x, pad.z, s.x, s.z, data.size) < clear + s.radius - 1e-6) wrong.push(`${at} pad`)
      }
      const dx = wrapDelta(start.x, s.x, data.size), dz = wrapDelta(start.z, s.z, data.size)
      const along = dx * f.x + dz * f.z, side = Math.abs(dx * f.z - dz * f.x)
      if (along > 0 && along < LANE_LENGTH && side < LANE_HALF + s.radius - 1e-6) wrong.push(`${at} lane`)
      const ix = Math.min(data.resolution - 1, Math.round((s.x + data.size / 2) / data.cell))
      const iz = Math.min(data.resolution - 1, Math.round((s.z + data.size / 2) / data.cell))
      if (data.roadDist[iz * data.resolution + ix] < ROAD_FLAT_HALF + s.radius) wrong.push(`${at} road`)
      for (const b of data.spaceBases ?? [])
        if (wrapDistance(b.x, b.z, s.x, s.z, data.size) < Math.max(b.footprintRadius, b.gradeRadius ?? 0) + s.radius) wrong.push(`${at} base`)
      if (nearEnclosurePlan(data, s.x, s.z, s.radius)) wrong.push(`${at} cave`)
      if (bankAt(banks, s.x, s.z, LAVA_CLEAR + s.radius - 1e-3, hit)) wrong.push(`${at} lava`)
    }
    expect(wrong).toEqual([])
  })

  it('stands every plant whole on dry ground, and none through another', () => {
    const { data } = sampler, wrong: string[] = []
    const cells = new Map<string, typeof sites>()
    for (const s of sites) {
      if (![s.x, s.y, s.z, s.scale, s.tall, s.yaw, s.radius, s.leanX, s.leanZ, s.tint].every(Number.isFinite)) wrong.push('not a number')
      if (s.y !== sampler.heightAt(s.x, s.z) || s.y <= 1) wrong.push(`${s.kind} at ${s.y}`)
      const cx = Math.floor(s.x / 4), cz = Math.floor(s.z / 4)
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of cells.get(`${cx + i} ${cz + j}`) ?? [])
        if (wrapDistance(o.x, o.z, s.x, s.z, data.size) < o.radius + s.radius) wrong.push(`${o.kind} through ${s.kind}`)
      const key = `${cx} ${cz}`
      cells.set(key, [...cells.get(key) ?? [], s])
    }
    expect(wrong).toEqual([])
  })

  it('fills the first view: a flowering globe, globes, reeds and ferns close by on each side of the lane', () => {
    const start = materializationPointOf(sampler), f = arrivalForward(start.heading)
    for (const hand of [1, -1]) {
      const seen = sites.filter(s => {
        const dx = wrapDelta(start.x, s.x, sampler.data.size), dz = wrapDelta(start.z, s.z, sampler.data.size)
        const along = dx * f.x + dz * f.z, side = (dx * f.z - dz * f.x) * hand
        return along > 0 && along < 55 && side > 0 && side < 45
      })
      for (const [kind, least] of [['spire', 1], ['globe', 3], ['reed', 2], ['fern', 3]] as const)
        expect(seen.filter(s => s.kind === kind).length, `${kind} on side ${hand}`).toBeGreaterThanOrEqual(least)
    }
  })
})

describe('the setting', () => {
  it('off, and on any other world, grows nothing and loads nothing', async () => {
    for (const [on, planet] of [[0, 'obsidian'], [1, 'volcanic']] as const) {
      const sampler = world(1, on, planet), scene = new T.Scene()
      expect(obsidianPlantSites(sampler.data, sampler)).toEqual([])
      const flora = new ObsidianFlora(scene, sampler, new T.PerspectiveCamera(), () => true, () => [])
      flora.rebuild()
      flora.update(1 / 60)
      await flora.warmCpuDuringBatch(async () => {})
      expect([...flora.precompileMeshes()].length).toBe(0)
      expect(scene.children.length).toBe(0)
      flora.dispose()
    }
  })
})

describe('the arrival view', () => {
  it('keeps to the triangles and draws a desktop at High and a phone at Medium can afford', () => {
    for (const seed of SEEDS.slice(0, 2)) {
      const sampler = world(seed), scene = new T.Scene()
      const grove = createObsidianGrove(scene, sampler, [])!
      const start = materializationPointOf(sampler), f = arrivalForward(start.heading)
      for (const [level, profile, triangles, draws, aspect] of [[3, 'desktop', 90000, 9, 16 / 9], [2, 'mobile', 25000, 9, 9 / 19]] as const) {
        const preset = presetFor(level, profile)
        for (const p of [obsidianFloraReach, obsidianFloraBudget, shadowQuality]) params.set(p.def.id, preset[p.def.id] as number)
        const camera = new T.PerspectiveCamera(60, aspect, 0.1, 3000)
        camera.position.set(start.x - f.x * 8, start.y + 3, start.z - f.z * 8)
        camera.lookAt(start.x + f.x * 40, start.y + 1, start.z + f.z * 40)
        camera.updateMatrixWorld()
        grove.update(1 / 60, camera)
        const drawn = grove.stats()
        console.log(`seed ${seed} ${profile} level ${level}: ${drawn.triangles} triangles in ${drawn.draws} draws, ${drawn.shadows} in each shadow cascade`)
        expect(drawn.triangles).toBeGreaterThan(0)
        expect(drawn.triangles).toBeLessThanOrEqual(triangles)
        expect(drawn.draws).toBeLessThanOrEqual(draws)
      }
      grove.dispose()
      expect(scene.children.length).toBe(0)
    }
  })

  it('casts shadows only while they are on, and prepares them before play so the first one does not freeze it', () => {
    const sampler = world(1), scene = new T.Scene(), grove = createObsidianGrove(scene, sampler, [])!
    const start = materializationPointOf(sampler), camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 3000)
    const plant = grove.sites.find(s => s.kind === 'globe')!
    camera.position.set(plant.x, plant.y + 1, plant.z + 4)
    camera.lookAt(plant.x, start.y, plant.z)
    camera.updateMatrixWorld()
    expect([...grove.precompileMeshes(camera)].map(mesh => mesh.castShadow).sort()).toEqual([false, true])
    for (const on of [1, 0]) {
      params.set(shadowQuality.def.id, on)
      grove.update(1 / 60, camera)
      expect(grove.stats().shadows > 0).toBe(on > 0)
    }
    grove.dispose()
  })

  it('holds the wind still while the game is paused', () => {
    const sampler = world(1), grove = createObsidianGrove(new T.Scene(), sampler, [])!, camera = new T.PerspectiveCamera()
    grove.update(1, camera)
    const phase = grove.skin.windPhase.value, bend = grove.skin.windBend.value
    grove.update(0, camera)
    expect(grove.skin.windPhase.value).toBe(phase)
    expect(grove.skin.windBend.value).toBe(bend)
    grove.dispose()
  })

  it('compiles, so the plants are not missing on a real graphics card', () => {
    const sampler = world(1), grove = createObsidianGrove(new T.Scene(), sampler, [])!
    for (const mesh of grove.precompileMeshes(new T.PerspectiveCamera())) expect(validateShaderMesh(mesh)).toEqual([])
    grove.dispose()
  })
})
