/**
 * Work nobody can see or reach yet stays out of the first second of play (#1477), and is done all the same:
 * a distant cave's full detail, and the Yetis' cave village.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { nearestImage, wrapDistance } from '../../shared/wrap'
import { Game } from '../../src/core/Game'
import { createWorld, initPhysics } from '../../src/core/physics'
import { resolvedQualityProfile } from '../../src/core/quality'
import type { GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { Caverns, nearVoxel, SETTLE_MARGIN, URGENT_COLLIDER_MARGIN } from '../../src/world/terrain/caves/Caverns'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { CavernWondersObject, planCavernWonders } from '../../src/world/terrain/caves/formations'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { findYetiHomeCavern } from '../../src/world/terrain/caves/yetiHomeCave'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createYetiCamp } from '../../src/world/yetiCamp'
import { caveVillageReach } from '../../src/world/yetiCamp/cave'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  snapSeaLevel()
  params.set(faunaRange.def.id, faunaRange.def.default)
})

describe('Game.landingSettled', () => {
  const at = (seen: number | null, { building = 0, speed = 0, covered = false } = {}) => {
    const scene = new THREE.Scene()
    scene.userData.playerVehicleCache = { active: { object: new THREE.Object3D(), body: { linvel: () => ({ x: speed, y: 0, z: 0 }) } } }
    const game = Object.assign(Object.create(Game.prototype), { scene, distantVisibleMs: seen, distantGoing: building, distantMeshes: new Map() })
    Object.defineProperty(game, 'worldInView', { value: !covered })
    return game.landingSettled
  }
  it('is no for a second in view and half a second more while a shader is built, and never longer', () => {
    expect([at(null), at(0), at(999)]).toEqual([false, false, false])
    expect(at(1000)).toBe(true)
    expect(at(1499, { building: 1 })).toBe(false)
    expect(at(1500, { building: 1 })).toBe(true)
  })
  it('holds nothing behind the cover, nor for a vehicle that would be there first', () => {
    expect(at(null, { covered: true })).toBe(true)
    expect(at(0, { speed: 51 })).toBe(true)
    expect(at(0, { speed: 49 })).toBe(false)
  })
})

describe('A flight in from the galaxy', () => {
  /** The game drawing 60 frames a second, with one far thing asked for that nobody needs yet. */
  function flight(ms: number | null) {
    let now = 50_000, view = 'lobby'
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const scene = new THREE.Scene(), mesh = new THREE.Mesh()
    scene.userData.playerVehicleCache = { active: { object: new THREE.Object3D(), body: { linvel: () => ({ x: 0, y: 0, z: 0 }) } } }
    const game = Object.assign(Object.create(Game.prototype), { scene, distantVisibleMs: null, distantGoing: 0, distantMeshes: new Map([[mesh, []]]), view: () => view })
    for (const name of ['worldInView', 'lateShaders']) Object.defineProperty(game, name, { value: true })
    if (ms !== null) game.flyIn(ms)
    const start = now
    /** Draws until the far thing gets its turn or `until` ms after the picture. Returns when it did, or null. */
    const turn = (until: number) => { while (now - start < until) { now += 1000 / 60; if (game.nextDistantMesh(1000 / 60)) return now - start } return null }
    return { turn, game, controls() { view = 'playing' } }
  }
  afterEach(() => { vi.restoreAllMocks() })

  it('builds between the picture and the controls, but nothing that would still be building at the wheel', () => {
    const early = flight(2400).turn(2400)
    expect(early).toBeGreaterThan(990)
    expect(early).toBeLessThan(1200)
    const late = flight(2400)
    late.game.distantMeshes.clear()
    late.turn(1810)
    late.game.distantMeshes.set(new THREE.Mesh(), [])
    expect(late.turn(2400), 'too late to be through in time').toBe(null)
  })
  it('is quiet for one more second from the controls, and then goes on', () => {
    const { turn, game, controls } = flight(1500)
    expect(turn(1500)).toBe(null)
    controls()
    expect(turn(2450)).toBe(null)
    expect(game.landingSettled, 'the same for caves and the village').toBe(false)
    expect(turn(2700)).not.toBe(null)
    expect(game.landingSettled).toBe(true)
  })
  it('counts from the controls also when the player cuts the flight short', () => {
    const { turn, controls } = flight(2400)
    turn(300)
    controls()
    expect(turn(1250)).toBe(null)
    expect(turn(1500)).not.toBe(null)
  })
  it('changes nothing for a link, whose picture and controls come together', () => {
    for (const ms of [null, 0]) {
      const { turn, controls } = flight(ms)
      turn(60)
      controls()
      const at = turn(3000)
      expect(at).toBeGreaterThan(990)
      expect(at).toBeLessThan(1200)
    }
  })
})

describe('A distant cave at the landing', () => {
  function island() {
    applyPlanet('archipelago', 42, { nameSeed: 1 })
    snapSeaLevel()
    const data = generateTerrain(42, currentTerrainSettings())
    sealSeam(data)
    const edges = (x: number, z: number) => data.caverns!.map(c => wrapDistance(x, z, c.centreX, c.centreZ, data.size) - c.clearRadius)
    /** A place whose nearest cave edge is between these metres away. */
    const place = (from: number, to: number) => {
      for (const c of data.caverns!) for (let k = 0; k < 24; k++) {
        const r = c.clearRadius + (from + to) / 2, x = c.centreX + r * Math.cos(k * Math.PI / 12), z = c.centreZ + r * Math.sin(k * Math.PI / 12)
        const near = Math.min(...edges(x, z))
        if (near > from && near < to) return { x, z }
      }
      throw new Error(`No place ${from} to ${to} m from a cave`)
    }
    const look = createTerrainMaterial(), camera = new THREE.PerspectiveCamera()
    const caverns = new Caverns(new THREE.Scene(), createWorld(9.81), new HeightSampler(data), camera, look, createCaveRock(look), true, false)
    const stand = (at: { x: number; z: number }, frames: number) => {
      for (let i = 0; i < frames && caverns.nearBuiltCount === 0; i++) { caverns.syncColliders(at.x, at.z); caverns.update() }
      return caverns.nearBuiltCount
    }
    return { data, caverns, place, stand }
  }

  it('waits until the landing has settled, and then gets its full detail for a player who has not moved', () => {
    const { caverns, place, stand } = island(), at = place(SETTLE_MARGIN + 20, SETTLE_MARGIN + 80)
    let settled = false
    caverns.settled = () => settled
    expect(stand(at, 400)).toBe(0)
    expect(caverns.hasPendingNearBuild, 'still owed').toBe(true)
    settled = true
    expect(stand(at, 4000)).toBeGreaterThan(0)
    caverns.dispose()
  }, 60_000)

  it('rests again when the player gets the controls after a flight, and then finishes what it had begun', () => {
    const { caverns, place } = island(), at = place(SETTLE_MARGIN + 20, SETTLE_MARGIN + 80), hidden = caverns as any
    let settled = true
    caverns.settled = () => settled
    const frame = () => { caverns.syncColliders(at.x, at.z); caverns.update() }
    for (let i = 0; i < 400 && !hidden.pendingBuild; i++) frame()
    const begun = hidden.pendingBuild
    expect(begun, 'begun before the controls').toBeTruthy()
    settled = false
    const work = vi.spyOn(hidden, 'prepareNearMeshes'), stands = () => [begun.volume, begun.wondersPlan, begun.preparing, begun.prepared]
    const before = stands()
    for (let i = 0; i < 90; i++) frame()
    expect(caverns.nearBuiltCount).toBe(0)
    expect(hidden.pendingBuild, 'kept').toBe(begun)
    expect(stands(), 'and not worked on').toEqual(before)
    expect(work).not.toHaveBeenCalled()
    settled = true
    for (let i = 0; i < 4000 && caverns.nearBuiltCount === 0; i++) frame()
    expect(caverns.nearBuiltCount).toBeGreaterThan(0)
    work.mockRestore()
    caverns.dispose()
  }, 60_000)

  it('does not wait where a car could be at its edge', () => {
    const { caverns, place, stand } = island()
    caverns.settled = () => false
    expect(stand(place(URGENT_COLLIDER_MARGIN + 10, SETTLE_MARGIN - 10), 4000)).toBeGreaterThan(0)
    caverns.dispose()
  }, 60_000)

  it('makes the same stone in pieces as at once, and puts away what a cave given up half way had made', () => {
    const { data, caverns } = island(), hidden = caverns as any
    const found = data.caverns!.map(c => ({ c, volume: buildCavernVolume(data, c, nearVoxel(c)) }))
      .map(it => ({ ...it, plan: planCavernWonders(data, it.c, it.volume) })).find(it => it.plan.speleothems.length > 3)!
    expect(found, 'a cave with dripstones').toBeDefined()
    const { c, volume, plan } = found, entry = hidden.entries.find((e: any) => e.placement === c)
    const steps = () => hidden.prepareNearMeshes(entry, volume, plan, c.centreX, c.centreZ)
    let turns = 0, made
    for (const work = steps(); ; turns++) { const next = work.next(); if (next.done) { made = next.value; break } }
    const host = made.near.rock, whole = new CavernWondersObject(plan, new THREE.MeshBasicMaterial(), c.centreX, c.centreZ, true, undefined, [], volume, host)
    const [a, b] = [made.wonders, whole].map(w => w.levelMeshes[0].geometry as THREE.BufferGeometry)
    for (const name of Object.keys(b.attributes)) expect(a.getAttribute(name).array, name).toEqual(b.getAttribute(name).array)
    expect(a.index!.array).toEqual(b.index!.array)

    const away = vi.spyOn(hidden, 'disposePrepared'), work = steps()
    for (let i = 0; i < turns; i++) expect(work.next().done).toBe(false)
    hidden.pendingBuild = { entry, volume, preparing: work, prepared: null, surface: null }
    hidden.dropPendingBuild()
    const given = away.mock.calls.map(([it]) => it).filter(it => it) as any[]
    expect(given).toHaveLength(1)
    expect(given[0].near.rock.geometry).toBeInstanceOf(THREE.BufferGeometry)
    expect(work.next().done, 'and it goes no further').toBe(true)
    away.mockRestore()
    caverns.dispose()
  }, 60_000)
})

describe('The Yetis\' cave village at the landing', () => {
  it('is whole under the cover wherever it can be drawn, and otherwise waits for the landing and the caves, but never for a driver close by', () => {
    const data = generateTerrain(526290, settingsForRecipe(planetById('ice')!))
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data), hall = findYetiHomeCavern(data)!.yetiSanctuary!
    params.set(faunaRange.def.id, .6)
    const reach = Math.max(320, caveVillageReach(resolvedQualityProfile() === 'mobile'))
    expect(reach + 300, 'fits into half a world').toBeLessThan(data.size / 2)
    const land = (metres: number, state: { landingSettled: boolean; caves: boolean }) => {
      const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene()
      camera.position.set(hall.hearthX + metres, hall.hearthY, hall.hearthZ)
      const game = { scene, camera, world: {}, isPaused: false, worldInView: false, add: (s: unknown) => s, remove() {}, warmHiddenMeshes: () => () => {}, get landingSettled() { return state.landingSettled } }
      const hearth = { x: nearestImage(hall.hearthX + metres, 0, data.size), y: 0, z: hall.hearthZ }
      const plans = { yeti: hearth, gathering: { seed: 526290, phase: 0, hearth, approach: { x: 1, z: 0 }, seats: [] } }
      const family = { group: new THREE.Group(), plans, shownSeconds: NaN, gatheringState: 'present', gatheringMargin: Infinity, residents: { yeti: [] }, update() {}, dispose() {} }
      const camp = createYetiCamp({ game, data, sampler, cavesAtWork: () => state.caves } as unknown as WorldFaunaContext, family as unknown as GlacialResidentsHandle)
      const there = () => !!scene.getObjectByName('Yeti cave civilization')
      let clock = 0
      return { camp, game, there, frames(n: number) { let i = 0; while (i < n && !there()) { camp.update(++clock / 60); i++ } return i } }
    }
    const drawn = land(reach - 10, { landingSettled: false, caves: true })
    expect(drawn.there(), 'whole before the first picture').toBe(true)
    drawn.camp.dispose()

    const state = { landingSettled: false, caves: true }, far = land(reach + 250, state)
    expect(far.there()).toBe(false)
    far.game.worldInView = true
    far.frames(200)
    expect(far.there(), 'nothing of it in the first second').toBe(false)
    state.landingSettled = true
    far.frames(60)
    expect(far.there(), 'after the caves').toBe(false)
    const alone = far.frames(400)
    expect(far.there(), 'but not for ever').toBe(true)
    expect(alone, 'one piece a frame').toBeGreaterThan(20)
    far.camp.dispose()

    const flight = { landingSettled: true, caves: false }, flown = land(reach + 250, flight)
    flown.game.worldInView = true
    flown.frames(Math.floor(alone / 2))
    expect(flown.there(), 'half made between the picture and the controls').toBe(false)
    flight.landingSettled = false
    flown.frames(200)
    expect(flown.there(), 'rests once more from the controls').toBe(false)
    flight.landingSettled = true
    expect(flown.frames(400), 'and goes on where it was').toBeLessThan(alone)
    expect(flown.there()).toBe(true)
    flown.camp.dispose()

    const close = land(reach + 100, { landingSettled: false, caves: false })
    close.game.worldInView = true
    close.frames(400)
    expect(close.there(), 'a driver can get to where it is drawn').toBe(true)
    close.camp.dispose()
  }, 60_000)
})
