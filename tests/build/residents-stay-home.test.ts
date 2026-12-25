/**
 * A road on the far side of Glacial moves neither the Yeti camp nor the polar bears (#542).
 *
 * The bug this catches: a home was the best scored place in the world as it stood, and a road close by is
 * worth a lot. On this world somebody drawing one past an empty cave had the family, its fire and its seats
 * move a kilometre over to it, and both bear families moved out of their way.
 *
 * And water somebody pours across the family's walk: they went on walking their old round, through the pond.
 */
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { MIN_POND, SCULPT, pondRefusal } from '../../src/world/terrain/sculpt'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { generateTerrain, type GenerateOptions } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapCoord, wrapDelta } from '../../shared/wrap'

function world(how?: GenerateOptions, seed = 6) {
  applyPlanet('ice', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const d = generateTerrain(seed, currentTerrainSettings(), how ? { ...how, made: true } : {})
  sealSeam(d)
  if (d.made) sealSeam(d.made)
  return d
}

it('leaves Glacial\'s residents at home when somebody draws a road past another cave', () => {
  const plain = world(), at0 = planResidents(plain, new HeightSampler(plain)), { size } = plain
  const homes = (p: typeof at0) => ({ camp: p.gathering?.hearth, homes: [p.yeti, ...p.bears].map(h => h && { x: h.x, z: h.z, stops: h.group.stops.map(stop => [stop.x, stop.z]) }) })
  expect(at0.yeti, 'a Yeti family to watch').toBeDefined()
  const lived = [at0.yeti, ...at0.bears].filter(h => h !== undefined)
  const apart = (a: { x: number; z: number }, x: number, z: number) => Math.hypot(wrapDelta(a.x, x, size), wrapDelta(a.z, z, size))
  // In front of each empty cave, where a family would live, with nobody's home near.
  const caves = (plain.caverns ?? []).map(c => ({ x: wrapCoord(c.x - c.dirX * (c.apron + 20), size), z: wrapCoord(c.z - c.dirZ * (c.apron + 20), size) }))
    .filter(p => lived.every(h => apart(h, p.x, p.z) > 200))
  expect(caves.length, 'empty caves').toBeGreaterThan(2)
  for (const { x, z } of caves) {
    const now = world({ paths: { v: 1, r: [[x - 60, z + 32, x, z + 32, x + 60, z + 32]], s: [] } })
    expect(homes(planResidents(now, new HeightSampler(now))), `a road at ${x.toFixed(0)}, ${z.toFixed(0)}`).toEqual(homes(at0))
  }
}, 60_000)

it('walks the Yeti family round a pond poured on their path', () => {
  const seed = 3 // Whose family walks open ground: on world 6 every step is by a road or something standing.
  const plain = world(undefined, seed), { yeti } = planResidents(plain, new HeightSampler(plain)), { size } = plain
  expect(yeti, 'a Yeti family to watch').toBeDefined()
  const apart = (a: { x: number; z: number }, x: number, z: number) => Math.hypot(wrapDelta(a.x, x, size), wrapDelta(a.z, z, size))
  const steps = (home: typeof yeti) => home!.group.members.flatMap(m => m.legs.flatMap(({ path }) => Array.from({ length: path.n }, (_, i) => ({ x: path.x[i], z: path.z[i] }))))
  // On the step of their round furthest from home whose ground takes a pond at all.
  const round = steps(yeti).sort((a, b) => apart(yeti!, b.x, b.z) - apart(yeti!, a.x, a.z))
  const spot = round.find(p => !pondRefusal(plain, p.x, p.z, MIN_POND))
  expect(spot, 'ground on their round that takes a pond').toBeDefined()
  const wet = world({ sculpt: [{ t: SCULPT.pond, x: spot!.x, z: spot!.z, r: MIN_POND, a: 0 }] }, seed)
  const [pond] = wet.lava.pools.filter(p => p.player)
  expect(pond, 'the pond was poured').toBeDefined()
  expect(steps(yeti).some(p => apart(pond, p.x, p.z) < pond.radius), 'it lies on their old round').toBe(true)
  const now = planResidents(wet, new HeightSampler(wet)).yeti
  expect(now, 'the family still lives here').toBeDefined()
  for (const p of steps(now)) expect(apart(pond, p.x, p.z), `a step at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeGreaterThan(pond.radius)
}, 60_000)
