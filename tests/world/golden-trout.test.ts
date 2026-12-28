import { beforeAll, expect, it } from 'vitest'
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

it('opens on a dry shore in fresh Sierra and leaves legacy Alpine alone', () => {
  const settings = sampler.data.settings
  expect(isFeaturePermitted(resolveBiomeContext({ settings }), 'fauna:golden-trout')).toBe(true)
  expect(isFeaturePermitted(resolveBiomeContext({ settings: { ...settings, alpineRevision: 0 } }), 'fauna:golden-trout')).toBe(false)
  const { x, z } = lake.view!.entry
  expect(sampler.heightAt(x, z)).toBeGreaterThanOrEqual(water(x, z))
  expect(falls).toBeDefined()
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
