import { beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { createCast } from '../../src/world/creatures/cast'
import { GOLDEN_TROUT } from '../../src/world/creatures/goldenTrout'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { drain } from '../../src/core/sliced'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { isFeaturePermitted, resolveBiomeContext } from '../../src/world/biomeCanon'
import { lastLight, troutAt } from '../../src/world/creatures/goldenTrout/motion'
import { troutHomes, type Pool } from '../../src/world/creatures/goldenTrout/plan'
import { sharedTerrain } from './sharedTerrain'

let lake: Pool, falls: Pool, size: number, water: (x: number, z: number) => number
let sampler: HeightSampler
beforeAll(() => {
  applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(373048, currentTerrainSettings(), { sealed: true })
  size = data.size
  sampler = new HeightSampler(data)
  water = faunaGround(sampler, seaLevel()).stillWater
  const forest = forestOccupancy(data)
  const pools = drain(troutHomes({ data, sampler, stillWater: water, liquidHeightAt: water,
    clear: (x, z, r) => !forest.overlaps(x, z, r) }))
  lake = pools.find(p => p.view)!
  falls = pools.find(p => p.drop)!
})

it.each(['normal', 'interrupted', 'omitted'])('knows the school early and shows the painted fish with %s preparation', async mode => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), systems = new Set<System>()
  camera.position.set(lake.x, lake.y + 1, lake.z)
  const stage = { scene, camera, worldInView: false, isPaused: true,
    add: (s: System) => systems.add(s), remove: (s: System) => systems.delete(s) }
  const game = stage as unknown as Game
  const data = sampler.data, forest = forestOccupancy(data)
  const cast = createCast({ data, sampler, game, stillWater: water, liquidHeightAt: water,
    clear: (x, z, r) => !forest.overlaps(x, z, r) }, [GOLDEN_TROUT])!
  try {
    const start = cast.whereabouts('golden-trout', 0)!
    expect(start.x).toBe(lake.view!.aim.x)
    const marks: number[] = [], fish: number[] = []
    forEachWildlifeMark(m => { if (m.kind === 'golden-trout') marks.push(m.x) })
    forEachWildlife((x, _y, _z, _r, _b, id) => { if (id === 'golden-trout') fish.push(x) })
    expect(marks).toContain(lake.x)
    expect(fish.length).toBeGreaterThanOrEqual(lake.runs.length)
    const [warm] = systems
    const [sample] = [...warm.precompileMeshes!()]
    const map = (sample.material as THREE.MeshStandardNodeMaterial).map as THREE.DataTexture
    expect(map.image.data!.every(v => v === 255)).toBe(true)
    if (mode === 'normal') await warm.warmCpuDuringBatch!(async () => {})
    else if (mode === 'interrupted') cast.living[0].member.finishEntry!()
    else {
      stage.worldInView = true
      await vi.waitFor(() => {
        cast.update(1)
        expect(scene.children.some(m => m.userData.articulatedFauna && m.visible)).toBe(true)
      }, { timeout: 5000, interval: 10 })
    }
    expect(map.image.data!.some(v => v !== 255)).toBe(true)
    const bodies = [...warm.precompileMeshes!()].filter(m => m.userData.articulatedFauna)
    expect(bodies).toHaveLength(3)
    expect(bodies.some(m => m.visible)).toBe(true)
    for (const mesh of bodies) {
      expect(mesh.material).toBe(sample.material)
      expect(Object.keys(mesh.geometry.attributes).sort()).toEqual(Object.keys(sample.geometry.attributes).sort())
    }
    expect(cast.whereabouts('golden-trout', 0)!.x).toBe(start.x)
  } finally { cast.dispose() }
  expect(systems.size).toBe(0)
  expect(scene.children).toHaveLength(0)
})

it('opens on a dry shore in fresh Sierra and leaves legacy Alpine alone', () => {
  const settings = sampler.data.settings
  expect(isFeaturePermitted(resolveBiomeContext({ settings }), 'fauna:golden-trout')).toBe(true)
  expect(isFeaturePermitted(resolveBiomeContext({ settings: { ...settings, alpineRevision: 0 } }), 'fauna:golden-trout')).toBe(false)
  const { x, z } = lake.view!.entry
  expect(sampler.heightAt(x, z)).toBeGreaterThanOrEqual(water(x, z))
  expect(falls).toBeDefined()
})

it('turns through both views of a visitor directly astern without snapping across the pool (#1148)', () => {
  const fps = 60
  for (const second of [94.294, 99.811]) {
    let previous: number | undefined
    for (let k = -6; k <= 6; k++) {
      const t = second + k / fps
      const distance = 3 + 40 * (1 - THREE.MathUtils.smoothstep(t, 90, 96))
      const car = { id: 1, x: lake.x + distance, y: lake.y + 1, z: lake.z, radius: 2 }
      const p = troutAt(lake, 10, 1_800_000_000 + t, 0, [car], size, water)!
      // The chord at the nose ignores whole revolutions in the yaw representation.
      // Even the fast run below allows only seven metres per second.
      if (previous !== undefined) expect(p.length * Math.abs(Math.sin((p.yaw - previous) / 2))).toBeLessThan(7 / fps)
      previous = p.yaw
    }
  }
})

it('the first rings precede rolls and leaps, and the old trout never leaves the water', () => {
  const light = lastLight(17.5, 18)
  let ring = Infinity, roll = Infinity, leap = Infinity, oldRoll = false, oldLeap = false
  const touched = new Set<number>()
  for (let frame = 0; frame < 48 * 20; frame++) {
    const t = frame / 20
    for (let i = 0; i < lake.runs.length; i++) {
      const p = troutAt(lake, i, t, light, [], size, water)!
      if (p.y > p.level - .048) { ring = Math.min(ring, t); touched.add(i) }
      if (Math.abs(p.roll) > 1) roll = Math.min(roll, t)
      if (p.y > p.level + p.length / 2) leap = Math.min(leap, t)
      if (p.length > .6) {
        oldRoll ||= Math.abs(p.roll) > 1
        oldLeap ||= p.air > 0
      }
    }
  }
  expect(ring).toBeLessThan(roll)
  expect(roll).toBeLessThan(leap)
  expect(leap).toBeLessThan(10)
  expect(touched.size).toBe(lake.runs.length)
  expect(oldRoll && !oldLeap).toBe(true)
})

it('leaps in turn and waits for the smallest before drifting back down', () => {
  const top = new Set<number>()
  let allAbove = false, overlap = false
  for (let k = 0; k < (falls.runs.length * 5 + 6) * 20; k++) {
    let above = 0, leaping = 0
    falls.runs.forEach((r, i) => {
      const p = troutAt(falls, i, k / 20, 0, [], size, water)!
      if (p.air > .1) leaping++
      if ((p.x - r.x) * r.dx + (p.z - r.z) * r.dz > .75 && p.y < p.level) { top.add(i); above++ }
    })
    overlap ||= leaping > 1
    allAbove ||= above === falls.runs.length
  }
  expect(top.size).toBe(falls.runs.length)
  expect(allAbove && !overlap).toBe(true)
})

for (const fps of [20, 30, 60]) for (const parked of [false, true]) {
  it(`stays home and clear at ${fps} fps, ${parked ? 'beside a parked vehicle' : 'in open water'}`, () => {
    for (const pool of [lake, falls]) {
      const r = pool.runs.reduce((best, run) =>
        run.x * run.dx + run.z * run.dz > best.x * best.dx + best.z * best.dz ? run : best)
      const car = { id: 1, x: r.x + 2.8 * r.dx, z: r.z + 2.8 * r.dz, y: pool.y + .3,
        heading: Math.atan2(r.dx, r.dz), beam: .96, long: 1.98 }
      const cars = parked ? [car] : []
      const previous = new Map<number, NonNullable<ReturnType<typeof troutAt>>>()
      for (let frame = 0; frame <= 48 * fps; frame++) {
        const now = frame / fps
        const live = []
        for (let i = 0; i < pool.runs.length; i++) {
          const p = troutAt(pool, i, now, 1, cars, size, water)!
          if (!(Number.isFinite(p.x + p.y + p.z + p.yaw + p.pitch) && p.y > sampler.heightAt(p.x, p.z))) throw Error('through the bed')
          const home = pool.runs[i]
          if (Math.hypot(p.x - home.x, p.z - home.z) > 2) throw Error('left the pool')
          const a = p.x - car.x, b = p.z - car.z
          if (parked && Math.abs(a * r.dx + b * r.dz) < car.long + p.length / 2 &&
            Math.abs(b * r.dx - a * r.dz) < car.beam + p.length / 2) throw Error('through a wheel')
          for (const q of live) if (Math.hypot(p.x - q.x, p.z - q.z) < (p.length + q.length) / 2) throw Error('overlap')
          live.push(p)
          const prior = previous.get(i)
          if (prior && Math.hypot(p.x - prior.x, p.z - prior.z, p.y - prior.y) > .5 + 7 / fps) throw Error('jump between frames')
          previous.set(i, p)
          if (frame % (fps * 6) === 0) expect(troutAt(pool, i, now, 1, cars, size, water)).toEqual(p)
        }
      }
    }
  })
}
