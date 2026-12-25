/**
 * The link's table and its lens, for whichever animals are in the build (#1065). The bugs this would catch: a link that is
 * offered for an animal nobody in its world answers to, so its visitor lands at the pad; a small animal that opens as a
 * speck, behind the ground, or with the vehicle before it; and any animal behind the buttons of a phone.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { roomSeconds } from '../../src/core/clock'
import { LINK_POSE_CLEAR, LINK_POSE_FAR, LINK_POSE_HULL } from '../../src/core/linkCamera'
import { CROWD_LENS, MEET, MEET_ANIMALS, MEET_LATER, MEET_LEAST, MEET_LENS, MEET_SMALL, MEET_STAY, meetFind, meetReply, meetThrough, planWhereabouts, type MeetGround } from '../../src/world/creatures/meet'
import { createCast } from '../../src/world/creatures/cast'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import type { MeetPose } from '../../src/world/Terrain'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldLavaAltitude } from '../../shared/params'
import { cleanRecipeId, type RecipeId } from '../../shared/recipes'
import { forEachWildlife, wildlifeCompanyAt } from '../../src/world/wildlifeRegistry'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

const T = 1_800_000_000
afterAll(() => setDayClock(roomSeconds))

/** A planet's public world. */
function worldOf(planet: RecipeId) {
  const seed = canonicalSeed(planet)
  setDayClock(() => T)
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), trees = forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
  // As the game has it (ProceduralTerrain heightAt, liquidHeightAt): the ice of a frozen sea is ground, and no liquid.
  const sea = worldLavaAltitude.value, ice = params.get('world.seaFrozen')?.value === true ? sea : -Infinity
  const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r), liquidHeightAt = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, ice === sea ? -Infinity : sea)
  const game = { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
  const fauna = createCast({ game, data, sampler, liquidHeightAt, clear } as unknown as WorldFaunaContext)
  const ground: MeetGround = {
    heightAt: (x, z) => Math.max(sampler.heightAt(x, z), ice), liquidHeightAt, lavaAt: () => false,
    upAt: (x, z) => sampler.heightAt(x, z) < ice ? 1 : sampler.normalAt(x, z, up).y, clear, size: data.size, sunAt: (x, z) => sunWhere(x, z, data.size),
  }
  return { fauna, ground, size: data.size }
}

// #1194: whoever stops beside an animal that notices them is left parked there, and Daydream does not drive them off.
it('keeps a vehicle company beside every animal that notices one, on each world, and nowhere else', () => {
  const quiet = new Set(['cinder-moth'])
  for (const planet of ['alpine', 'ice', 'volcanic', 'desert', 'badlands', 'swamp'] as const) {
    const { fauna, ground, size } = worldOf(planet)
    try {
      fauna!.update(1)
      const all: { x: number; z: number; id: string; notices: number }[] = []
      forEachWildlife((x, _y, z, _radius, _buffer, id, _label, _admirable, notices) => { all.push({ x, z, id: id!, notices }) })
      expect(all.length, planet).toBeGreaterThan(0)
      for (const { x, z, id, notices } of all) {
        if (quiet.has(id)) expect(notices, id).toBe(0)
        else expect(notices, `${id} says it notices nobody`).toBeGreaterThan(0)
        if (notices) expect(wildlifeCompanyAt(x + notices * .5 - size, z + size, size), id).toBe(true)
      }
      // Sixty metres off, or further where that is still beside somebody, there is nobody to stay for.
      const { x, z } = all[0], alone = Array.from({ length: 48 }, (_, i) => ({ x: x + 60 * (1 + (i >> 4)) * Math.cos(i * Math.PI / 8), z: z + 60 * (1 + (i >> 4)) * Math.sin(i * Math.PI / 8) }))
        .find(p => all.every(a => Math.hypot(wrapDelta(a.x, p.x, size), wrapDelta(a.z, p.z, size)) >= 60))
      expect(alone, `${planet}: no open ground`).toBeDefined()
      expect(wildlifeCompanyAt(alone!.x, alone!.z, size), planet).toBe(false)
      // And whoever opens a link to one is parked near enough to be left there.
      for (const name of MEET_ANIMALS) if (MEET[name].planet === planet) {
        const start = meetReply(name, t => fauna!.whereabouts(name, t), T - MEET_LATER, ground)
        expect(start?.position && wildlifeCompanyAt(start.position.x, start.position.z, size), `a link to ${name}`).toBe(true)
      }
    } finally { fauna?.dispose() }
  }
}, 120_000)

describe('a link to an animal', () => {
  it('is offered only for one that its own world answers for', () => {
    for (const planet of new Set(MEET_ANIMALS.map(name => MEET[name].planet))) {
      // The link opens its planet's card in the lobby, and leads to its public world.
      expect(lobbyOrbitPlanets().map(p => cleanRecipeId(p.id)), `${planet} has no card in the lobby`).toContain(planet)
      const { fauna } = worldOf(planet)
      try {
        for (const name of MEET_ANIMALS) if (MEET[name].planet === planet) for (const t of [T, T + MEET_LATER]) {
          const at = fauna?.whereabouts?.(name, t)
          expect(at && Number.isFinite(at.x + at.y + at.z), `${name}: nobody in the public world of ${planet} answers to it`).toBe(true)
        }
        expect(fauna?.whereabouts?.('nobody', T)).toBeUndefined()
      } finally { fauna?.dispose() }
    }
  }, 120_000)

  // On an upright phone the speed line ends 70% up the picture, and the drag ring and the buttons reach 33% up it.
  it('stands between the speed line and the buttons of an upright phone, whoever it is', () => {
    const shown: Record<string, number> = {}
    for (const name of MEET_ANIMALS) {
      const { fauna, ground, size } = worldOf(MEET[name].planet)
      try {
        // A Pixel 11 Pro in Chrome, and the narrower page the browser checks use.
        for (const aspect of [1080 / 2090, 390 / 844]) for (let i = 0; i < 4; i++) {
          const now = T + i * 97, ask = (t: number) => fauna?.whereabouts?.(name, t), start = meetReply(name, ask, now, ground, aspect)
          // The card's button promises a start beside it.
          expect(start?.position, `${name}, ${i}, ${aspect.toFixed(2)}: no start in the public world of ${MEET[name].planet}`).toBeDefined()
          if (!start?.position || !start.pose) continue
          // The one the lens goes with, as the cover lifts; a family at its fire is pictured by its fire.
          const at = start.follow ? ask(now + MEET_LATER)! : { ...start.animal, tall: 0 }, say = `${name}, ${i}, ${aspect.toFixed(2)}`
          const feet = meetThrough(start.pose, at.x, at.y, at.z, aspect, size), head = meetThrough(start.pose, at.x, at.y + (at.tall ?? 0), at.z, aspect, size)
          expect(feet.up, `${say}: its feet are behind the buttons`).toBeGreaterThan(.335)
          expect(head.up, `${say}: its head is behind the speed line`).toBeLessThan(.68)
          expect(feet.at, `${say}: over at the left edge`).toBeGreaterThan(.2)
          expect(feet.at, `${say}: over the buttons' side`).toBeLessThan(.6)
          shown[name] = (shown[name] ?? 0) + 1
        }
      } finally { fauna?.dispose() }
      expect(shown[name], `${name}: never shown by a lens of its own`).toBeGreaterThan(0)
    }
    console.info('[meet any] phone', shown)
  }, 120_000)

  it('shows a small animal large and in the open, with the vehicle out of the picture', () => {
    const { fauna, ground, size } = worldOf('alpine'), plan = fauna!.alpine!.smallCreatures
    let starts = 0, lenses = 0
    try {
      // The cottontails and the chipmunk, as they are any few minutes of their day.
      for (const [group, tall] of [[0, .268], [1, .117]]) for (let i = 0; i < 8; i++) for (const aspect of [1.6, 390 / 844]) {
        const now = T + i * 97, ask = (t: number) => { const at = planWhereabouts(plan, group, 0, t, ground.heightAt); return at && { ...at, tall, keep: 5 } }
        const start = meetReply('small', ask, now, ground, aspect), say = `group ${group}, ${i}, ${aspect < 1 ? 'phone' : 'desktop'}`
        expect(tall).toBeLessThan(MEET_SMALL)
        expect(start?.position, `${say}: no start`).toBeDefined()
        if (!start?.position) continue
        starts++
        const pose = start.pose
        if (!pose) continue
        lenses++
        const at = ask(now + MEET_LATER)!, feet = meetThrough(pose, at.x, at.y, at.z, aspect, size)
        expect(tall / (2 * MEET_LENS * feet.ahead), `${say}: a speck`).toBeGreaterThan(.1)
        expect(feet.up, `${say}: under the map or the drag ring`).toBeGreaterThan(aspect < 1 ? .335 : .2)
        expect(feet.up, say).toBeLessThan(.6)
        expect(feet.at, say).toBeGreaterThan(.2)
        expect(feet.at, say).toBeLessThan(.8)
        expect(pose.y - ground.heightAt(pose.x, pose.z), `${say}: the lens is in the ground`).toBeGreaterThan(LINK_POSE_CLEAR)
        expect(pose.near, say).toBeLessThan(feet.ahead / 2)
        // The nearest ground in the picture, when the lens has followed the animal and stands as low as it may.
        const nearest = LINK_POSE_CLEAR * Math.cos(Math.atan(MEET_LENS)) / Math.sin(Math.atan(MEET_LENS) - pose.pitch)
        expect(pose.near, `${say}: the ground is cut away`).toBeLessThan(nearest)
        const { x, y, z } = start.position
        for (let k = 0; k < 8; k++) {
          const hull = meetThrough(pose, x + 2.5 * Math.cos(k * Math.PI / 4), y + 1, z + 2.5 * Math.sin(k * Math.PI / 4), aspect, size)
          expect(hull.ahead > .1 && hull.at > 0 && hull.at < 1, `${say}: the vehicle is in the picture`).toBe(false)
        }
      }
      console.info('[meet any]', { starts, lenses })
      expect(lenses, 'opened from behind the vehicle, as a speck').toBe(starts)
    } finally { fauna!.dispose() }
  }, 120_000)

  const FLAT: MeetGround = { heightAt: () => 0, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: () => 1 }
  const hare = { x: 0, y: 0, z: 0, hx: 0, hz: 1, tall: .6, keep: 5 }

  // A phone's visitor met three tortoises from behind, because the sun stood there (25 December 2026).
  it('shows the face of an animal, wherever the sun is, and its lit side where the face has one', () => {
    for (const tall of [.6, 1.1]) for (const aspect of [1.6, 390 / 844]) for (let k = 0; k < 24; k++) {
      const round = k * Math.PI / 12, sun = { x: Math.sin(round), z: Math.cos(round) }
      const pose = meetFind({ ...hare, tall }, { ...FLAT, sunAt: () => sun }, aspect)!.pose!, away = Math.hypot(pose.x, pose.z)
      const say = `${tall} m, ${aspect.toFixed(1)}, sun ${k * 15} degrees round from its face`, off = Math.acos(pose.z / away) * 180 / Math.PI
      expect(off, say).toBeLessThan(75)
      if (Math.min(k, 24 - k) <= 8) expect((pose.x * sun.x + pose.z * sun.z) / away, `${say}: from the dark side`).toBeGreaterThan(0)
    }
  })

  // A quick visitor saw a tortoise from behind until it had turned round, because the start was chosen for ten seconds later (25 December 2026).
  it('never shows only the back of an animal that turns round while it may be looked at, however soon its visitor is in', () => {
    // Four seconds for the turn, by either side, with the sun on the side it turns away from.
    for (const aspect of [1.6, 390 / 844]) for (const by of [1, -1]) for (let turnsAt = 0; turnsAt < MEET_LATER + MEET_STAY - 4; turnsAt++) {
      const facing = (t: number) => by * Math.PI * Math.min(1, Math.max(0, (t - T - turnsAt) / 4))
      const ask = (t: number) => ({ ...hare, tall: 1.1, hx: Math.sin(facing(t)), hz: Math.cos(facing(t)) })
      const start = meetReply('hare', ask, T, { ...FLAT, sunAt: () => ({ x: -by, z: 0 }) }, aspect), pose = start?.position && start.pose, say = `${aspect.toFixed(1)}, turns by ${by} after ${turnsAt} s`
      expect(pose, say).toBeDefined()
      for (let second = 0; second <= MEET_LATER + MEET_STAY; second += .5) {
        const { hx, hz } = ask(T + second), off = Math.acos((pose!.x * hx + pose!.z * hz) / Math.hypot(pose!.x, pose!.z)) * 180 / Math.PI
        expect(off, `${say}, at ${second} s`).toBeLessThan(120)
      }
    }
  })

  it('keeps the vehicle out of the lens and its picture wherever a walking animal is met', () => {
    // At a Yeti's walk, each way round: the lens goes with it, from well before the place it was chosen for.
    for (const aspect of [1.6, 390 / 844]) for (let k = 0; k < 8; k++) {
      const hx = Math.sin(k * Math.PI / 4), hz = Math.cos(k * Math.PI / 4), ask = (t: number) => ({ ...hare, tall: 1.8, keep: 8, hx, hz, x: hx * .95 * (t - T), z: hz * .95 * (t - T) })
      const start = meetReply('yeti', ask, T, FLAT, aspect), pose = start?.position && start.pose, plan = ask(T + MEET_LATER), say = `${aspect.toFixed(1)}, ${k * 45} degrees`
      expect(pose, say).toBeDefined()
      for (const later of [0, 3, 6, MEET_LATER, MEET_LATER + MEET_STAY]) {
        const at = ask(T + later), lens = { ...pose!, x: pose!.x + at.x - plan.x, z: pose!.z + at.z - plan.z }, { x, y, z } = start!.position!
        expect(Math.hypot(lens.x - x, lens.z - z), `${say}, ${later} s: the lens is in the vehicle`).toBeGreaterThan(LINK_POSE_HULL)
        const middle = meetThrough(lens, x, y + 1, z, aspect)
        expect(middle.ahead > .1 && middle.at > 0 && middle.at < 1, `${say}, ${later} s: the vehicle is in the picture`).toBe(false)
      }
    }
  })

  // A link is shared. The second to open it had the first one's vehicle, and the beam it arrives in, before the lens (25 December 2026).
  it('gives the second and the third to open a link a place and a picture clear of the others, on phones and desktops', () => {
    for (const walks of [false, true]) for (const [first, second, third] of [[1.6, 390 / 844, 1.6], [390 / 844, 1.6, 390 / 844], [1.6, 1.6, 1.6], [390 / 844, 390 / 844, 390 / 844]]) {
      const ask = (t: number) => ({ ...hare, tall: 1.8, keep: 8, x: walks ? .95 * (t - T) : 0 }), cars: { x: number; y: number; z: number }[] = [], theirs: { pose: MeetPose; aspect: number }[] = []
      for (const [i, aspect] of [first, second, third].entries()) {
        const start = meetReply('yeti', ask, T, FLAT, aspect, cars), pose = start?.position && start.pose, say = `${walks ? 'walking' : 'standing'}, ${[first, second, third].map(a => a.toFixed(1)).join(' ')}, visitor ${i + 1}`
        expect(pose, `${say}: no lens`).toBeDefined()
        const { x, y, z } = start!.position!, shows = (lens: MeetPose, at: { x: number; y: number; z: number }, shape: number) => { const s = meetThrough(lens, at.x, at.y + 1, at.z, shape); return s.ahead > .1 && s.at > 0 && s.at < 1 }
        for (const car of cars) {
          expect(Math.hypot(car.x - x, car.z - z), `${say}: put at another's vehicle`).toBeGreaterThanOrEqual(7)
          expect(Math.hypot(car.x - pose!.x, car.z - pose!.z), `${say}: the lens is at another's vehicle`).toBeGreaterThanOrEqual(CROWD_LENS)
          // For the second one it is nowhere in the picture of an animal that stands. A third may see one behind the animal, never before it.
          const nearer = Math.hypot(car.x - pose!.x, car.z - pose!.z) < Math.hypot(start!.animal.x - pose!.x, start!.animal.z - pose!.z)
          expect(shows(pose!, car, aspect) && (nearer || i === 1 && !walks), `${say}: another's vehicle is in the picture`).toBe(false)
        }
        // Nor does it come down in the picture of somebody who is looking already.
        for (const one of theirs) expect(shows(one.pose, { x, y, z }, one.aspect) && Math.hypot(one.pose.x - x, one.pose.z - z) < Math.hypot(one.pose.x - start!.animal.x, one.pose.z - start!.animal.z), `${say}: put before another's animal`).toBe(false)
        cars.push({ x, y, z }); theirs.push({ pose: pose!, aspect })
      }
    }
  })

  // The lens beside one goat of four had the others out of a phone's picture (#820, 25 December 2026).
  it('steps back for the company of one that is met as a family, and never so far that it is a speck', () => {
    const places = [[0, 0], [2.4, .6], [-1.8, 2.6], [3.4, -2.4]]
    for (const aspect of [1.6, 390 / 844]) for (const pace of [0, .8]) for (let k = 0; k < 8; k++) {
      const hx = Math.sin(k * Math.PI / 4), hz = Math.cos(k * Math.PI / 4), say = `${aspect.toFixed(1)}, ${k * 45} degrees, ${pace} m/s`
      const at = (i: number, t: number) => ({ x: places[i][0] + hx * pace * (t - T), y: 0, z: places[i][1] + hz * pace * (t - T), hx, hz, tall: 1.1 })
      const start = meetReply('goat', t => ({ ...at(0, t), company: 1, herd: [1, 2, 3].map(i => at(i, t)) }), T, FLAT, aspect), pose = start?.position && start.pose
      expect(pose, `${say}: no lens`).toBeDefined()
      for (let later = 0; later <= MEET_LATER + MEET_STAY; later += 3) {
        const by = pace * (later - MEET_LATER), lens = { ...pose!, x: pose!.x + hx * by, z: pose!.z + hz * by }
        const whole = places.filter((_, i) => [-.7, .7].every(end => {
          const one = at(i, T + later), { at: across, up, ahead } = meetThrough(lens, one.x + hx * end, 0, one.z + hz * end, aspect)
          return ahead > .1 && across > 0 && across < 1 && up > 0
        }))
        expect(whole.length, `${say}, ${later} s: alone in the picture`).toBeGreaterThan(1)
        const one = at(0, T + later), feet = meetThrough(lens, one.x, 0, one.z, aspect)
        expect(1.1 / (2 * MEET_LENS * feet.ahead), `${say}: a speck`).toBeGreaterThan(MEET_LEAST * .9)
      }
    }
  })

  // One nanny on a narrow shelf had no room for a vehicle beside her, and her visitors saw a speck past their own (#820).
  it('meets another in place of one that has no room beside it, and the same one as a friend who is there already', () => {
    const x = [0, 300, 600], ground: MeetGround = { ...FLAT, upAt: (at, z) => Math.hypot(at, z) < 70 ? .5 : 1 }
    const ask = (instead?: string[]) => (_t: number, name = 'goat') => { const i = ['goat', 'goat:4', 'goat:8'].indexOf(name); return i < 0 ? undefined : { ...hare, tall: 1.1, x: x[i], instead, about: () => ({ home: x[i], way: [] }) } }
    for (const aspect of [1.6, 390 / 844]) {
      const met = (others: { x: number; y: number; z: number }[], instead?: string[]) => { const start = meetReply('goat', ask(instead), T, ground, aspect, others); return start?.position ? { follow: start.follow, home: start.home, x: start.animal.x } : undefined }
      expect(met([], ['goat:4', 'goat:8'])).toEqual({ follow: 'goat:4', home: 300, x: 300 })
      expect(met([{ x: 612, y: 0, z: 8 }], ['goat:4', 'goat:8']), 'apart from the friend').toEqual({ follow: 'goat:8', home: 600, x: 600 })
      expect(met([]), 'one that names nobody is met where it is').toEqual({ follow: undefined, home: 0, x: 0 })
    }
  })

  // On a narrow ledge three in ten friends with one link were sent to another family, up to a mountain away (#820).
  it('parks a friend in a row with the first where no other place has a view, and sends them elsewhere only where no car fits', () => {
    const x = [0, 400], tall = 1.1
    for (const aspect of [1.6, 390 / 844]) for (const off of [0, 3.7, 11.3]) {
      const fits = new Set<boolean>()
      // A shelf before the animals, wide enough for one car and cut off behind the first; the ground falls away beside it.
      for (const deep of [11, 14, 17, 20, 23]) {
        const ground: MeetGround = { ...FLAT, upAt: (at, z) => Math.hypot(at, z - off) > 100 || Math.abs(at) < 2 && z - off > -6 && z - off < deep ? 1 : .5 }
        const ask = (_t: number, name = 'goat') => { const i = ['goat', 'goat:4'].indexOf(name); return i < 0 ? undefined : { ...hare, z: off, keep: 8, tall, x: x[i], instead: ['goat:4'], about: () => ({ home: x[i], way: [] }) } }
        const first = meetReply('goat', ask, T, ground, aspect), say = `${deep} m deep at ${off}, ${aspect.toFixed(1)}`
        if (!first?.position || first.follow !== 'goat') continue
        const { x: ax, y, z: az } = first.position, room = first.beside.length > 0
        const second = meetReply('goat', ask, T, ground, aspect, [{ x: ax, y, z: az }])
        fits.add(room)
        expect(second?.position && { follow: second.follow, home: second.home }, say).toEqual(room ? { follow: 'goat', home: 0 } : { follow: 'goat:4', home: 400 })
        if (!room || !second?.position) continue
        expect(Math.hypot(second.position.x - ax, second.position.z - az), `${say}: parked on the first`).toBeGreaterThan(6.5)
        for (const [car, whose] of [[first.position, 'the first car'], [second.position, 'their own car']] as const) {
          const shows = meetThrough(second.pose!, car.x, car.y + 1, car.z, aspect)
          expect(shows.ahead > 0 && shows.at > 0 && shows.at < 1, `${say}: ${whose} in the shared picture`).toBe(false)
        }
      }
      expect(fits, 'both a shelf with room for two and one without').toEqual(new Set([true, false]))
    }
  })

  it('gives no lens to a start so far off that the hold would let it go at once', () => {
    // Too steep to park on all round the animal, out to past where the hold keeps a lens.
    const start = meetFind(hare, { ...FLAT, upAt: (x, z) => Math.hypot(x, z) < LINK_POSE_FAR + 4 ? .5 : 1 })
    expect(start).toBeDefined()
    expect(start!.pose).toBeUndefined()
  })

  it('has no trunk between the lens and a small animal', () => {
    const open = meetFind(hare, FLAT)!.pose!, trunk = { x: open.x / 2, z: open.z / 2, r: .15 }
    const pose = meetFind(hare, { ...FLAT, clear: (x, z, r) => Math.hypot(x - trunk.x, z - trunk.z) > r + trunk.r })!.pose!
    expect(pose, 'no lens at all for one trunk').toBeDefined()
    const long = Math.hypot(pose.x, pose.z), off = Math.abs(pose.x * trunk.z - pose.z * trunk.x) / long
    const before = pose.x * trunk.x + pose.z * trunk.z > 0
    expect(before && off < trunk.r, 'the trunk is before the animal').toBe(false)
  })
})
