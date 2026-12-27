import { afterEach, expect, it } from 'vitest'
import { Euler, Frustum, Matrix4, PerspectiveCamera, Scene, Sphere, Vector3 } from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { WAVE_MAX_AMPLITUDE } from '../../shared/water/waves'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { roomSeconds } from '../../src/core/clock'
import { curveDrop, updateCurve } from '../../src/world/curve'
import { meetReply, type MeetGround } from '../../src/world/creatures/meet'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import { flight, glide, gliders, lean, sinking, skyHeights, skySweep } from '../../src/world/creatures/tropicBirds/flight'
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
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { plantedTropicFlora, tropicFloraAt } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { grow } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const publicSeed = canonicalSeed('archipelago')
const day = 1_800_000_000
afterEach(() => { setDayClock(roomSeconds) })
/** The first frigatebird, after the pairs of boobies and the tern on its lookout. */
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
  // No tree and no hill where the frigatebirds fly, or they fly over the tops.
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

it('brings the birds to the water that came, when a link had asked for another', async () => {
  const ctx = world(publicSeed), level = worldLavaAltitude.value
  const game = { camera: new PerspectiveCamera(), scene: new Scene(), isPaused: false, worldInView: false }
  const flora = new TropicFlora(new Scene(), ctx.sampler, game.camera)
  const birds = TROPIC_SHORE_BIRDS.create({ ...ctx, game } as unknown as WorldFaunaContext)
  try {
    const { canopy } = flora.getLayout()
    expect(canopy.length).toBeGreaterThan(0)
    expect(plantedTropicFlora(ctx.data, level)?.canopy).toEqual(canopy)
    setSeaClock(() => 0)
    params.set(worldLavaAltitude.def.id, level + 1)
    birds.whereabouts('booby', day)
    expect(plantedTropicFlora(ctx.data, level + 1)).toBeDefined()
    params.set(worldLavaAltitude.def.id, level)
    snapSeaLevel()
    await birds.prepare()
    expect(birds.plan()).toBeUndefined()
    // Entry asks the plants for their plan once more.
    flora.rebuild()
    expect(flora.getLayout().canopy).toEqual(canopy)
    await birds.prepare()
    expect(birds.plan()).toBeDefined()
  } finally {
    birds.dispose()
    flora.dispose()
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
      if (id === 'booby' || id === 'lagoon-tern' || id === 'frigatebird') entries.push({ id, x, z, range })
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
      expect(family).toHaveLength(name === 'booby' ? 2 * birds.plan()!.pairs.length : 1)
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
    // The beach is in view when the search finishes. Let the driver turn away
    // before introducing the pair looked at, even if asked by the registry.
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
    expect(birds.roots.slice(0, 2).map(r => r.visible)).toEqual([false, false])
    expect(list().length).toBeLessThan(live.length - 1)
    // Down, for the frigatebirds pass overhead.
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

/** A world changed in play: the driver stands at the arrival and looks ahead, from 9 m behind the car. */
async function arriveInPlay(aspect: number) {
  const ctx = world(publicSeed), { size } = ctx.data, start = materializationPointOf(ctx.sampler)
  const camera = new PerspectiveCamera(80, aspect, .1, 4000), scene = new Scene()
  const look = (heading: number) => {
    const ahead = new Vector3(-Math.sin(heading), 0, -Math.cos(heading))
    camera.position.set(start.x, ctx.sampler.heightAt(start.x, start.z) + 3, start.z).addScaledVector(ahead, -9)
    camera.lookAt(camera.position.clone().add(ahead))
    camera.updateMatrixWorld(true)
    updateCurve(camera.position, size)
  }
  look(start.heading)
  tropicFloraAt(ctx.data, worldLavaAltitude.value)
  const birds = TROPIC_SHORE_BIRDS.create({ ...ctx, game: { camera, scene, isPaused: false, worldInView: true } } as unknown as WorldFaunaContext)
  birds.update(0)
  await birds.prepare()
  const clip = new Matrix4(), frustum = new Frustum(), wings = new Sphere(new Vector3(), 1.15)
  /** Any of a frigatebird's 2.3 m between the wingtips shows in the picture, there where the round planet draws it. */
  const inPicture = (x: number, y: number, z: number) => {
    frustum.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem)
    wings.center.set(camera.position.x + wrapDelta(camera.position.x, x, size), 0, camera.position.z + wrapDelta(camera.position.z, z, size))
    wings.center.y = y - curveDrop(wings.center.x, wings.center.z)
    return frustum.intersectsSphere(wings)
  }
  return { size, birds, look, inPicture, heading: start.heading, sky: birds.plan()!.sky }
}

it.each([['a desktop', 1440 / 900], ['a phone held upright', 390 / 844]])('fills the sky of a driver who arrives in play and only looks ahead, on %s', async (_screen, aspect) => {
  let now = day
  setDayClock(() => now)
  const { size, birds, inPicture, sky } = await arriveInPlay(aspect), f = flight()
  const came: number[] = [], height: number[] = []
  let fastest = 0
  try {
    for (let k = 1; k <= 60 * 30; k++) {
      now = day + k / 30
      birds.update(k / 30)
      birds.roots.slice(flier).forEach((root, i) => {
        glide(i, now, sky.facing, f)
        const x = sky.x + f.x, y = sky.y + f.y, z = sky.z + f.z
        // Its round never leaves this picture, so waiting for that would be waiting for ever.
        expect(inPicture(x, y, z)).toBe(true)
        if (!root.visible) { expect(came[i]).toBeUndefined(); return }
        const { position, rotation } = root
        if (came[i] === undefined) {
          came[i] = k / 30
          expect(inPicture(position.x, position.y, position.z), 'a bird appears inside the picture').toBe(false)
        } else fastest = Math.max(fastest, 30 * (height[i] - position.y))
        height[i] = position.y
        // Everybody sees it over the same spot, with the same heading, leaning the same way.
        expect(wrapDistance(position.x, position.z, x, z, size)).toBeLessThan(1e-6)
        expect([rotation.x, rotation.y]).toEqual([f.bank, -f.heading])
        if (k <= 45 * 30) return
        expect(position.y).toBeCloseTo(y, 9)
        expect(rotation.z).toBeCloseTo(Math.atan(f.vy / Math.hypot(f.vx, f.vz)), 9)
      })
    }
    expect(Object.keys(came), 'an empty sky: frigatebirds that never came').toHaveLength(gliders)
    expect(Math.max(...came)).toBeLessThan(25)
    expect(fastest).toBeLessThan(sinking + .02)
  } finally { birds.dispose(); updateCurve(new Vector3(), size) }
}, 30_000)

it('lets a frigatebird that is still coming down join its round when the driver looks away', async () => {
  let now = day
  setDayClock(() => now)
  const { size, birds, look, heading, sky } = await arriveInPlay(1440 / 900), f = flight()
  const over = () => birds.roots.slice(flier).map((root, i) => {
    glide(i, now, sky.facing, f)
    return root.visible ? root.position.y - sky.y - f.y : NaN
  })
  try {
    for (let k = 1; k <= 5 * 30; k++) birds.update(now = day + k / 30)
    expect(Math.max(...over().filter(Number.isFinite)), 'nobody is on the way down').toBeGreaterThan(1)
    look(heading + Math.PI)
    birds.update(now += 1 / 30)
    for (const height of over()) expect(height).toBeCloseTo(0, 9)
    // The rest of the family has come in too, unseen.
    let boobies = 0
    forEachWildlife((_x, _y, _z, _r, _b, id) => { if (id === 'booby') boobies++ })
    expect(boobies).toBe(2 * birds.plan()!.pairs.length)
  } finally { birds.dispose(); updateCurve(new Vector3(), size) }
}, 30_000)

it('knows how high the trees are that the birds fly over', () => {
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
      if (k) {
        expect(Math.hypot(f.x - last[i].x, f.y - last[i].y, f.z - last[i].z)).toBeLessThan(.3)
        expect(Math.abs(f.bank - last[i].bank)).toBeLessThan(.04)
      }
      Object.assign(last[i], f)
    })
    now.forEach((f, i) => now.slice(0, i).forEach(g => expect(Math.hypot(f.x - g.x, f.y - g.y, f.z - g.z)).toBeGreaterThan(2.5)))
  }
})

it('leans a frigatebird into its turn, dark underside to the driver, and brings it level again far off', () => {
  // The driver looks along -Z, from the south of the birds and below them.
  const f = flight(), next = flight(), down = new Vector3(), turned = new Euler(), sight = new Vector3()
  let always = Infinity
  for (let k = 0; k < 400; k++) {
    let most = 0
    for (let i = 0; i < gliders; i++) {
      const t = day + k / 30
      glide(i, t, 0, f); glide(i, t + .01, 0, next)
      most = Math.max(most, f.bank)
      if (f.z < -5) expect(f.bank).toBe(0)
      if (f.bank < lean - 1e-6) continue
      // Toward the inside of the turn.
      expect(Math.sin(next.heading - f.heading)).toBeGreaterThan(0)
      down.set(0, -1, 0).applyEuler(turned.set(f.bank, -f.heading, 0, 'YZX'))
      sight.set(-f.x, -(f.y + 3), 39 - f.z).normalize()
      expect(down.dot(sight)).toBeGreaterThan(.3)
    }
    always = Math.min(always, most)
  }
  // At every moment one of them leans almost all the way.
  expect(always).toBeGreaterThan(.95 * lean)
})
