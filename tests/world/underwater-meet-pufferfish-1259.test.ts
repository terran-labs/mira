/**
 * #1259 Part 3: Underwater meet link for Tropic reef pufferfish & its ~2 m raked sand circle (`?meet=pufferfish`).
 *
 * Invariants locked down:
 * 1. `?meet=pufferfish` (and `?planet=tropic&meet=pufferfish`) routes to Tropic as an underwater
 *    link and preserves the Tropic lobby card copy ("Pufferfish rake sand circles here.").
 * 2. On Tropic seed 8526, both desktop (1280x720) and upright phone (390x844) park on the seabed
 *    under >= 1.5 m of water clear of the 2 m sand mandala, place an elevated underwater lens
 *    looking down across the 22-spoke circle and hovering pufferfish (>= 40 pt, clear of phone HUD,
 *    vehicle out of frame), and stay within wildlife company range at t = 0 s and t = 6 s.
 * 3. Pure physics (zero artificial holds): Buggy and Omega stay planted on the seabed for 6 s.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { LINK_POSE_CLEAR, linkCameraHold } from '../../src/core/linkCamera'
import { roomSeconds } from '../../src/core/clock'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { MEET, MEET_LATER, MEET_LEAST, meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { readLinkStart } from '../../src/world/linkStart'
import { createCast } from '../../src/world/creatures/cast'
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

describe('underwater meet link: Tropic pufferfish sand circle (#1259)', () => {
  it('routes ?meet=pufferfish to Tropic as an underwater link and preserves the lobby card copy', () => {
    expect(MEET.pufferfish.planet).toBe('archipelago')
    const plain = readLinkStart(new URLSearchParams('meet=pufferfish'), () => {})
    expect(plain.asks).toBe(true)
    expect(plain.card).toBe('archipelago')
    expect(plain.underwater).toBe(true)
    expect(plain.says('archipelago')).toBe('Pufferfish rake sand circles here.')

    const tropicAlias = readLinkStart(new URLSearchParams('planet=tropic&meet=pufferfish'), () => {})
    expect(tropicAlias.card).toBe('archipelago')
    expect(tropicAlias.underwater).toBe(true)

    const wrongPlanet = readLinkStart(new URLSearchParams('planet=alpine&meet=pufferfish'), () => {})
    expect(wrongPlanet.underwater).toBeUndefined()
  })

  it('frames both the ~2 m raked sand circle and the pufferfish on Tropic 8526 desktop and phone with vehicle clear of the mandala', () => {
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
    expect(seaPlan.puffers.dwellers.length).toBeGreaterThan(0)
    try {
      const ask = (t: number, who = 'pufferfish') => fauna!.whereabouts(who, t)
      for (const [label, aspect] of [['desktop', 1280 / 720], ['phone', 390 / 844]] as const) {
        const start = meetReply('pufferfish', ask, T, ground, aspect)
        expect(start?.position, `${label}: no seabed start`).toBeDefined()
        if (!start?.position) continue
        expect(start.pose, `${label}: no underwater lens`).toBeDefined()
        const pos = start.position, pose = start.pose!

        // Parked safely underwater on the sand bed; elevated fixed underwater lens comfortably below surface.
        expect(pose.fixed, `${label}: mandala lens should stay anchored`).toBe(true)
        expect(sea - pos.y, `${label}: vehicle not submerged on seabed`).toBeGreaterThanOrEqual(1.5)
        expect(sea - pose.y, `${label}: lens too close to water surface`).toBeGreaterThanOrEqual(0.3)
        expect(pose.y - ground.heightAt(pose.x, pose.z), `${label}: lens not elevated over sand circle`).toBeGreaterThan(1.4)
        expect(pose.y - ground.heightAt(pose.x, pose.z), `${label}: lens clips bed`).toBeGreaterThan(LINK_POSE_CLEAR)

        // Focal pufferfish framed at >= 40 pt on upright phone and clear of HUD controls.
        const who = start.follow ?? 'pufferfish'
        const nestIdx = who.includes(':') ? Number(who.split(':')[1]) : 0
        const nest = seaPlan.puffers.dwellers[nestIdx]
        const at0 = ask(T + MEET_LATER, who)!
        const feet = meetThrough(pose, at0.x, at0.y, at0.z, aspect, data.size)
        const head = meetThrough(pose, at0.x, at0.y + (at0.tall ?? 0), at0.z, aspect, data.size)
        expect(feet.ahead, `${label}: behind lens`).toBeGreaterThan(2)
        expect(head.up - feet.up, `${label}: pufferfish smaller than 40 pt`).toBeGreaterThanOrEqual(MEET_LEAST)
        if (aspect < 1) {
          expect(feet.up, 'phone: behind drag ring').toBeGreaterThan(0.335)
          expect(head.up, 'phone: behind speed line').toBeLessThan(0.68)
        }

        // Fixed lens stays anchored over the sand circle while the pufferfish swims across its spokes.
        const poses: Array<{ x: number; y: number; z: number }> = []
        let held = false
        const hold = linkCameraHold({
          holdArm: () => { held = true }, holdLine: () => { held = true },
          releaseArm: () => { held = false }, get armHeld() { return held },
          holdPose: p => { if (p) poses.push({ x: p.x, y: p.y, z: p.z }) },
        }, () => data.size)
        hold.take({ heading: start.heading, pose, animal: at0 }, 0)
        hold.step(0.1, 1, pos.x, pos.z, false, { x: at0.x + 1.4, y: at0.y + 0.3, z: at0.z - 1.2 })
        expect(poses.at(-1)!.x, `${label}: fixed lens drifted x`).toBeCloseTo(pose.x, 3)
        expect(poses.at(-1)!.z, `${label}: fixed lens drifted z`).toBeCloseTo(pose.z, 3)

        // The ~2 m sand mandala center is clearly visible inside the picture at t = 0 s and t = 6 s.
        const hub = meetThrough(pose, nest.x, nest.y, nest.z, aspect, data.size)
        expect(hub.ahead, `${label}: sand circle behind lens`).toBeGreaterThan(1.5)
        expect(hub.at, `${label}: sand circle off left edge`).toBeGreaterThan(0.05)
        expect(hub.at, `${label}: sand circle off right edge`).toBeLessThan(0.95)
        expect(hub.up, `${label}: sand circle off bottom`).toBeGreaterThan(0.05)
        expect(hub.up, `${label}: sand circle off top`).toBeLessThan(0.95)

        // Vehicle parks cleanly outside the 2 m sculpted sand mandala (hub + 1 m rim + 2.6 m hull)
        // and stays out of the underwater lens picture at both t = 0 s and t = 6 s.
        expect(wrapDistance(pos.x, pos.z, nest.x, nest.z, data.size), `${label}: vehicle overlaps mandala`).toBeGreaterThan(5.0)
        for (const dt of [0, 6]) {
          const at = ask(T + MEET_LATER + dt, who)!
          expect(wrapDistance(pos.x, pos.z, at.x, at.z, data.size), `${label} t=${dt}s: too close to pufferfish`).toBeGreaterThan(5.0)
          expect(wrapDistance(pos.x, pos.z, at.x, at.z, data.size), `${label} t=${dt}s: outside company range`).toBeLessThan(11.0)
        }
        const car = meetThrough(pose, pos.x, pos.y + 1, pos.z, aspect, data.size)
        expect(car.ahead > 0.1 && car.at > 0 && car.at < 1, `${label}: vehicle blocks pufferfish picture`).toBe(false)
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
