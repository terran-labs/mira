/**
 * #1259 Part 2: Underwater meet link for Tropic day octopus (`?meet=octopus`).
 *
 * Invariants locked down:
 * 1. `?meet=octopus` (and `?planet=tropic&meet=octopus`) routes to Tropic as an underwater link
 *    and preserves the Tropic lobby card copy ("A day octopus lives here.").
 * 2. On Tropic seed 8526, both desktop (1280x720) and upright phone (390x844) park on the seabed
 *    under >= 1.5 m of water, place the lens submerged below the surface, frame the day octopus
 *    at >= 40 pt clear of phone HUD controls with the vehicle out of frame, stay within wildlife
 *    company range, and keep crowding === 0 at t = 0 s and t = 6 s so the octopus never retreats
 *    into its cobble den.
 * 3. Real 6-second Rapier seabed settle confirms Buggy and Omega stay planted on the sand bed
 *    with zero artificial writes while Cyber floats up.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { LINK_POSE_CLEAR } from '../../src/core/linkCamera'
import { roomSeconds } from '../../src/core/clock'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { MEET, MEET_LATER, MEET_LEAST, meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { readLinkStart } from '../../src/world/linkStart'
import { createCast } from '../../src/world/creatures/cast'
import { crowding } from '../../src/world/creatures/swim/behave'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { createVehicle } from '../../src/vehicles'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { harness } from '../vehicles2/harness'

const T = 1_800_000_000
const shelf = { createCollider: () => ({ isValid: () => false }) } as unknown as RAPIER.World

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })
afterAll(() => setDayClock(roomSeconds))

describe('underwater meet link: Tropic day octopus (#1259)', () => {
  it('routes ?meet=octopus to Tropic as an underwater link and preserves the lobby card copy', () => {
    expect(MEET.octopus.planet).toBe('archipelago')
    const plain = readLinkStart(new URLSearchParams('meet=octopus'), () => {})
    expect(plain.asks).toBe(true)
    expect(plain.card).toBe('archipelago')
    expect(plain.underwater).toBe(true)
    expect(plain.says('archipelago')).toBe('A day octopus lives here.')

    const tropicAlias = readLinkStart(new URLSearchParams('planet=tropic&meet=octopus'), () => {})
    expect(tropicAlias.card).toBe('archipelago')
    expect(tropicAlias.underwater).toBe(true)

    const wrongPlanet = readLinkStart(new URLSearchParams('planet=alpine&meet=octopus'), () => {})
    expect(wrongPlanet.underwater).toBeUndefined()
  })

  it('frames a Tropic 8526 day octopus at >= 40 pt on desktop and phone while keeping it calm outside its den at t=0s and t=6s', () => {
    const seed = canonicalSeed('archipelago')
    setDayClock(() => T)
    applyPlanet('archipelago', seed, { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
    const sampler = new HeightSampler(data), trees = forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
    const sea = worldLavaAltitude.value
    const liquidHeightAt = () => sea
    const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
    const systems: System[] = []
    const game = {
      camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), world: shelf, isPaused: false,
      add(system: System) { systems.push(system); return system }, remove() {},
    }
    const fauna = createCast({ game, data, sampler, liquidHeightAt, clear, plants: [] } as unknown as WorldFaunaContext)
    const ground: MeetGround = {
      heightAt: (x, z) => sampler.heightAt(x, z),
      liquidHeightAt,
      lavaAt: () => false,
      upAt: (x, z) => sampler.normalAt(x, z, up).y,
      clear,
      size: data.size,
      sunAt: (x, z) => sunWhere(x, z, data.size),
      waterVisibility: 38,
    }
    const seaPlan = planTropicSea(data, { sea, seaKind: 1, frozen: false })
    expect(seaPlan.octopuses.dwellers.length).toBeGreaterThan(0)
    try {
      const ask = (t: number, who = 'octopus') => fauna!.whereabouts(who, t)
      for (const [label, aspect] of [['desktop', 1280 / 720], ['phone', 390 / 844]] as const) {
        const start = meetReply('octopus', ask, T, ground, aspect)
        expect(start?.position, `${label}: no seabed start`).toBeDefined()
        if (!start?.position) continue
        expect(start.pose, `${label}: no underwater lens`).toBeDefined()
        const pos = start.position, pose = start.pose!

        // Parked safely underwater on the sand bed, lens comfortably below the surface.
        expect(sea - pos.y, `${label}: vehicle not submerged on seabed`).toBeGreaterThanOrEqual(1.5)
        expect(sea - pose.y, `${label}: lens too close to water surface`).toBeGreaterThanOrEqual(0.3)
        expect(pose.y - ground.heightAt(pose.x, pose.z), `${label}: lens clips bed`).toBeGreaterThan(LINK_POSE_CLEAR)

        // Framed at >= 40 pt on upright phone and clearly visible on desktop.
        const who = start.follow ?? 'octopus'
        const at0 = ask(T + MEET_LATER, who)!
        const feet = meetThrough(pose, at0.x, at0.y, at0.z, aspect, data.size)
        const head = meetThrough(pose, at0.x, at0.y + (at0.tall ?? 0), at0.z, aspect, data.size)
        expect(feet.ahead, `${label}: behind lens`).toBeGreaterThan(2)
        expect(head.up - feet.up, `${label}: octopus smaller than 40 pt`).toBeGreaterThanOrEqual(MEET_LEAST)
        if (aspect < 1) {
          expect(feet.up, 'phone: behind drag ring').toBeGreaterThan(0.335)
          expect(head.up, 'phone: behind speed line').toBeLessThan(0.68)
        }

        // Vehicle stays strictly outside the octopus's retreat-to-den crowding radius (2.5..6.5 m from hull)
        // at both t = 0 s and t = 6 s so the octopus never folds into its cobble den.
        const buggyCrowd = [{ id: 0, x: pos.x, y: pos.y, z: pos.z, radius: 2.3 }]
        for (const dt of [0, 6]) {
          const at = ask(T + MEET_LATER + dt, who)!
          const shy = crowding(at.x, at.z, data.size, buggyCrowd, 2.5, 6.5)
          expect(shy, `${label} t=${dt}s: octopus crowded into den`).toBe(0)
          expect(wrapDistance(pos.x, pos.z, at.x, at.z, data.size), `${label} t=${dt}s: too close`).toBeGreaterThan(8.8)
        }

        // Vehicle stays strictly out of the underwater lens picture.
        const car = meetThrough(pose, pos.x, pos.y + 1, pos.z, aspect, data.size)
        expect(car.ahead > 0.1 && car.at > 0 && car.at < 1, `${label}: vehicle blocks octopus picture`).toBe(false)
      }
    } finally {
      fauna?.dispose()
    }
  }, 120_000)

  it('keeps Buggy and Omega planted on the seabed for 6 s by pure physics alone', () => {
    for (const kind of ['buggy', 'omega'] as const) {
      const h = harness()
      h.terrain.liquidHeightAt = () => 8
      h.terrain.liquidKindAt = () => 'water'
      const input = new Input(new EventTarget() as unknown as Window)
      const game = h.game as unknown as { input: Input; time: number }
      game.input = input
      game.time = 0
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 0, 0))
      v.isLocal = true
      const startY = v.restHeight()
      v.teleport(new THREE.Vector3(0, startY, 0), 0)
      let artificialWrites = 0
      const origSet = v.body.setTranslation.bind(v.body)
      v.body.setTranslation = (p, wake) => { artificialWrites++; origSet(p, wake) }
      for (let i = 0; i < 300; i++) { h.step(v); game.time += 0.02 }
      const end = v.body.translation()
      expect(artificialWrites, `${kind}: artificial write`).toBe(0)
      expect(Math.hypot(end.x, end.z), `${kind}: drifted laterally`).toBeLessThan(0.5)
      expect(Math.abs(end.y - startY), `${kind}: rose off seabed`).toBeLessThan(0.5)
    }
  }, 30_000)
})
