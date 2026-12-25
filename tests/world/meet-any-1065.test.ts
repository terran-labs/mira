/**
 * The link's table and its lens, for whichever animals are in the build (#1065). The bugs this would catch: a link that is
 * offered for an animal nobody in its world answers to, so its visitor lands at the pad; a small animal that opens as a
 * speck, behind the ground, or with the vehicle before it; and any animal behind the buttons of a phone.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type RAPIER from '@dimforge/rapier3d-compat'
import { roomSeconds } from '../../src/core/clock'
import { LINK_POSE_CLEAR, LINK_POSE_FAR, LINK_POSE_HULL } from '../../src/core/linkCamera'
import { CROWD_LENS, MEET, MEET_ANIMALS, MEET_BERTH, MEET_LATER, MEET_LENS, MEET_SMALL, MEET_STAY, meetFind, memberOf, meetReply, meetThrough, planWhereabouts, type MeetGround } from '../../src/world/creatures/meet'
import { createCast } from '../../src/world/creatures/cast'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import type { MeetPose } from '../../src/world/Terrain'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { AstraFloraPhysics, cachedAstraChainShape, type SolidTrunkSite, type SpringPlantSite } from '../../src/world/terrain/astraFloraPhysics'
import { buildFireFloraPhysics } from '../../src/world/terrain/fireFlora/FireFlora'
import { FIRE_BANK_MARGIN, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { grow as growFire } from '../../src/world/terrain/fireFlora/plants'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { buildGrottoLayout, grottoWithin, worldGrottoDensity, worldGrottoSeed, worldGrottos } from '../../src/world/terrain/Grottos'
import { mireSites } from '../../src/world/terrain/mireFlora/grove'
import { grow as growMire } from '../../src/world/terrain/mireFlora/flora'
import { plantChain, plantChainReach } from '../../src/world/terrain/plantChain'
import { plantedSolidWithin } from '../../src/world/terrain/plantedSolids'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldLavaAltitude } from '../../shared/params'
import { cleanRecipeId, type RecipeId } from '../../shared/recipes'
import { forEachWildlife, wildlifeCompanyAt } from '../../src/world/wildlifeRegistry'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

const T = 1_800_000_000
afterAll(() => setDayClock(roomSeconds))

/** The physics a car meets the plants of the last world by, made as the game's planters make them. The world of bodies stays empty: nobody drives here. */
let plants: AstraFloraPhysics | undefined
const bodies = {} as RAPIER.World
afterAll(() => plants?.dispose())
interface Solid { x: number; z: number; wide: number; kind: string }

/** Set out a planet's plants, and say where each solid one stands and how wide it is at a car's height. */
function plantOut(planet: RecipeId, sampler: HeightSampler, liquidHeightAt: (x: number, z: number) => number, grottos: ReturnType<typeof buildGrottoLayout> | undefined): Solid[] {
  plants?.dispose(); plants = undefined
  const { data } = sampler, { lava } = data, springs: SpringPlantSite[] = [], trunks: SolidTrunkSite[] = [], solids: Solid[] = []
  const post = (x: number, z: number, wide: number, kind: string) => { solids.push({ x, z, wide, kind }) }
  const sprung = (p: SpringPlantSite, kind: string) => { const chain = plantChain(p.shape, p.girth, p.scale, p.yaw); if (!p.soft && !chain.soft) post(p.x, p.z, plantChainReach(chain, 2.2), kind) }
  if (planet === 'volcanic') {
    const banks = { worldSize: data.size, strips: lava.rivers.map(r => ({ points: r.points, half: r.width * .5 })), discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])] }
    const shape = (kind: 'araucaria' | 'fern' | 'cycad' | 'rosette') => growFire(kind, 1, 802)
    const sites = fireSites(sampler, liquidHeightAt, banks, FIRE_BANK_MARGIN)
    plants = buildFireFloraPhysics(sites.map((p, index) => ({ p, index, variant: 0, x: p.x, z: p.z, d: 0, tilt: new THREE.Quaternion(), wasTilted: false })), [shape('araucaria'), shape('fern'), shape('cycad'), shape('rosette')], bodies, data.size)
    for (const p of sites) {
      if (p.kind === 'araucaria') post(p.x, p.z, .44 * p.scale, p.kind)
      else if (p.kind !== 'rosette') sprung({ ...p, girth: p.scale, radius: 0, shape: cachedAstraChainShape('fire:' + p.kind, shape(p.kind)), tilt: new THREE.Quaternion() }, p.kind)
    }
    return solids
  }
  if (planet === 'ice') for (const p of planGlacialFlora(sampler)) {
    const radius = glacialFootprint(p).trunkRadius
    if (radius > 0) { trunks.push({ x: p.x, y: p.y, z: p.z, radius, height: 6 }); post(p.x, p.z, radius, p.kind) }
  }
  if (grottos) for (const p of mireSites(sampler, liquidHeightAt, grottos)) {
    const site = { x: p.x, y: p.y, z: p.z, yaw: p.yaw, girth: p.scale, scale: p.scale, radius: 4.1 * p.scale, shape: cachedAstraChainShape('mire:' + p.kind, growMire(p.kind, 1, 802)), soft: p.floating, tilt: new THREE.Quaternion() }
    springs.push(site); sprung(site, p.kind)
  }
  plants = new AstraFloraPhysics(bodies, data.size)
  plants.setSites(data.size, trunks, springs)
  return solids
}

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
  const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r), liquidHeightAt = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, ice === sea ? -Infinity : sea)
  const game = { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
  // The Waft tend the tall mushrooms, so theirs is the one family that asks for them.
  const height = (x: number, z: number) => sampler.heightAt(x, z), grottos = planet === 'swamp' ? buildGrottoLayout(data, height, (x, z) => 1 - sampler.normalAt(x, z, up).y,
    liquidHeightAt, (x, z) => height(x, z) <= liquidHeightAt(x, z), worldGrottos.value, worldGrottoSeed.value, worldGrottoDensity.value) : undefined
  const garden = grottos && { grove: { waterAt: liquidHeightAt, grottos }, garden: { layout: () => grottos, tend() {}, lantern() {}, plantGarden: () => true } }
  const solids = plantOut(planet, sampler, liquidHeightAt, grottos)
  const fauna = createCast({ game, data, sampler, liquidHeightAt, clear, ...garden } as unknown as WorldFaunaContext)
  const ground: MeetGround = {
    heightAt: (x, z) => Math.max(sampler.heightAt(x, z), ice), liquidHeightAt, lavaAt: () => false,
    upAt: (x, z) => sampler.heightAt(x, z) < ice ? 1 : sampler.normalAt(x, z, up).y, size: data.size,
    // The game's own question (ProceduralTerrain meetClear), after the plants are set out.
    clear: (x, z, r) => clear(x, z, r) && !plantedSolidWithin(x, z, r) && !(grottos && grottoWithin(grottos, data, x, z, r)),
    sunAt: (x, z) => sunWhere(x, z, data.size),
  }
  return { fauna, ground, size: data.size, solids, open: clear }
}

// #1194: whoever stops beside an animal that notices them is left parked there, and Daydream does not drive them off.
it('keeps a vehicle company beside every animal that notices one, on each world, and nowhere else', () => {
  const quiet = new Set(['cinder-moth'])
  for (const planet of ['alpine', 'ice', 'volcanic', 'desert', 'badlands', 'swamp', 'archipelago'] as const) {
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
      // And whoever opens a link to one is parked near enough to be left there. The garden is met from the start of its way in.
      for (const name of MEET_ANIMALS) if (MEET[name].planet === planet && name !== 'waft') {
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

  it('shows both gardeners of the Waft from the way in to their garden, with the vehicle behind the lens', () => {
    const { fauna, ground, size } = worldOf('swamp')
    try {
      for (const aspect of [1.6, 390 / 844, 844 / 390]) for (let i = 0; i < 6; i++) {
        const now = T + i * 11, ask = (t: number) => fauna!.whereabouts('waft', t), start = meetReply('waft', ask, now, ground, aspect), say = `${aspect.toFixed(1)}, ${i}`
        const view = ask(now)!.about!().view!, pose = start?.position && start.pose, follow = start?.position && start.follow
        expect(pose, `${say}: no picture of them`).toBeDefined()
        expect(wrapDistance(start!.position!.x, start!.position!.z, view.entry.x, view.entry.z, size), `${say}: not where the way in begins`).toBeLessThan(.01)
        expect(follow, `${say}: the lens would go after one of them`).toBeUndefined()
        for (let later = 0; later <= MEET_LATER + MEET_STAY; later++) {
          const one = ask(now + later)!
          for (const at of [one, one.herd![0]]) {
            const shown = meetThrough(pose!, at.x, view.aim.y, at.z, aspect, size)
            expect(shown.ahead > 1 && shown.at > .02 && shown.at < .98 && shown.up > .335 && shown.up < .7, `${say}, ${later} s: a gardener is out of the picture`).toBe(true)
          }
        }
        const { x, y, z } = start!.position!, car = meetThrough(pose!, x, y + 1, z, aspect, size)
        expect(car.ahead > .1 && car.at > 0 && car.at < 1, `${say}: the vehicle is in the picture`).toBe(false)
      }
    } finally { fauna?.dispose() }
  }, 60_000)

  // 150 of 1476 starts beside the tortoise had one of Fire's plants against the car, 16 of 36 in the public world:
  // the links asked for forest trees and rocks, and not for what the living worlds plant (25 December 2026).
  it('starts nobody against a trunk or any other solid plant, nor puts the lens in one', () => {
    for (const planet of new Set(MEET_ANIMALS.map(name => MEET[name].planet))) {
      const { fauna, ground, size, solids, open } = worldOf(planet)
      try {
        for (const name of MEET_ANIMALS) if (MEET[name].planet === planet) for (const later of [0, 95, 190, 285, 380, 475]) for (const aspect of [1.6, 390 / 844]) {
          const others: { x: number; y: number; z: number }[] = []
          // The first visitor and two friends, each with the others there.
          for (let friend = 0; friend < 3; friend++) {
            const start = meetReply(name, (t, who = name) => fauna?.whereabouts?.(who, t), T + later, ground, aspect, others), say = `${name}, ${later} s, ${aspect.toFixed(1)}, visitor ${friend + 1}`
            if (!start?.position) break
            const { x, y, z } = start.position, pose = start.pose, park = [{ x, z }, ...friend ? [] : start.beside ?? []]
            for (const p of solids) {
              // Those who come after the first are also let park at the places beside it.
              for (const [i, car] of park.entries()) expect(wrapDistance(p.x, p.z, car.x, car.z, size) - p.wide, `${say}, place ${i}: a ${p.kind} at the car`).toBeGreaterThanOrEqual(MEET_BERTH)
              if (!pose) continue
              const px = wrapDelta(pose.x, p.x, size), pz = wrapDelta(pose.z, p.z, size)
              expect(Math.hypot(px, pz), `${say}: the lens is in a ${p.kind}`).toBeGreaterThan(p.wide)
              // Nor one across the middle of the picture. An animal may stand right at a plant, or beyond the edge of its leaves.
              const dx = wrapDelta(pose.x, start.animal.x, size), dz = wrapDelta(pose.z, start.animal.z, size), long = Math.hypot(dx, dz), along = (px * dx + pz * dz) / long
              expect(along > 0 && along < long - p.wide - 1.5 && Math.abs(px * dz - pz * dx) / long < p.wide, `${say}: a ${p.kind} before the animal`).toBe(false)
            }
            for (const car of park) expect(open(car.x, car.z, MEET_BERTH), `${say}: a tree or a plate at the car`).toBe(true)
            others.push({ x, y, z })
          }
          expect(others.length, `${name}, ${later} s: no start at all`).toBeGreaterThan(0)
        }
        if (planet === 'volcanic' || planet === 'swamp' || planet === 'ice') expect(solids.length, `${planet} has no solid plants: this asks nothing`).toBeGreaterThan(50)
      } finally { fauna?.dispose() }
    }
  }, 120_000)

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
