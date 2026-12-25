/**
 * Work on the far side of Glacial moves neither the Yeti camp nor the polar bears (#542).
 *
 * The bug this catches: a home was the best scored place on the ground as it stood. A bowl is a better home
 * than open ground and a road close by is better again, so somebody digging or drawing half a kilometre
 * away had the family, its fire and its seats move over to what they had just made.
 */
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { generateTerrain, type GenerateOptions } from '../../src/world/terrain/generate'
import { holdAt, structureHold } from '../../src/world/terrain/heldGround'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapDelta } from '../../shared/wrap'

function world(how?: GenerateOptions) {
  applyPlanet('ice', 11, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const d = generateTerrain(11, currentTerrainSettings(), how ? { ...how, made: true } : {})
  sealSeam(d)
  if (d.made) sealSeam(d.made)
  return d
}

it('leaves Glacial\'s residents at home when somebody builds far from them', () => {
  const plain = world(), s = new HeightSampler(plain), at0 = planResidents(plain, s)
  const homes = (p: typeof at0) => [p.yeti, ...p.bears].map(h => h && { x: h.x, z: h.z, stops: h.group.stops.map(stop => [stop.x, stop.z]) })
  expect(at0.yeti, 'a Yeti family to watch').toBeDefined()
  const lived = [at0.yeti, ...at0.bears].filter(h => h !== undefined), pad = plain.layout.spawns[0], held = structureHold(plain), n = plain.resolution
  const apart = (a: { x: number; z: number }, x: number, z: number) => Math.hypot(wrapDelta(a.x, x, plain.size), wrapDelta(a.z, z, plain.size))
  // Good places they do not live in: level, dry, about as far from the pad as they like, nobody's home within reach of a brush.
  const level = (x: number, z: number) => {
    const h = s.heightAt(x, z)
    return Math.max(...Array.from({ length: 8 }, (_, i) => Math.abs(s.heightAt(x + 30 * Math.cos(i * Math.PI / 4), z + 30 * Math.sin(i * Math.PI / 4)) - h)))
  }
  const places = Array.from(plain.heights.keys()).filter(i => i % 11 === 0 && plain.heights[i] > 8 && plain.roadDist[i] > 50)
    .map(i => ({ x: (i % n) * plain.cell - plain.size / 2, z: Math.floor(i / n) * plain.cell - plain.size / 2 }))
    .filter(p => Math.abs(apart(pad, p.x, p.z) - 320) < 130 && holdAt(plain, held, p.x, p.z) === 0 && lived.every(h => apart(h, p.x, p.z) > 260))
    .map(p => ({ ...p, rough: level(p.x, p.z) })).sort((a, b) => a.rough - b.rough)
    .reduce<{ x: number; z: number }[]>((kept, p) => kept.length < 5 && kept.every(k => apart(k, p.x, p.z) > 90) ? [...kept, p] : kept, [])
  expect(places.length, 'places to build').toBeGreaterThan(2)
  const moved: string[] = []
  for (const { x, z } of places) for (const [what, how] of [
    ['a bowl', { sculpt: [{ t: SCULPT.carve, x, z, r: 56, a: 9 }] }],
    ['a road', { paths: { v: 1, r: [[x - 40, z + 34, x, z + 34, x + 40, z + 34]], s: [] } }],
  ] as [string, GenerateOptions][]) {
    const now = world(how), after = planResidents(now, new HeightSampler(now))
    if (JSON.stringify(homes(after)) !== JSON.stringify(homes(at0)) || JSON.stringify(after.gathering?.hearth) !== JSON.stringify(at0.gathering?.hearth)) {
      moved.push(`${what} at ${x.toFixed(0)},${z.toFixed(0)}: the Yeti ${after.yeti ? apart(at0.yeti!, after.yeti.x, after.yeti.z).toFixed(0) + ' m away' : 'gone'}`)
    }
  }
  expect(moved).toEqual([])
}, 60_000)
