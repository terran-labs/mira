import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { creatureTripFits, decodeCreatureEvent, encodeCreatureEvent } from '../../shared/creatureEvents'
import { wrapDistance } from '../../shared/wrap'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { WhaleVisitor } from '../../src/world/creatures/seaFauna/whaleVisitor'
import { validateShaderMesh } from '../lib/shaderScope'
import { findWhaleSite, WHALE_DEPTH, WHALE_RADIUS } from '../../src/world/creatures/seaFauna/whaleSite'
import { WHALE_NOTICE, WhaleWatch } from '../../src/world/creatures/seaFauna/whaleWatch'
import { breathLife } from '../../src/world/creatures/seaFauna/whaleBreath'
import { GreatWhales } from '../../src/world/creatures/seaFauna/whales'
import { setActiveTropicWhales } from '../../src/world/creatures/seaFauna/activeWhales'
import { prepareLinkVisit, readLinkStart } from '../../src/world/linkStart'
import { CREATURE_SOURCES, trackCreature } from '../../src/world/guide/creatures'
import { followFind, Waypoint } from '../../src/world/guide/waypoint'
import { creatureFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { eye } from '../../src/world/creatures/seaFauna/models/tropicWhaleSkin'
import type { TerrainData } from '../../src/world/terrain/generate'
import { setVehicleDeflector } from '../../src/world/people'
import { liquidWaveOffset } from '../../src/world/water/liquidWaves'
import { SEA_BODY } from '../../src/world/water/localSurface'
import { setBodySplash } from '../../src/world/water/splash'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

const data = {
  seed: 1089, cell: 4, size: 2048, resolution: 513, heights: new Float32Array(513 * 513),
  roads: [], lava: { lake: null, pools: [], rivers: [] },
  settings: { look: 3 }, layout: { spawns: [{ x: 990, z: 30 }], volcano: { x: 0, z: 0 } },
} as unknown as TerrainData
const sea = { seed: data.seed, size: data.size, sea: 0, sites: [], oceanDepthAt: () => 62 }
const night = { dark: 1, target: new THREE.Vector3(1, .4, 0).normalize() }

it('rises, holds and sinks inside the surveyed water and holds still on a paused frame', () => {
  const site = findWhaleSite(data, sea, 28)!
  const adults = [new WhaleWatch(0), new WhaleWatch(1)]
  const calf = new WhaleWatch(2)
  const seen = [false, false], sank = [false, false]
  for (let i = 0; i < 480; i++) {
    const t = 1_800_000_000 + i * .5
    for (const w of [...adults, calf]) {
      w.update(site, data.size, 0, t, .5, night, undefined, [])
      const p = w.position, s = w === calf ? .25 : 1
      if (!(Math.hypot(p.x - site.x, p.z - site.z) + 18 * s <= WHALE_RADIUS && p.y - 18 * s > -WHALE_DEPTH)) throw Error('Outside deep water')
      if (w.lift > .97) seen[w.index] = true
      if (seen[w.index] && w.lift < .05) sank[w.index] = true
    }
  }
  expect(seen).toEqual([true, true])
  expect(sank).toEqual([true, true])
  const before = adults[0].position.clone()
  adults[0].update(site, data.size, 0, 1_800_000_239.5, 0, night, undefined, [])
  expect(adults[0].position).toEqual(before)
})

it('does not lower the flukes onto a submerged visitor to clear a surface boat', () => {
  const site = { x: 0, z: 0, bearing: 0, scale: 1, depth: WHALE_DEPTH }
  const free = new WhaleWatch(0)
  free.update(site, data.size, 0, 36, 0, night, undefined, [])
  const point = (watch: WhaleWatch, x: number) =>
    new THREE.Vector3(x, 0, 0).applyQuaternion(watch.turn).add(watch.position)
  const head = point(free, 10), tail = point(free, -12)
  const boat = { id: 1, x: head.x + 3, y: 0, z: head.z, radius: 2 }
  const crossing = new WhaleWatch(0)
  crossing.update(site, data.size, 0, 36, 0, night, undefined, [boat])
  const sub = { id: 2, x: tail.x, y: point(crossing, -12).y - 10.3, z: tail.z, radius: 2 }
  for (const hulls of [[boat, sub], [sub, boat]]) {
    const w = new WhaleWatch(0)
    w.update(site, data.size, 0, 36, 0, night, undefined, hulls)
    expect(w.clear).toBe(true)
    expect(point(w, -12).y - sub.y).toBeGreaterThanOrEqual(10.49)
    expect(point(w, 10).distanceTo(new THREE.Vector3(boat.x, boat.y, boat.z))).toBeGreaterThan(7.79)
  }
})

it('travels with a slow parallel boat without ducking the eye below the water', () => {
  const site = { x: 0, z: 0, bearing: 0, scale: 1, depth: WHALE_DEPTH }
  const w = new WhaleWatch(0)
  const sky = { dark: 1, target: new THREE.Vector3(1, .52, .7).normalize() }
  w.update(site, data.size, 0, 30, 0, sky, undefined, [])
  const start = w.position.clone()
  const boat = { id: 1, x: start.x + 11, y: 0, z: start.z, radius: 2, vx: .45 }
  for (let frame = 1; frame <= 240; frame++) {
    boat.x += boat.vx / 30
    w.update(site, data.size, 0, 30 + frame / 30, 1 / 30, sky, boat, [boat])
  }
  expect(w.clear).toBe(true)
  expect(w.position.x - start.x).toBeCloseTo(boat.vx * 8)
  const cheek = new THREE.Vector3(eye.x, eye.y, eye.z).applyQuaternion(w.turn).add(w.position)
  expect(cheek.y).toBeGreaterThan(boat.y)
})

it.each([0, 1])('starts giving way before the whale reaches a second hull moving at %i m/s', speed => {
  // A daytime visit with two drivers. The whale drifts along her circuit
  // towards the second boat while keeping her eye on the first.
  const site = { x: 0, z: 0, bearing: 0, scale: 1, depth: WHALE_DEPTH }
  const day = { dark: 0, target: night.target }
  const guest = { id: 2, x: 71, y: .75, z: 6, radius: 1.25 }
  const crossing = { id: 1, x: 44, y: .75, z: 20, radius: 1.25, vz: -speed }
  const watch = new WhaleWatch(0), nose = new THREE.Vector3()
  const dt = 1 / 60
  watch.update(site, data.size, 0, -dt, 0, day, undefined, [])
  let fastest = 0, nearest = Infinity
  for (let i = 0; i < 60 / dt; i++) {
    const t = i * dt, before = watch.position.y
    crossing.z = 20 + speed * (24 - t)
    watch.update(site, data.size, 0, t, dt, day, guest, [guest, crossing])
    if (!watch.clear) throw Error('Whale disappeared beside a slow hull')
    fastest = Math.max(fastest, (before - watch.position.y) / dt)
    nose.set(10, 0, 0).applyQuaternion(watch.turn).add(watch.position)
    nearest = Math.min(nearest, Math.hypot(nose.x - crossing.x, nose.y - crossing.y, nose.z - crossing.z))
  }
  // Even a full 15 m avoidance dive should take at least four seconds
  // at this approach speed. The brow must still clear the hull.
  expect(fastest).toBeLessThan(15 / 4)
  expect(nearest).toBeGreaterThan(crossing.radius + 5.3)
})

it('eases off a visit without a step in heading or turn rate when the room lets go', () => {
  const site = { x: 0, z: 0, bearing: 0, scale: 1, depth: WHALE_DEPTH }
  const day = { dark: 0, target: night.target }
  const boat = { id: 1, x: 0, y: 0, z: 0 }, boats = [boat]
  const replay = (fps: number) => {
    const w = new WhaleWatch(0), nose = new THREE.Vector3()
    for (let i = 0; i <= 59 * 30; i++) w.update(site, data.size, 0, i / 30, 1 / 30, day, boat, boats)
    let previous = 0, rate = 0, step = 0, change = 0
    for (let i = -fps + 1; i <= fps; i++) {
      w.update(site, data.size, 0, 60 + i / fps, 1 / fps, day, i < 0 ? boat : undefined, boats)
      nose.set(1, 0, 0).applyQuaternion(w.turn)
      const heading = Math.atan2(-nose.z, nose.x)
      const delta = Math.atan2(Math.sin(heading - previous), Math.cos(heading - previous))
      if (i >= 0) {
        step = Math.max(step, Math.abs(delta))
        change = Math.max(change, Math.abs(delta * fps - rate))
      }
      previous = heading
      rate = delta * fps
    }
    return { step, change }
  }
  // Subdividing the same second shrinks real motion and acceleration.
  // A discontinuity survives intact, even at the very first frame.
  const normal = replay(30), fine = replay(30 * 16)
  expect(fine.step).toBeLessThan(normal.step / 8)
  expect(fine.change).toBeLessThan(normal.change / 8)
})

it('holds one visitor until departure or sinking, regardless of vehicle order', () => {
  const near = { id: 7, x: 14, y: 0, z: 0 }, later = { id: 2, x: 13, y: 0, z: 0 }
  const seat = new THREE.Vector3()
  const visitor = new WhaleVisitor(0)
  const pick = (list: typeof near[], clock: number) => visitor.pick(list, seat, 2048, 0, clock, clock, true)
  expect(pick([near], 10)).toBeUndefined()
  expect(pick([near], 26)).toBe(near)
  expect(pick([later, near], 33)).toBe(near)
  expect(pick([near, later], 38)).toBe(near)
  expect(pick([later], 39)).toBe(later)
  expect(pick([later], 90)).toBeUndefined()
  expect(pick([near], 25)).toBe(near)
})

it('uses the same agreed whale visitor on the sender and on a late joiner', () => {
  const adult = new WhaleVisitor(1), seat = new THREE.Vector3()
  const us = { id: 17, x: 10, y: 0, z: -8 }
  const other = { id: 2, x: 4, y: 0, z: 8 }
  const send = vi.fn()
  setCreatureRoom({ active: () => true, speaksFor: id => id === us.id, send })
  try {
    expect(adult.pick([us], seat, 2048, 0, 120, 25, true)).toBeUndefined()
    expect(send).toHaveBeenCalledTimes(1)
    const e = decodeCreatureEvent(encodeCreatureEvent(send.mock.calls[0][0]))!
    expect(creatureTripFits(e, 120)).toBe(true)
    expect(e.member).toBe(1)
    resetCreatureEvents([e])
    expect(adult.pick([us, other], seat, 2048, 0, e.start - .05, 25, true)).toBeUndefined()
    expect(adult.pick([us, other], seat, 2048, 0, e.start, 26, true)).toBe(us)
    resetCreatureEvents([e])
    expect(new WhaleVisitor(1).pick([other, us], seat, 2048, 0, 140, 45, true)).toBe(us)
    expect(new WhaleVisitor(2).pick([us], seat, 2048, 0, 140, 45, true)).toBeUndefined()
  } finally {
    setCreatureRoom(undefined)
    resetCreatureEvents()
  }
})

it('raises the head before turning the nearer cheek toward a waiting hull', () => {
  const site = { x: 0, z: 0, bearing: 0, scale: 1, depth: WHALE_DEPTH }
  for (const d of [15, 44]) {
    const w = new WhaleWatch(0)
    w.update(site, 2048, 0, 30, 0, night, undefined, [])
    const boat = { id: 1, x: w.position.x, y: 0, z: w.position.z + d, radius: 2 }
    const before = w.turn.clone()
    for (let k = 1; k <= 30 * 32; k++) {
      const prior = w.turn.clone()
      w.update(site, 2048, 0, 30 + k / 30, 1 / 30, night, boat, [boat])
      if (prior.angleTo(w.turn) > .02) throw Error('Abrupt turn toward a guest')
      if (k === 1) expect(w.turn.angleTo(before)).toBeLessThan(.001)
    }
    const toward = new THREE.Vector3(boat.x, boat.y, boat.z).sub(w.position)
    const best = Math.max(...[-1, 1].map(side => {
      const centre = new THREE.Vector3(eye.x, eye.y, eye.z * side).applyQuaternion(w.turn)
      const normal = eye.outward.clone()
      normal.z *= side
      return normal.applyQuaternion(w.turn).dot(toward.clone().sub(centre).normalize())
    }))
    expect(best).toBeGreaterThan(.8)
  }
})

it('lets Search find the family beyond draw range and keeps a parked visitor beside an adult', () => {
  const family = new GreatWhales(data, new THREE.Group(), true, sea)
  const site = family.site!, camera = new THREE.Vector3(site.x + data.size / 2, 1, site.z)
  const places = () => {
    const seen: number[][] = []
    family.wildlife((x, y, z, _r, _b, _id, _label, _a, notices) => seen.push([x, y, z, notices]))
    return seen
  }
  try {
    expect(places().map(p => p[3])).toEqual([WHALE_NOTICE, WHALE_NOTICE, 0])
    family.update(sea, 20, 0, camera, 1, [])
    const far = places()
    expect(far.map(p => p[3])).toEqual([WHALE_NOTICE, WHALE_NOTICE, 0])
    camera.set(site.x, 1, site.z)
    family.update(sea, 20, 0, camera, 1, [])
    expect(places()).toEqual(far)
    family.hide()
    expect(places()).toEqual([])
  } finally {
    family.dispose()
  }
})

it('marks the nearer adult and finds her by name on both sides of the world seam by day and night', () => {
  const top = new THREE.Group(), family = new GreatWhales(data, top, true, sea)
  const site = family.site!, size = data.size, camera = new THREE.Vector3(site.x, 1, site.z)
  const unregister = registerWildlifeSource(visit => family.wildlife(visit))
  const hour = sunTimeOfDay.value, length = sunDayLength.value
  try {
    sunDayLength.value = 0
    for (const local of [12, 0]) {
      const t = 1080 + 47 - local - site.bearing * 13
      sunTimeOfDay.value = (sunTimeOfDay.value + local - hourWhere(site.x, size, t) + 24) % 24
      family.update(sea, t, 0, camera, 1, [])
      for (const i of [0, 1]) {
        const adult = top.getObjectByName('Tropic whale ' + i)!.position
        const from = { x: adult.x + (i ? size : -size), z: adult.z }
        const mark = family.nearestAdult(from.x, from.z)!
        expect(wrapDistance(mark.x, mark.z, adult.x, adult.z, size)).toBeLessThan(28 * site.scale)
        const finds = creatureFinds(CREATURE_SOURCES, from, size)
        for (const name of ['great whale', 'giant', 'stargazer', 'constellation', 'sky watcher']) {
          const hit = searchFinds(finds, name, from, size)[0]
          expect(hit?.live).toBe('great-whales')
          expect(wrapDistance(mark.x, mark.z, hit.x, hit.z, size)).toBeLessThan(28 * site.scale)
        }
      }
    }
    family.hide()
    expect(family.nearestAdult(site.x, site.z)).toBeUndefined()
  } finally {
    unregister()
    family.dispose()
    sunDayLength.value = length
    sunTimeOfDay.value = hour
  }
})

it('keeps the map, Search and the pinned guide on one adult through a minute of sway between them', () => {
  const top = new THREE.Group(), family = new GreatWhales(data, top, true, sea)
  const site = family.site!, size = data.size
  const camera = new THREE.Vector3(site.x + size / 2, 1, site.z)
  const adults = [0, 1].map(i => top.getObjectByName('Tropic whale ' + i)!.position)
  const unregister = registerWildlifeSource(visit => family.wildlife(visit))
  const guide = new Waypoint(trackCreature)
  const from = { x: site.x, y: 1, z: site.z }
  const find = () => creatureFinds(CREATURE_SOURCES, from, size).filter(hit => hit.live === 'great-whales')
  try {
    family.update(sea, 10, 0, camera, 1, [])
    from.x = adults[0].x; from.z = adults[0].z
    const rows = find()
    expect(rows).toHaveLength(1)
    const row = rows[0]
    guide.toggle({ ...row }, size)
    for (let i = 1; i <= 301; i++) {
      family.update(sea, 10 + i / 5, .2, camera, 1, [])
      const across = i === 301
      const expected = adults[across ? 1 : 0]
      // Sway four metres either way, then drive right up to the other adult.
      from.x = (across ? expected.x : site.x + 4 * Math.sin(i / 5)) + size
      from.z = across ? expected.z : site.z + 4 * Math.cos(i / 5)
      followFind(row, trackCreature, size, from)
      guide.update(.2, from, size)
      const mark = family.nearestAdult(from.x, from.z)!
      for (const p of [mark, row, guide.at]) {
        expect(wrapDistance(p.x, p.z, expected.x, expected.z, size)).toBeCloseTo(0)
      }
      if (i % 5 === 0 || across) {
        const fresh = find()
        expect(fresh).toHaveLength(1)
        expect(guide.isPinned(fresh[0])).toBe(true)
        expect(wrapDistance(fresh[0].x, fresh[0].z, mark.x, mark.z, size)).toBeCloseTo(0)
      }
    }
  } finally {
    unregister()
    family.dispose()
  }
})

it('leaves the live whale alone during a forecast and forgets a site lost at the same room time', () => {
  const top = new THREE.Group(), family = new GreatWhales(data, top, true, sea)
  const home = family.site!, camera = new THREE.Vector3(home.x, 1, home.z)
  const adult = top.getObjectByName('Tropic whale 0')!
  const places = () => {
    const seen: number[][] = []
    family.wildlife((x, y, z) => seen.push([x, y, z]))
    return seen
  }
  try {
    family.update(sea, 36, 0, camera, 1, [])
    const now = places()
    expect(adult.visible).toBe(true)
    const at = family.whereabouts('great-whales', 36 + 7200, sea)!
    expect(Math.hypot(at.hx, at.hz)).toBeCloseTo(1)
    expect([at.x, at.y, at.z]).not.toEqual(now[0])
    expect(places()).toEqual(now)
    const shallows = { ...sea, sea: -40, oceanDepthAt: () => 22 }
    expect(family.whereabouts('great-whales', 36, shallows)).toBeUndefined()
    expect(places()).toEqual(now)
    family.update(shallows, 36, 0, camera, 1, [])
    expect(places()).toEqual([])
    expect(adult.visible).toBe(false)
    const sound = vi.fn()
    family.voices(sound)
    expect(sound).not.toHaveBeenCalled()
    const raised = { ...sea, sea: 12, oceanDepthAt: () => 74 }
    family.update(raised, 36, 0, camera, 1, [])
    expect(adult.visible).toBe(true)
    expect(places()[0][1]).toBeCloseTo(now[0][1] + raised.sea)
  } finally {
    family.dispose()
  }
})

it('prepares an offline whale before placing the boat and replaces the noon pose at nightfall', async () => {
  const top = new THREE.Group(), family = new GreatWhales(data, top, true, sea, { add: vi.fn() })
  const site = family.site!, time = 1080 + 37 - site.bearing * 13
  const hour = sunTimeOfDay.value, length = sunDayLength.value
  try {
    // A slow offline start can reach the cover with no camera or bodies yet.
    setActiveTropicWhales(family)
    const plain = readLinkStart(new URLSearchParams('planet=archipelago'))
    expect(prepareLinkVisit(plain, {})).toBeUndefined()
    expect(family.bodies.done).toBe(false)
    const link = readLinkStart(new URLSearchParams('planet=archipelago&meet=great-whale'))
    await prepareLinkVisit(link, {})
    expect(family.bodies.done).toBe(true)
    sunDayLength.value = 0
    sunTimeOfDay.value = (36 + hour - hourWhere(site.x, data.size, time)) % 24
    const camera = new THREE.Vector3(site.x, 2, site.z)
    family.update(sea, time, 0, camera, 1, [])
    const adult = top.getObjectByName('Tropic whale 0')!
    const eyeHeight = () => adult.getObjectByName('Far eye')!.getWorldPosition(new THREE.Vector3()).y
    expect(eyeHeight()).toBeLessThan(sea.sea)
    sunTimeOfDay.value = (sunTimeOfDay.value + 11) % 24
    const seat = family.whereabouts('great-whale', time, sea)!.about!().seat!(time)
    expect(seat.who).toBe(0)
    // Only now does finishArrivalPlacement choose where the boat and lens go.
    camera.set(seat.places[0].x, 2, seat.places[0].z)
    family.showVisit(camera, time)
    expect(adult.visible).toBe(true)
    expect(eyeHeight()).toBeGreaterThan(sea.sea)
    family.update(sea, time, 0, camera, 1, [])
    expect(eyeHeight()).toBeGreaterThan(sea.sea)
  } finally {
    sunDayLength.value = length
    sunTimeOfDay.value = hour
    family.dispose()
  }
})

it('keeps foam during a hold without replaying an entry or frothing on pause', () => {
  const game = {}, splash = vi.fn(), foam = vi.fn(), top = new THREE.Group()
  const family = new GreatWhales(data, top, true, sea, game)
  const site = family.site!, camera = new THREE.Vector3(site.x, 1, site.z)
  const hour = sunTimeOfDay.value, length = sunDayLength.value
  const adult = top.getObjectByName('Tropic whale 0')!
  setBodySplash(game, splash, foam)
  try {
    sunDayLength.value = 0
    sunTimeOfDay.value = (24 + hour - hourWhere(site.x, data.size, 0)) % 24
    const start = 1080 - site.bearing * 13
    family.update(sea, start, 0, camera, 1, [])
    expect(splash).not.toHaveBeenCalled()
    for (let i = 1; i <= 160; i++) {
      camera.copy(adult.position).setY(1)
      family.update(sea, start + i * .25, .25, camera, 1, [])
    }
    expect(splash).toHaveBeenCalled()
    splash.mockClear()
    foam.mockClear()
    family.update(sea, start + 40.1, .1, camera, 1, [])
    expect(foam).toHaveBeenCalled()
    foam.mockClear()
    family.update(sea, start + 40.1, 0, camera, 1, [])
    expect(splash).not.toHaveBeenCalled()
    expect(foam).not.toHaveBeenCalled()
  } finally {
    sunDayLength.value = length
    sunTimeOfDay.value = hour
    setBodySplash(game, null)
    family.dispose()
  }
})

it('shows the exhale at the open vents and clears it when the animal goes under', () => {
  const top = new THREE.Group(), family = new GreatWhales(data, top, false, sea)
  const plume = top.getObjectByName('Whale breath') as THREE.Mesh
  const site = family.site!, eye = new THREE.Vector3(site.x, 1, site.z)
  const hour = sunTimeOfDay.value, length = sunDayLength.value
  const builder = THREE.NodeBuilder.prototype as THREE.NodeBuilder & { getUniformBufferLimit(): number }
  const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
  try {
    sunDayLength.value = 0
    sunTimeOfDay.value = (36 + hour - hourWhere(site.x, data.size, 0)) % 24
    const start = 1080 - site.bearing * 13
    expect(validateShaderMesh(plume)).toEqual([])
    let seen = false, drifting = false, gone = false, lastOpen = -Infinity
    for (let i = 0; i < 540; i++) {
      family.update(sea, start + i / 10, .1, eye, 1, [])
      let open = false
      family.voices(cue => { if (cue.breath > 0) open = true })
      // The cloud starts at an open vent, then drifts after it closes.
      // A fresh blow from a submerged animal must never start a cloud.
      if (open) lastOpen = i / 10
      if (plume.visible) {
        expect(i / 10 - lastOpen).toBeLessThan(breathLife(10))
        expect(plume.geometry.drawRange.count).toBeGreaterThan(0)
        if (open) seen = true
        else if (seen) drifting = true
      } else if (drifting && !open) gone = true
    }
    expect(seen && drifting && gone).toBe(true)
    family.hide()
    expect(plume.visible).toBe(false)
  } finally {
    limit.mockRestore()
    sunTimeOfDay.value = hour
    sunDayLength.value = length
    family.dispose()
  }
})

it('keeps opaque skin under a crossing hull and opens the breath only in air', () => {
  const group = new THREE.Group(), family = new GreatWhales(data, group, true, sea)
  const site = family.site!, eye = new THREE.Vector3(site.x, 1, site.z)
  const builder = THREE.NodeBuilder.prototype as THREE.NodeBuilder & { getUniformBufferLimit(): number }
  const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
  const bounce = vi.fn(() => true)
  setVehicleDeflector(bounce)
  try {
    const meshes = group.children.filter((o): o is THREE.SkinnedMesh => o instanceof THREE.SkinnedMesh && o.name.startsWith('Tropic'))
    expect(meshes.length).toBeGreaterThan(0)
    for (const m of meshes) {
      const material = m.material as THREE.Material
      expect(material.transparent).toBe(false)
      expect(material.depthWrite).toBe(true)
    }
    expect(validateShaderMesh(meshes.find(m => m.name.endsWith('near coat'))!)).toEqual([])
    family.update(sea, 1, 0, eye, 1, [])
    const whale = group.getObjectByName('Tropic whale 0')!
    const boat = Object.freeze({ id: 7, x: whale.position.x - data.size, y: 0, z: whale.position.z, radius: 3 })
    const point = new THREE.Vector3(), centre = new THREE.Vector3(whale.position.x, 0, boat.z)
    let nearest = Infinity, count = 0
    for (let i = 1; i <= 100; i++) {
      family.update(sea, 1 + .25 * i, .25, eye, 1, [boat])
      group.updateMatrixWorld(true)
      if (!whale.visible) throw Error('Whale vanished under a surface boat')
      for (const m of meshes) if (m.visible && m.name.startsWith(whale.name)) {
        const sample = skinPlacer(m, new THREE.Matrix4())
        for (let j = 0; j < m.geometry.attributes.position.count; j++) {
          const v = sample(j, point)
          if (v.y <= -site.depth) throw Error('Fluke in the floor')
          nearest = Math.min(nearest, v.distanceTo(centre))
          count++
        }
      }
      family.voices(cue => {
        if (cue.breath > 0 && cue.vent.y < sea.sea + liquidWaveOffset(SEA_BODY, cue.vent.x, cue.vent.z, site.depth)) throw Error('Submerged breath')
      })
    }
    expect(count).toBeGreaterThan(0)
    expect(nearest).toBeGreaterThan(boat.radius)
    expect(bounce).not.toHaveBeenCalled()
  } finally {
    limit.mockRestore()
    setVehicleDeflector(() => false)
    family.dispose()
  }
})
