/**
 * The link's table and its lens, for whichever animals are in the build (#1065). The bugs this would catch: a link that is
 * offered for an animal nobody in its world answers to, so its visitor lands at the pad; a small animal that opens as a
 * speck, behind the ground, or with the vehicle before it; and any animal behind the buttons of a phone.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { roomSeconds } from '../../src/core/clock'
import { LINK_POSE_CLEAR, LINK_POSE_FAR, LINK_POSE_HULL } from '../../src/core/linkCamera'
import { MEET, MEET_ANIMALS, MEET_LATER, MEET_LEAST, MEET_LENS, MEET_NEAREST, MEET_SMALL, MEET_STAY, meetFind, memberOf, meetReply, meetThrough, planWhereabouts, type MeetGround } from '../../src/world/creatures/meet'
import { createCast } from '../../src/world/creatures/cast'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { chimeObstacles } from '../../src/world/chime/sites'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { VISIT_FAR, VISIT_NEAR } from '../../shared/creatureEvents'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldLavaAltitude } from '../../shared/params'
import { cleanRecipeId, type RecipeId } from '../../shared/recipes'
import { forEachWildlife, wildlifeCompanyAt } from '../../src/world/wildlifeRegistry'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

const T = 1_800_000_000
afterAll(() => setDayClock(roomSeconds))

/** A planet's public world. */
function worldOf(planet: RecipeId) {
  const seed = canonicalSeed(planet)
  setDayClock(() => T)
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  // The seam sealed, the caves open and Fire without the trees its plants replaced, as the game makes them ready.
  // This writes to the shared world, which is safe here: the copy on disk is saved before, the one in memory is this file's alone,
  // and each step does its work once.
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  if (data.settings.look === 0) { data.trees = new Float32Array(0); delete data.treePlan }
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data), trees = forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
  // As the game has it (ProceduralTerrain heightAt, liquidHeightAt): the ice of a frozen sea is ground, and no liquid.
  const sea = worldLavaAltitude.value, ice = params.get('world.seaFrozen')?.value === true ? sea : -Infinity
  // The Chime's glass plates are solid too, as the game's start has them (ProceduralTerrain meetClear).
  const plates = chimeObstacles(data, 'steer'), clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r) && plates.every(p => wrapDistance(x, z, p.x, p.z, data.size) >= r + p.radius), liquidHeightAt = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, ice === sea ? -Infinity : sea)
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
        const start = meetReply(name, (t, who = name) => fauna!.whereabouts(who, t), T - MEET_LATER, ground)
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
          const now = T + i * 97, ask = (t: number, who: string = name) => fauna?.whereabouts?.(who, t), start = meetReply(name, ask, now, ground, aspect)
          // The card's button promises a start beside it.
          expect(start?.position, `${name}, ${i}, ${aspect.toFixed(2)}: no start in the public world of ${MEET[name].planet}`).toBeDefined()
          if (!start?.position || !start.pose) continue
          // The one the lens goes with, as the cover lifts; a family at its fire is pictured by its fire.
          const at = start.follow ? ask(now + MEET_LATER, start.follow)! : { ...start.animal, tall: 0 }, say = `${name}, ${i}, ${aspect.toFixed(2)}`
          const feet = meetThrough(start.pose, at.x, at.y, at.z, aspect, size), head = meetThrough(start.pose, at.x, at.y + (at.tall ?? 0), at.z, aspect, size)
          expect(feet.up, `${say}: its feet are behind the buttons`).toBeGreaterThan(.335)
          expect(head.up, `${say}: its head is behind the speed line`).toBeLessThan(.68)
          if (start.follow) expect(head.up - feet.up, `${say}: a speck`).toBeGreaterThan(MEET_LEAST * .9)
          expect(feet.at, `${say}: over at the left edge`).toBeGreaterThan(.2)
          expect(feet.at, `${say}: over the buttons' side`).toBeLessThan(.6)
          shown[name] = (shown[name] ?? 0) + 1
        }
      } finally { fauna?.dispose() }
      expect(shown[name], `${name}: never shown by a lens of its own`).toBeGreaterThan(0)
    }
    console.info('[meet any] phone', shown)
  }, 120_000)

  it('shows a small animal in the open and no speck, from no nearer than it is at ease with, with the vehicle out of the picture', () => {
    const { fauna, ground, size } = worldOf('alpine'), plan = fauna!.alpine!.smallCreatures
    let starts = 0, lenses = 0
    try {
      // Where the cottontails and the chipmunk are any few minutes of their day: one as tall as a booby, and one just tall enough for a link.
      for (const [group, tall] of [[0, .56], [1, .33]]) for (let i = 0; i < 8; i++) for (const aspect of [1.6, 390 / 844]) {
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
        expect(tall / (2 * MEET_LENS * feet.ahead), `${say}: a speck`).toBeGreaterThan(MEET_LEAST * .9)
        expect(Math.hypot(wrapDelta(at.x, pose.x, size), wrapDelta(at.z, pose.z, size)), `${say}: the lens is on top of it`).toBeGreaterThan(MEET_NEAREST - .01)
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

  it('has the whole of a long animal in the picture, on a phone as well', () => {
    // A seal on the ice: lower than a bear, and three times as long as it is high.
    for (const aspect of [1.6, 390 / 844]) for (let k = 0; k < 24; k++) {
      const round = k * Math.PI / 12, seal = { ...hare, tall: .8, long: 2.7 }, pose = meetFind(seal, { ...FLAT, sunAt: () => ({ x: Math.sin(round), z: Math.cos(round) }) }, aspect)!.pose!
      for (const end of [-1, 1]) {
        const { at } = meetThrough(pose, seal.hx * end * seal.long / 2, .3, seal.hz * end * seal.long / 2, aspect)
        expect(at, `${aspect.toFixed(1)}, sun at ${k * 15}: an end of it is cut off`).toBeGreaterThan(.01)
        expect(at, `${aspect.toFixed(1)}, sun at ${k * 15}: an end of it is cut off`).toBeLessThan(.99)
      }
    }
  })

  // Nine of 64 capybara starts showed a back, each because a second one stood before the face (25 December 2026).
  it('meets the neighbour that stands before the face of the one asked for, and else the one asked for', () => {
    const round = [-60, 0, 60].map(degrees => ({ x: 1.6 * Math.sin(degrees * Math.PI / 180), z: 1.6 * Math.cos(degrees * Math.PI / 180) }))
    const herd = [{ x: 0, z: 0 }, ...round], one = (i: number) => ({ ...hare, tall: .76, ...herd[i], herd: herd.filter((_, k) => k !== i) })
    for (const aspect of [1.6, 390 / 844]) {
      const off = (pose: { x: number; z: number }, at: { x: number; z: number }) => Math.acos((pose.z - at.z) / Math.hypot(pose.x - at.x, pose.z - at.z)) * 180 / Math.PI
      const start = meetReply('hare', (_t, name = 'hare') => { const which = memberOf(name, 'hare'); return which === undefined ? undefined : one(which) }, T, FLAT, aspect)
      const pose = start?.position && start.pose, met = start?.position && memberOf(start.follow!, 'hare')
      expect(met, `${aspect.toFixed(1)}: the one behind its neighbours is met`).toBeGreaterThan(0)
      expect(off(pose!, herd[met!]), `${aspect.toFixed(1)}: the back of the neighbour`).toBeLessThan(100)
      // Neighbours that answer to no name leave the start with the one asked for.
      const alone = meetReply('hare', (_t, name = 'hare') => name === 'hare' ? one(0) : undefined, T, FLAT, aspect)
      expect(alone?.position && alone.follow).toBe('hare')
    }
  })

  it('knows every neighbour of a herd by the place its herd gives', () => {
    for (const name of MEET_ANIMALS) {
      const { fauna } = worldOf(MEET[name].planet)
      try {
        const first = fauna!.whereabouts(name, T)!
        for (const [i, place] of (first.herd ?? []).entries()) {
          const at = fauna!.whereabouts(`${name}:${i + 1}`, T)
          expect(at && Math.hypot(at.x - place.x, at.z - place.z), `${name}, neighbour ${i + 1}`).toBeLessThan(.01)
        }
      } finally { fauna?.dispose() }
    }
  }, 120_000)

  it('parks a visitor near enough for the Chime to answer, and pictures it singing', () => {
    const { fauna, ground, size } = worldOf('volcanic')
    try {
      for (const aspect of [1.6, 390 / 844]) for (let i = 0; i < 6; i++) {
        const now = T + i * 5, ask = (t: number) => fauna!.whereabouts('chime', t), at = ask(now)!, start = meetReply('chime', ask, now, ground, aspect), say = `${aspect.toFixed(1)}, ${i}`
        expect(start?.position && start.pose, `${say}: no picture of it`).toBeDefined()
        const away = wrapDistance(start!.position!.x, start!.position!.z, at.x, at.z, size)
        expect(away, `${say}: too near for it to sing`).toBeGreaterThan(VISIT_NEAR)
        expect(away, `${say}: out of its hearing`).toBeLessThan(VISIT_FAR)
        const pose = start?.position && start.pose, dx = wrapDelta(at.x, pose!.x, size), dz = wrapDelta(at.z, pose!.z, size)
        expect((dx * at.hx + dz * at.hz) / Math.hypot(dx, dz), `${say}: its back is to the lens`).toBeGreaterThan(Math.cos(100 * Math.PI / 180))
      }
    } finally { fauna?.dispose() }
  }, 60_000)

  // A pod breathes a few seconds in every minute, each time further on: a lens that went with the plan would leave for the next place.
  it('waits from the shore for one that comes up in the water, with a lens over the water that stays where it comes up', () => {
    // Open water up to 12.5 m from where it comes up, and ice from there on.
    const lead: MeetGround = { ...FLAT, heightAt: (_x, z) => z > 12.5 ? .1 : -6, liquidHeightAt: (_x, z) => z > 12.5 ? -Infinity : 0 }
    const every = 50, blow = (t: number) => Math.ceil((t - T) / every) * every + T
    const whale = (t: number) => ({ ...hare, tall: 1.8, long: 4.2, keep: 10, x: (blow(t) - T) * 1.5, shows: blow(t) })
    for (const aspect of [1.6, 390 / 844]) for (const ahead of [5, 30, 49]) {
      const now = T + every - ahead, met = whale(now + MEET_LATER), start = meetReply('hare', whale, now, lead, aspect), pose = start?.position && start.pose, say = `${aspect.toFixed(1)}, up in ${ahead} s`
      expect(start?.position, say).toBeDefined()
      expect(start!.position!.z, `${say}: parked in the water`).toBeGreaterThan(12.5)
      expect(pose, `${say}: no lens`).toBeDefined()
      expect(pose!.z, `${say}: the lens is not over the water`).toBeLessThan(12.5)
      expect(pose!.y, `${say}: the lens is in the water`).toBeGreaterThan(1)
      expect(start!.position && start!.follow, `${say}: the lens goes with a plan`).toBeUndefined()
      const { at, up, ahead: before } = meetThrough(pose!, met.x, 0, 0, aspect)
      expect(before > 0 && at > .2 && at < .8 && up > .2 && up < .7, `${say}: it comes up out of the picture`).toBe(true)
    }
    // Anybody else is still met from dry ground only.
    const dry = meetReply('hare', () => ({ ...hare, tall: 1.8, keep: 10 }), T, lead, 1.6)
    expect(dry?.position && dry.pose).toBeUndefined()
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
