import { afterEach, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { roomSeconds } from '../../src/core/clock'
import { updateCurve } from '../../src/world/curve'
import { meetReply, type MeetGround } from '../../src/world/creatures/meet'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import { beside, notices } from '../../src/world/creatures/tropicBirds/motion'
import { circuit, findShore } from '../../src/world/creatures/tropicBirds/shore'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { plantedTropicFlora, tropicFloraAt } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const publicSeed = canonicalSeed('archipelago')
const day = 1_800_000_000
afterEach(() => setDayClock(roomSeconds))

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
  for (const s of [...p.pair, p.perch]) {
    expect(s.y).toBeCloseTo(ground.heightAt(s.x, s.z))
    expect(s.y).toBeGreaterThan(p.sea + WAVE_MAX_AMPLITUDE)
    expect(ground.upAt(s.x, s.z)).toBeGreaterThanOrEqual(Math.cos(Math.PI / 30))
    expect(structures.overlaps(s.x, s.z, 1)).toBe(false)
    expect(ctx.clear(s.x, s.z, 1)).toBe(true)
  }
  const ferns = fernSites(ctx.sampler).flat()
  for (const point of [...p.pair, p.perch, p.park]) {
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
  expect(structures.overlaps(p.lagoon.x, p.lagoon.z, circuit)).toBe(false)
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
    expect(at.herd).toEqual([shore.perch])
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
      expect(family).toHaveLength(2)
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
    const fly = birds.roots[3].position.clone()
    game.isPaused = true
    now += .5
    birds.update(2)
    expect(first.position.y).toBeCloseTo(drawnGround.heightAt(first.position.x, first.position.z), 5)
    expect(birds.roots[3].position).toEqual(fly)
    expect(list()).toEqual(before)
    game.isPaused = false
    birds.update(3)
    expect(birds.roots[3].position.distanceTo(fly)).toBeGreaterThan(0)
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
    camera.lookAt(camera.position.clone().add(new Vector3(.1, 1, 0)))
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
