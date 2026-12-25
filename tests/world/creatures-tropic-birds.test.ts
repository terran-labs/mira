import { afterEach, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { creatureTripFits, decodeCreatureEvent, encodeCreatureEvent, VISIT_FAR, type CreatureEvent } from '../../shared/creatureEvents'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { roomSeconds } from '../../src/core/clock'
import { updateCurve } from '../../src/world/curve'
import { meetReply, type MeetGround } from '../../src/world/creatures/meet'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { flight, glide, gliders, skyHeights, skySweep, lingers, weave, type Look } from '../../src/world/creatures/tropicBirds/flight'
import { createLooks, rests, steep } from '../../src/world/creatures/tropicBirds/look'
import { beside, notices } from '../../src/world/creatures/tropicBirds/motion'
import { circuit, couples, crownTop, findShore } from '../../src/world/creatures/tropicBirds/shore'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { plantedTropicFlora, tropicFloraAt } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { grow } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const publicSeed = canonicalSeed('archipelago')
const day = 1_800_000_000
afterEach(() => { setDayClock(roomSeconds); setCreatureRoom(undefined); resetCreatureEvents() })
/** The tern on the wing, after the pairs of boobies and the tern on its lookout. */
const flier = 2 * couples + 1

function world(seed: number) {
  applyPlanet('archipelago', seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data)
  const trees = forestOccupancy(data), structures = structuralOccupancy(data)
  const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
  const liquidHeightAt = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, seaLevel())
  const ground: MeetGround = {
    heightAt: (x, z) => sampler.heightAt(x, z), liquidHeightAt, lavaAt: () => false,
    upAt: (x, z) => sampler.normalAt(x, z, new Vector3()).y, clear, size: data.size,
    sunAt: (x, z) => sunWhere(x, z, data.size),
  }
  return { data, sampler, clear, liquidHeightAt, ground, structures }
}

it.each([publicSeed, 373048, 4242])('keeps the blue feet dry and in sight of a parked car on Tropic %i', seed => {
  const ctx = world(seed), { data, ground, structures } = ctx
  const { canopy } = tropicFloraAt(data, seaLevel())
  function survey() {
    const search = findShore(ctx, seaLevel())
    for (;;) {
      const step = search.next()
      if (step.done) return step.value
    }
  }
  const p = survey()!
  expect(p).toBeDefined()
  expect(survey()).toEqual(p)
  expect(p.pairs[0]).toBe(p.pair)
  for (const s of [...p.pairs.flat(), p.perch]) {
    expect(s.y).toBeCloseTo(ground.heightAt(s.x, s.z))
    expect(s.y).toBeGreaterThan(p.sea + WAVE_MAX_AMPLITUDE)
    expect(ground.upAt(s.x, s.z)).toBeGreaterThanOrEqual(Math.cos(Math.PI / 30))
    expect(structures.overlaps(s.x, s.z, 1)).toBe(false)
    expect(ctx.clear(s.x, s.z, 1)).toBe(true)
  }
  const ferns = fernSites(ctx.sampler).flat()
  for (const point of [...p.pairs.flat(), p.perch, p.park]) {
    const room = point === p.park ? 4 : 1
    const gap = (s: { x: number; z: number }) => wrapDistance(s.x, s.z, point.x, point.z, data.size) - room
    expect(canopy.every(s => gap(s) >= s.scale * (s.kind === 'sunscroll' ? 4.6 : .85))).toBe(true)
    expect(ferns.every(s => gap(s) >= s.scale * 2.3)).toBe(true)
  }
  for (const s of p.pair) {
    const x = wrapDelta(s.x, p.park.x, data.size), z = wrapDelta(s.z, p.park.z, data.size)
    expect(Math.hypot(x, z)).toBeLessThanOrEqual(25)
    expect(x * Math.cos(s.heading) + z * Math.sin(s.heading)).toBeGreaterThan(0)
    const mate = s === p.pair[0] ? p.pair[1] : p.pair[0]
    const dx = wrapDelta(s.x, mate.x, data.size), dz = wrapDelta(s.z, mate.z, data.size)
    expect(dx * Math.cos(s.heading) + dz * Math.sin(s.heading)).toBeGreaterThan(0)
  }
  // The pairs stand apart, and none where the car comes to park.
  p.pairs.forEach(([a], i) => {
    if (i) expect(wrapDistance(a.x, a.z, p.park.x, p.park.z, data.size)).toBeGreaterThan(5)
    for (const [b] of p.pairs.slice(0, i)) expect(wrapDistance(a.x, a.z, b.x, b.z, data.size)).toBeGreaterThan(1.9)
  })
  expect(structures.overlaps(p.lagoon.x, p.lagoon.z, circuit)).toBe(false)
  // No tree and no hill where the tern weaves, or it flies over their tops.
  expect(canopy.every(s => wrapDistance(s.x, s.z, p.sky.x, p.sky.z, data.size) >= skySweep + s.scale * 7.7
    || s.y + s.scale * crownTop[s.kind] < p.sky.y + skyHeights[0] - 1)).toBe(true)
  for (let i = 0; i < 64; i++) for (const r of [4, 8, skySweep]) {
    const a = i * Math.PI / 32
    expect(ground.heightAt(p.sky.x + r * Math.cos(a), p.sky.z + r * Math.sin(a))).toBeLessThan(p.sky.y + 5)
  }
  for (let i = 0; i < 64; i++) {
    const a = i * Math.PI / 32
    expect(ground.heightAt(p.lagoon.x + circuit * Math.cos(a), p.lagoon.z + circuit * Math.sin(a))).toBeLessThan(p.sea)
  }
  for (const t of [day, day + 197, day + 500]) for (const aspect of [16 / 9, 390 / 844]) {
    setDayClock(() => t)
    const ask = () => beside(p, 'booby', data.size)!
    const start = meetReply('booby', ask, t, ground, aspect)
    expect(start?.position).toBeDefined()
    if (!start?.position) continue
    expect(start.pose).toBeDefined()
    expect(wrapDistance(start.position.x, start.position.z, ask().x, ask().z, data.size)).toBeLessThanOrEqual(25)
  }
}, 30_000)

it('prepares the same beach for a covered visit and an ordinary arrival, even during a sea change', async () => {
  const ctx = world(publicSeed), data = { ...ctx.data }, sampler = new HeightSampler(data)
  const game = { camera: new PerspectiveCamera(70, 1), scene: new Scene(), worldInView: false }
  let probes = 0
  const clear = (x: number, z: number, r: number) => { probes++; return ctx.clear(x, z, r) }
  const make = () => TROPIC_SHORE_BIRDS.create({ data, sampler, clear, game } as unknown as WorldFaunaContext)
  const level = worldLavaAltitude.value, arrival = make(), visit = make()
  try {
    const ask = () => visit.whereabouts('booby', day)
    expect(visit.whereabouts('lagoon-tern', day)).toBeUndefined()
    game.worldInView = true
    expect(ask()).toBeUndefined()
    expect(plantedTropicFlora(data, level)).toBeUndefined()
    expect(probes).toBe(0)
    game.worldInView = false
    const at = ask()!
    const used = probes, map = plantedTropicFlora(data, level)
    expect(map).toBeDefined()
    expect(used).toBeGreaterThan(0)
    expect(at).toBeDefined()
    await visit.prepare()
    expect(ask()).toEqual(at)
    expect(probes).toBe(used)
    expect(tropicFloraAt(data, level)).toBe(map)
    await arrival.prepare()
    const shore = arrival.plan()!
    expect(visit.plan()).toEqual(shore)
    expect(at.herd).toEqual([shore.perch, ...shore.pairs.slice(1).flat()])
    expect(Math.hypot(at.hx, at.hz)).toBeCloseTo(1)
    expect(at.hx * wrapDelta(at.x, shore.park.x, data.size) +
      at.hz * wrapDelta(at.z, shore.park.z, data.size)).toBeGreaterThan(0)
    for (const s of shore.pair) {
      const dx = wrapDelta(at.x, s.x, data.size), dz = wrapDelta(at.z, s.z, data.size)
      expect(dx * at.hx + dz * at.hz).toBeCloseTo(0)
      expect(Math.hypot(dx, dz)).toBeLessThan(at.long! / 2)
    }
    const [a, b] = shore.pair
    const across = { ...shore, pair: [
      { ...a, x: data.size / 2 - .3 }, { ...b, x: .3 - data.size / 2 },
    ] as typeof shore.pair }
    expect(Math.abs(beside(across, 'booby', data.size)!.x)).toBeCloseTo(data.size / 2)

    setSeaClock(() => 0)
    params.set(worldLavaAltitude.def.id, level + 1)
    expect(seaLevel()).toBe(level)
    const next = ask()
    expect(next).toBeDefined()
    expect(visit.plan()).toBeUndefined()
    snapSeaLevel()
    const changed = probes
    await visit.prepare()
    expect(probes).toBe(changed)
    const running = arrival.prepare()
    expect(arrival.whereabouts('booby', day)).toEqual(next)
    const finished = probes
    await running
    expect(probes).toBe(finished)
    expect(arrival.plan()).toEqual(visit.plan())
  } finally {
    arrival.dispose()
    visit.dispose()
    params.set(worldLavaAltitude.def.id, level)
    snapSeaLevel()
    setSeaClock()
  }
}, 30_000)

it('finds each bird before drawing, even across the seam, and holds the flying bird when paused', async () => {
  let now = day
  setDayClock(() => now)
  const ctx = world(publicSeed), size = ctx.data.size
  const game = { camera: new PerspectiveCamera(70, 1), scene: new Scene(), isPaused: false, worldInView: false }
  const sources = wildlifeSourceCount(), startSea = worldLavaAltitude.value
  // Simulate an island whose only clearing is at the original waterline.
  let probes = 0
  const clear = (x: number, z: number, r: number) => {
    probes++
    return worldLavaAltitude.value === startSea && ctx.clear(x, z, r)
  }
  const drawnGround = { heightAt: (x: number, z: number) => ctx.sampler.heightAt(x, z) + .012 }
  const birds = TROPIC_SHORE_BIRDS.create({ ...ctx, clear, game, drawnGround } as unknown as WorldFaunaContext)
  function list() {
    const entries: { id: string; x: number; z: number; range: number }[] = []
    forEachWildlife((x, _y, z, _r, _b, id, _label, _show, range) => {
      if (id === 'booby' || id === 'lagoon-tern') entries.push({ id, x, z, range })
    })
    return entries
  }
  try {
    expect(list()).toEqual([])
    expect(probes).toBe(0)
    tropicFloraAt(ctx.data, startSea)
    await birds.prepare()
    const before = list(), { camera } = game
    game.worldInView = true
    for (const name of ['booby', 'lagoon-tern']) {
      const at = birds.whereabouts(name, now)!
      expect(at).toBeDefined()
      expect(birds.whereabouts(name, now + 17)).toEqual(at)
      const family = before.filter(e => e.id === name)
      expect(family).toHaveLength(name === 'booby' ? 2 * birds.plan()!.pairs.length : 2)
      expect(family.every(e => e.range === notices)).toBe(true)
      expect(family.some(e => wrapDistance(e.x, e.z, at.x, at.z, size) < .5)).toBe(true)
    }
    const { park } = birds.plan()!
    camera.position.set(park.x + size, ctx.sampler.heightAt(park.x, park.z) + 2, park.z)
    updateCurve(camera.position, size)
    birds.update(1)
    const first = birds.roots[0]
    expect(first.visible).toBe(true)
    expect(first.position.y).toBeCloseTo(drawnGround.heightAt(first.position.x, first.position.z), 5)
    expect(first.position.distanceTo(camera.position)).toBeLessThan(25)
    const fly = birds.roots[flier].position.clone()
    game.isPaused = true
    now += .5
    birds.update(2)
    expect(first.position.y).toBeCloseTo(drawnGround.heightAt(first.position.x, first.position.z), 5)
    expect(birds.roots[flier].position).toEqual(fly)
    expect(list()).toEqual(before)
    game.isPaused = false
    birds.update(3)
    expect(birds.roots[flier].position.distanceTo(fly)).toBeGreaterThan(0)
    expect(list()).not.toEqual(before)
    const live = list(), drawn = birds.roots.map(r => r.position.clone())
    birds.whereabouts('lagoon-tern', now + 7200)
    expect(list()).toEqual(live)
    expect(birds.roots.map(r => r.position)).toEqual(drawn)

    // Slider steps must not search the island on every client while the sea moves.
    let glide = 0
    setSeaClock(() => glide)
    const original = probes
    for (const rise of [2, 5]) {
      params.set(worldLavaAltitude.def.id, startSea + rise)
      glide += .2
      birds.update(4 + glide)
      expect(list()).toEqual([])
      expect(birds.whereabouts('booby', now)).toBeUndefined()
      expect(birds.roots.some(r => r.visible)).toBe(false)
      expect(probes).toBe(original)
    }
    snapSeaLevel()
    // A late plant map must hold the search without starting a layout scan.
    birds.update(4.41)
    await birds.prepare()
    expect(plantedTropicFlora(ctx.data, startSea + 5)).toBeUndefined()
    expect(probes).toBe(original)
    expect(list()).toEqual([])
    tropicFloraAt(ctx.data, startSea + 5)
    // A second drag before the next animation frame cancels this search.
    birds.update(4.45)
    const stale = birds.prepare()
    expect(stale).toBeDefined()
    params.set(worldLavaAltitude.def.id, startSea + 3)
    await stale
    expect(probes).toBe(original)
    expect(list()).toEqual([])
    params.set(worldLavaAltitude.def.id, startSea + 5)
    snapSeaLevel()
    birds.update(4.5)
    expect(probes).toBe(original)
    expect(list()).toEqual([])
    await birds.prepare()
    expect(probes).toBeGreaterThan(original)
    const flooded = probes
    // An empty beach is a finished search, even for a covered visit.
    game.worldInView = false
    expect(birds.whereabouts('booby', now)).toBeUndefined()
    game.worldInView = true
    expect(list()).toEqual([])
    expect(birds.roots.some(r => r.visible)).toBe(false)
    expect(birds.whereabouts('booby', now)).toBeUndefined()
    expect(probes).toBe(flooded)
    params.set(worldLavaAltitude.def.id, startSea)
    snapSeaLevel()
    // The beach is in view when the search finishes. Let the driver turn
    // away before introducing the family, even if asked by the registry.
    camera.lookAt(drawn[0])
    camera.updateMatrixWorld(true)
    birds.update(5)
    await birds.prepare()
    expect(birds.plan()).toBeUndefined()
    expect(probes).toBe(flooded)
    tropicFloraAt(ctx.data, startSea)
    birds.update(5.5)
    await birds.prepare()
    expect(birds.plan()?.park).toEqual(park)
    birds.update(6)
    expect(first.visible).toBe(false)
    expect(list()).toEqual([])
    // Down, for one of them weaves overhead.
    camera.lookAt(camera.position.clone().add(new Vector3(.1, -1, 0)))
    camera.updateMatrixWorld(true)
    birds.update(7)
    expect(list()).toEqual(live)
    expect(first.visible).toBe(true)
  } finally {
    params.set(worldLavaAltitude.def.id, startSea)
    snapSeaLevel()
    setSeaClock()
    birds.dispose()
    updateCurve(new Vector3(), size)
  }
  expect(wildlifeSourceCount()).toBe(sources)
  expect(birds.whereabouts('booby', now)).toBeUndefined()
  expect(game.scene.children).toHaveLength(0)
}, 30_000)

it('knows how high the trees are that the terns fly over', () => {
  for (const [kind, top] of [crownTop.sunscroll, crownTop['cathedral-fig']].entries()) {
    const leaves = grow(kind, 0)
    leaves.computeBoundingBox()
    expect(leaves.boundingBox!.max.y).toBeLessThanOrEqual(top)
    leaves.dispose()
  }
})

it('keeps the frigatebirds in the air that was looked for, without a jump and apart from each other', () => {
  const now = Array.from({ length: gliders }, flight), last = Array.from({ length: gliders }, flight)
  for (let k = 0; k < 4000; k++) {
    now.forEach((f, i) => {
      glide(i, day + k / 30, 1.1, f)
      expect(Math.hypot(f.x, f.z)).toBeLessThanOrEqual(skySweep)
      expect(f.y).toBeGreaterThanOrEqual(skyHeights[0])
      expect(f.y).toBeLessThanOrEqual(skyHeights[1])
      if (k) expect(Math.hypot(f.x - last[i].x, f.y - last[i].y, f.z - last[i].z)).toBeLessThan(.3)
      Object.assign(last[i], f)
    })
    now.forEach((f, i) => now.slice(0, i).forEach(g => expect(Math.hypot(f.x - g.x, f.y - g.y, f.z - g.z)).toBeGreaterThan(2.5)))
  }
})

it('keeps the tern on the wing in its own air, without a jump', () => {
  const f = flight(), last = weave(day, flight())
  for (let k = 1; k < 1800; k++) {
    weave(day + k / 30, f)
    expect(Math.hypot(f.x, f.z)).toBeLessThanOrEqual(skySweep)
    expect(f.y).toBeGreaterThanOrEqual(skyHeights[0] - 1e-6)
    expect(f.y).toBeLessThanOrEqual(skyHeights[1] + 1e-6)
    expect(Math.hypot(f.x - last.x, f.y - last.y, f.z - last.z)).toBeLessThan(.4)
    Object.assign(last, f)
  }
})

it('sends a tern to look at a parked driver, the same bird for everybody, and home again', () => {
  const ctx = world(publicSeed), size = ctx.data.size
  const search = findShore(ctx, seaLevel())
  let step = search.next()
  while (!step.done) step = search.next()
  const shore = step.value!, start = materializationPointOf(ctx.sampler)
  const heightAt = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const { canopy } = tropicFloraAt(ctx.data, seaLevel())
  const guest = { id: 7, x: start.x, y: heightAt(start.x, start.z) + .7, z: start.z, heading: start.heading, hull: 2.1 }
  const sent: CreatureEvent[] = []
  setCreatureRoom({ active: () => true, speaksFor: id => id === 7, send: e => { sent.push(e) } })
  const alice = createLooks(size, heightAt), bob = createLooks(size, heightAt)
  let t = day
  const play = (looks: typeof alice, until: number) => {
    let seen: Look | undefined
    for (; t < until && !seen; t += 1 / 30) seen = looks(t, shore, [guest], true, false)
    return seen
  }
  // Nobody is asked for before the car has stood a while, and nothing is played before the room answers.
  expect(play(alice, day + 2.8)).toBeUndefined()
  expect(sent).toHaveLength(0)
  expect(play(alice, day + 8)).toBeUndefined()
  expect(sent).toHaveLength(1)
  const e = decodeCreatureEvent(encodeCreatureEvent(sent[0]))!
  expect(e).toEqual(sent[0])
  expect(creatureTripFits(e)).toBe(true)
  expect(wrapDistance(e.x / 4, e.z / 4, guest.x, guest.z, size)).toBeLessThan(VISIT_FAR)
  t = e.start - .2
  receiveCreatureEvent(e)
  const look = play(alice, e.end)!
  t = e.start - .2
  resetCreatureEvents([e])
  const other = play(bob, e.end)!
  const f = flight(), g = flight(), last = flight(), hx = -Math.sin(guest.heading), hz = -Math.cos(guest.heading)
  {
    weave(look.start, last)
    let hovered = 0
    for (let s = look.start; s < look.end; s += 1 / 60) {
      look.at(s, f)
      expect(other.at(s, g)).toEqual(f)
      expect(Object.values(f).every(Number.isFinite)).toBe(true)
      expect(Math.hypot(f.x - last.x, f.y - last.y, f.z - last.z)).toBeLessThan(.3)
      expect(Math.cos(f.heading - last.heading)).toBeGreaterThan(Math.cos(.12))
      expect(Math.abs(f.attention - last.attention)).toBeLessThan(.02)
      expect(Math.abs(f.y - last.y) * 60).toBeLessThan(steep + .5)
      Object.assign(last, f)
      expect(canopy.every(c => wrapDistance(c.x, c.z, shore.sky.x + f.x, shore.sky.z + f.z, size) > c.scale * 7.7
        || c.y + c.scale * crownTop[c.kind] < shore.sky.y + f.y)).toBe(true)
      if (f.attention < 1) continue
      hovered += 1 / 60
      const dx = wrapDelta(guest.x, shore.sky.x + f.x, size), dz = wrapDelta(guest.z, shore.sky.z + f.z, size)
      const off = Math.hypot(dx, shore.sky.y + f.y - guest.y, dz)
      expect(off).toBeGreaterThan(2.8)
      expect(off).toBeLessThan(7)
      // Left of the way ahead, not in it, and with its wings open to the driver behind.
      expect(dx * hz - dz * hx).toBeGreaterThan(1)
      expect(Math.cos(f.heading) * hx + Math.sin(f.heading) * hz).toBeLessThan(-.8)
    }
    expect(hovered).toBeCloseTo(lingers, 0)
    weave(look.end, g)
    expect(Math.hypot(f.x - g.x, f.y - g.y, f.z - g.z)).toBeLessThan(.3)
    expect(Math.cos(f.heading - g.heading)).toBeGreaterThan(Math.cos(.12))
  }
  // Not again for some minutes, whoever they looked at.
  t = e.end + .1
  expect(play(bob, e.start + rests - 1)).toBeUndefined()
  expect(sent).toHaveLength(1)
  // A client that hears of it late does not start it halfway in the picture. Behind the cover it may.
  t = e.start + 5
  resetCreatureEvents([e])
  expect(createLooks(size, heightAt)(t, shore, [guest], true, false)).toBeUndefined()
  resetCreatureEvents([e])
  expect(createLooks(size, heightAt)(t, shore, [guest], true, true)?.start).toBe(look.start)
}, 30_000)
