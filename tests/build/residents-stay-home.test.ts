/**
 * A road on the far side of Glacial moves neither the Yeti camp nor the polar bears (#542).
 *
 * The bug this catches: a home was the best scored place in the world as it stood, and a road close by is
 * worth a lot. On this world somebody drawing one past an empty cave had the family, its fire and its seats
 * move a kilometre over to it, and both bear families moved out of their way.
 *
 * And water somebody pours across the family's walk: they went on walking their old round, through the pond, or
 * through the outermost bend of a river, which read as dry ground to anybody asking from close by.
 */
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { MIN_POND, SCULPT, pondRefusal } from '../../src/world/terrain/sculpt'
import { riverEdgeDistance } from '../../src/world/terrain/forest'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import { generateTerrain, type GenerateOptions } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { openGround } from './homeGround'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapCoord, wrapDelta } from '../../shared/wrap'

function world(how?: GenerateOptions, seed = 6) {
  applyPlanet('ice', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const d = generateTerrain(seed, currentTerrainSettings(), how ? { ...how, made: true } : {})
  openGround(d)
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

/** A Yeti family's world, how to pour onto it, and every step of the family's round. */
function family(seed: number) {
  const plain = world(undefined, seed), { yeti } = planResidents(plain, new HeightSampler(plain)), { size } = plain
  // On some worlds they stay round their fire instead (#1087), and there is no round to pour on.
  expect(yeti, 'a Yeti family to watch').toBeDefined()
  const apart = (a: { x: number; z: number }, x: number, z: number) => Math.hypot(wrapDelta(a.x, x, size), wrapDelta(a.z, z, size))
  const steps = (home: typeof yeti) => home!.group.members.flatMap(m => m.legs.flatMap(({ path }) => Array.from({ length: path.n }, (_, i) => ({ x: path.x[i], z: path.z[i] }))))
  const roundOn = (wet: ReturnType<typeof world>) => {
    const now = planResidents(wet, new HeightSampler(wet)).yeti
    expect(now, 'the family still lives here').toBeDefined()
    return steps(now)
  }
  return { plain, yeti: yeti!, apart, round: steps(yeti), roundOn }
}

it('walks the Yeti family round a pond poured on their path', () => {
  const { plain, apart, round, roundOn } = family(5), spots: { x: number; z: number }[] = []
  // At the first places along their round, well apart, whose ground takes a pond.
  for (let i = 0; i < round.length && spots.length < 3; i += 80) {
    const { x, z } = round[i]
    if (spots.every(s => apart(s, x, z) > 14) && !pondRefusal(plain, x, z, MIN_POND)) spots.push({ x, z })
  }
  expect(spots.length, 'places on their round that take a pond').toBeGreaterThan(1)
  for (const { x, z } of spots) {
    const wet = world({ sculpt: [{ t: SCULPT.pond, x, z, r: MIN_POND, a: 0 }] }, 5), [pond] = wet.lava.pools.filter(p => p.player)
    expect(pond, 'the pond was poured').toBeDefined()
    expect(round.some(p => apart(pond, p.x, p.z) < pond.radius), 'it lies on their old round').toBe(true)
    for (const p of roundOn(wet)) expect(apart(pond, p.x, p.z), `a step at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeGreaterThan(pond.radius)
  }
}, 60_000)

it.each([5, 9])('walks the Yeti family round a river drawn across their path, on world %i', seed => {
  const { plain, yeti, round, roundOn } = family(seed), { size } = plain
  let crossed = 0
  // Springs all round the camp. Each finds its own way down, and those that cross the family's round count.
  for (let k = 0; k < 13; k++) {
    const far = 20 + (k % 6) * 12, spring = [wrapCoord(yeti.x + Math.cos(k * 2.4) * far, size), wrapCoord(yeti.z + Math.sin(k * 2.4) * far, size)] as const
    const wet = world({ paths: { v: 1, r: [], s: [spring] } }, seed), rivers = wet.lava.rivers.filter(r => r.player), own = { ...wet, lava: { ...wet.lava, rivers } }
    if (!round.some(p => riverEdgeDistance(own, p.x, p.z, 20) < 0)) continue
    crossed++
    // Asked from close by, the river's outermost bend is water too.
    for (const { points, width } of rivers) {
      const east = points.reduce((a, b) => b.x > a.x ? b : a)
      expect(riverEdgeDistance(own, east.x + width * 0.45, east.z, 1), 'the outermost bend').toBeLessThan(0)
    }
    for (const p of roundOn(wet)) expect(riverEdgeDistance(own, p.x, p.z, 20), `a step at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeGreaterThan(0)
  }
  expect(crossed, 'rivers across their old round').toBeGreaterThan(1)
}, 60_000)

it.each(['at the fire', 'on the way home'])('holds cave visitors on their bank when a spring appears %s and reunites them after undo', scene => {
  const plain = world(undefined, 9), ground = new HeightSampler(plain), before = planResidents(plain, ground)
  const { x, z, group } = before.yeti!
  // A spring across the shared snow approach on this world.
  const spring = [x + Math.cos(7 * 2.4) * 32, z + Math.sin(7 * 2.4) * 32] as const
  const wet = world({ paths: { v: 1, r: [], s: [spring] } }, 9)
  const after = new HeightSampler(wet), cut = planResidents(wet, after)
  expect(cut.hall?.trip.blocked).toBe(true)
  const trip = before.hall!.trip
  expect(trip.active).toBe(true)
  const visitors = group.members.map((_, i) => i).filter(i => trip.includes(i))
  expect(visitors).toHaveLength(3)
  const positions = (family: Residents, t: number) => visitors.map(i => {
    const one = family.yeti[i]
    family.advance(one, t, t, [], [])
    return { x: one.pose.x, z: one.pose.z }
  })
  const old = new Residents(before, ground, plain.size)
  const late = new Residents(cut, after, wet.size)
  let t = group.cycle - group.phase
  // The spring covers two seats at dawn. At dusk the same river cuts
  // across the returning file while all three are still on dry ground.
  const homeward = scene === 'on the way home'
  const first = homeward ? trip.lanes.at(-1)!.i : trip.lanes[0].i
  if (homeward) t += group.members[first].legs.filter(l => !l.still)[1].start
  const bank = cut.hall!.access.bank!
  const approach = () => {
    for (let j = 0; j < (homeward ? trip.inward : trip.outward) * 5; j++, t += .2) {
      const spots = positions(old, t), p = old.yeti[first].pose
      if (p.moving && !bank(p.x, p.z, 9)) return spots
    }
    throw new Error('nobody came near the spring')
  }
  let last = approach()
  const dry = last.map(p => bank(p.x, p.z, 0))
  expect(dry.filter(Boolean)).toHaveLength(homeward ? 3 : 1)
  const waiting = new Residents(cut, after, wet.size, old.crossing(cut))
  let largestStep = 0
  const advance = (family: Residents) => {
    const now = positions(family, t)
    for (const [i, p] of now.entries()) largestStep = Math.max(largestStep, Math.hypot(p.x-last[i].x, p.z-last[i].z))
    last = now
    t += .2
  }
  for (const p of positions(late, t)) expect(cut.hall!.access.inside(p.x, p.z)).toBe(true)
  // Each escape is part of a single walk between camp and cave. Allow at
  // most that entire leg, including starting and stopping, then watch for
  // five more seconds. Check drift from each arrival, even the earliest.
  const fullWalk = Math.max(...visitors.flatMap(i => group.members[i].legs.map(l => l.pre + l.move + l.post)))
  const deadline = Math.ceil(fullWalk * 5)
  const stopped = new Map<number, { x: number; z: number }>()
  for (let j = 0; j <= deadline + 25; j++) {
    advance(waiting)
    for (const [i, p] of last.entries()) {
      const onBank = bank(p.x, p.z, 0), at = stopped.get(i)
      if (dry[i] || !waiting.yeti[visitors[i]].pose.moving) expect(onBank).toBe(true)
      dry[i] = onBank
      if (at) expect(Math.hypot(p.x - at.x, p.z - at.z)).toBeLessThan(.001)
      else if (!waiting.yeti[visitors[i]].pose.moving) stopped.set(i, p)
    }
    if (j === deadline) expect(stopped.size).toBe(visitors.length)
  }
  const restored = new Residents(before, ground, plain.size, waiting.crossing(before))
  const until = t + group.cycle
  while (t < until && restored.waiting?.size) advance(restored)
  expect(restored.waiting?.size).toBe(0)
  expect(largestStep, 'metres walked in a fifth of a second').toBeLessThan(.5)
  for (const family of [old, late, waiting, restored]) family.dispose()
}, 60_000)
