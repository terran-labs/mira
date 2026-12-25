/**
 * A road on the far side of Glacial moves neither the Yeti camp nor the polar bears (#542).
 *
 * The bug this catches: a home was the best scored place in the world as it stood, and a road close by is
 * worth a lot. On this world somebody drawing one past an empty cave had the family, its fire and its seats
 * move a kilometre over to it, and both bear families moved out of their way.
 */
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { generateTerrain, type GenerateOptions } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapCoord, wrapDelta } from '../../shared/wrap'

function world(how?: GenerateOptions) {
  applyPlanet('ice', 6, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const d = generateTerrain(6, currentTerrainSettings(), how ? { ...how, made: true } : {})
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
