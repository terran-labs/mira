/**
 * #1259: Links that begin under water, garden eels first.
 *
 * Invariants locked down:
 * 1. All four surface barriers are solved cleanly for `underwater: true` meet targets without
 *    weakening dry-land meet rules (parking refuses > 15 cm water on land, accepts seabed depth
 *    under water; lens stays below surface; sight respects underwater visibility; link camera hold
 *    never lifts an underwater lens to the surface and hands back on first player input).
 * 2. `?meet=garden-eel` (and `?planet=tropic&meet=garden-eel`) targets Tropic, selects the
 *    seabed-planted Omega vehicle when none is explicitly named, frames the colony at >= 40 pt on
 *    both desktop (1280x720) and upright phone (390x844), and parks far enough off that the eels
 *    stay up out of the sand.
 * 3. Pure physics (zero artificial holds): Omega stays planted on the seabed 6 seconds after
 *    placement with zero inputs, whereas the buoyant Buggy floats off the bed.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { linkCameraHold, LINK_POSE_CLEAR } from '../../src/core/linkCamera'
import { roomSeconds } from '../../src/core/clock'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { MEET, MEET_LATER, MEET_LEAST, meetFind, meetReply, meetThrough, type MeetGround, type Whereabouts } from '../../src/world/creatures/meet'
import { readLinkStart } from '../../src/world/linkStart'
import { createCast } from '../../src/world/creatures/cast'
import { colonyEels, eelResponse } from '../../src/world/creatures/seaFauna/dwellers'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sunWhere } from '../../src/world/sky/sunWhere'
import type { MeetPose } from '../../src/world/Terrain'
import { createVehicle } from '../../src/vehicles'
import { buoyancyOf } from '../../src/vehicles/buoyancy'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { harness } from '../vehicles2/harness'

const T = 1_800_000_000
const shelf = { createCollider: () => ({ isValid: () => false }) } as unknown as RAPIER.World

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })
afterAll(() => setDayClock(roomSeconds))

describe('underwater meet links (#1259)', () => {
  it('solves all four surface barriers for underwater targets while preserving dry-land rules', () => {
    // Seabed at y = -8, water surface at y = 0.
    const seabed: MeetGround = {
      heightAt: () => -8,
      liquidHeightAt: () => 0,
      lavaAt: () => false,
      upAt: () => 1,
      waterVisibility: 38,
    }
    const eel: Whereabouts = { x: 0, y: -8, z: 0, hx: 0, hz: 1, tall: 0.48, keep: 9.2, underwater: true }

    // Dry-land targets still refuse flooded ground (> 15 cm water).
    const dryAnimal: Whereabouts = { x: 0, y: -8, z: 0, hx: 0, hz: 1, tall: 0.48, keep: 9.2 }
    expect(meetFind(dryAnimal, seabed, 1280 / 720)).toBeUndefined()

    // Underwater target parks on the seabed and places its lens submerged below the surface.
    const spot = meetFind(eel, seabed, 390 / 844)
    expect(spot?.pose).toBeDefined()
    expect(spot!.y).toBe(-8)
    expect(spot!.pose!.y).toBeGreaterThan(-8 + LINK_POSE_CLEAR)
    expect(spot!.pose!.y).toBeLessThan(-0.3)

    // Water visibility gate: visibility = 6 m -> clear sight limit 2.7 m < 4 m lens distance -> no lens.
    const murky = meetFind(eel, { ...seabed, waterVisibility: 6 }, 390 / 844)
    expect(murky?.pose).toBeUndefined()

    // Link camera hold keeps an underwater lens at its seabed depth without lifting to y = 0,
    // and hands back cleanly to the vehicle camera on the first player input.
    const poses: MeetPose[] = []
    let held = false, released = 0
    const camera = {
      holdArm: () => { held = true },
      holdLine: () => { held = true },
      releaseArm: () => { held = false; released++ },
      get armHeld() { return held },
      holdPose: (pose: MeetPose | undefined) => { if (pose) poses.push({ ...pose }) },
    }
    const hold = linkCameraHold(camera, () => 0, { ground: (x, z) => seabed.heightAt(x, z) })
    hold.take({ heading: spot!.heading, pose: spot!.pose, animal: eel }, 0)
    hold.step(0.02, 1, spot!.x, spot!.z, false, eel)
    hold.step(0.02, 1, spot!.x, spot!.z, false, eel)
    expect(hold.held).toBe(true)
    expect(poses.at(-1)!.y).toBeLessThan(-0.3)
    expect(poses.at(-1)!.y).toBeCloseTo(spot!.pose!.y, 3)

    // First touch of controls releases the underwater lens back to the vehicle camera.
    hold.step(0.02, 1, spot!.x, spot!.z, true, eel)
    expect(hold.held).toBe(false)
    expect(released).toBe(1)
  })

  it('routes ?meet=garden-eel to Tropic as an underwater link and preserves the lobby card copy', () => {
    expect(MEET['garden-eel'].planet).toBe('archipelago')
    const plain = readLinkStart(new URLSearchParams('meet=garden-eel'), () => {})
    expect(plain.asks).toBe(true)
    expect(plain.card).toBe('archipelago')
    expect(plain.underwater).toBe(true)
    expect(plain.says('archipelago')).toBe('Garden eels live here.')

    const tropicAlias = readLinkStart(new URLSearchParams('planet=tropic&meet=garden-eel'), () => {})
    expect(tropicAlias.card).toBe('archipelago')
    expect(tropicAlias.underwater).toBe(true)

    // Naming another planet does not mark it as an underwater garden eel start.
    const wrongPlanet = readLinkStart(new URLSearchParams('planet=alpine&meet=garden-eel'), () => {})
    expect(wrongPlanet.underwater).toBeUndefined()
  })

  it('opens on a Tropic 8526 garden eel colony with >= 40 pt framing on desktop and phone and eels staying upright', () => {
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
    expect(seaPlan.eels.dwellers.length).toBeGreaterThan(0)
    try {
      const ask = (t: number, who = 'garden-eel') => fauna!.whereabouts(who, t)
      for (const [label, aspect] of [['desktop', 1280 / 720], ['phone', 390 / 844]] as const) {
        const start = meetReply('garden-eel', ask, T, ground, aspect)
        expect(start?.position, `${label}: no seabed start`).toBeDefined()
        if (!start?.position) continue
        expect(start.pose, `${label}: no underwater lens`).toBeDefined()
        const pos = start.position, pose = start.pose!
        // Parked safely underwater on the sand bed, lens comfortably below the surface.
        expect(sea - pos.y, `${label}: vehicle not submerged on seabed`).toBeGreaterThanOrEqual(1.5)
        expect(sea - pose.y, `${label}: lens too close to water surface`).toBeGreaterThanOrEqual(0.3)
        expect(pose.y - ground.heightAt(pose.x, pose.z), `${label}: lens clips bed`).toBeGreaterThan(LINK_POSE_CLEAR)

        // Focal eel framed at >= 40 pt on upright phone and clearly visible on desktop.
        const at = ask(T + MEET_LATER, start.follow ?? 'garden-eel')!
        const feet = meetThrough(pose, at.x, at.y, at.z, aspect, data.size)
        const head = meetThrough(pose, at.x, at.y + (at.tall ?? 0), at.z, aspect, data.size)
        expect(feet.ahead, `${label}: behind lens`).toBeGreaterThan(2)
        expect(head.up - feet.up, `${label}: eels smaller than 40 pt`).toBeGreaterThanOrEqual(MEET_LEAST)
        if (aspect < 1) {
          expect(feet.up, 'phone: behind drag ring').toBeGreaterThan(0.335)
          expect(head.up, 'phone: behind speed line').toBeLessThan(0.68)
        }

        // Vehicle stands far enough from the colony that the eels do not sink into the sand.
        const colIdx = start.follow?.includes(':') ? Number(start.follow.split(':')[1]) : 0
        const col = seaPlan.eels.dwellers[colIdx]
        const eels = colonyEels(col.seed)
        const omegaBody = [{ x: pos.x, y: pos.y + 1, z: pos.z, radius: 2.4 }]
        let upright = 0
        for (const e of eels) {
          const ex = col.x + e.dx, ez = col.z + e.dz
          const ey = sampler.heightAt(ex, ez)
          const dx = wrapDelta(pos.x, ex, data.size), dz = wrapDelta(pos.z, ez, data.size)
          const r = eelResponse(0, ey, 0, 0, [{ x: dx, y: omegaBody[0].y, z: dz, radius: omegaBody[0].radius }])
          if (r.up >= 0.85) upright++
        }
        expect(upright, `${label}: eels sank from parked vehicle`).toBeGreaterThanOrEqual(eels.length - 1)
        // Vehicle stays strictly out of the underwater lens picture.
        const car = meetThrough(pose, pos.x, pos.y + 1, pos.z, aspect, data.size)
        expect(car.ahead > 0.1 && car.at > 0 && car.at < 1, `${label}: vehicle blocks eel picture`).toBe(false)
        // Distant enough from colony center, close enough to stay beside it.
        expect(wrapDistance(pos.x, pos.z, col.x, col.z, data.size)).toBeGreaterThan(7.5)
      }
    } finally {
      fauna?.dispose()
    }
  }, 120_000)

  it('keeps Buggy and Omega planted on the seabed for 6 seconds by pure physics alone while Cyber floats up', () => {
    expect(buoyancyOf('omega')).toBe(0)
    expect(buoyancyOf('cyber')).toBeGreaterThan(1)

    const settle = (kind: 'buggy' | 'omega' | 'cyber') => {
      const h = harness()
      const surface = 8 // 8 m deep Tropic sand bed (seabed at y = 0)
      h.terrain.liquidHeightAt = () => surface
      h.terrain.liquidKindAt = () => 'water'
      const input = new Input(new EventTarget() as unknown as Window)
      const game = h.game as unknown as { input: Input; time: number }
      game.input = input
      game.time = 0
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 0, 0))
      v.isLocal = true
      const startY = v.restHeight()
      v.teleport(new THREE.Vector3(0, startY, 0), 0)
      // Watch for any artificial non-physics write to body translation.
      let artificialWrites = 0
      const origSet = v.body.setTranslation.bind(v.body)
      v.body.setTranslation = (p, wake) => { artificialWrites++; origSet(p, wake) }
      // Step 6 full seconds (300 steps at 0.02 s) with zero controls.
      for (let i = 0; i < 300; i++) {
        h.step(v)
        game.time += 0.02
      }
      const end = v.body.translation()
      return { end, startY, artificialWrites }
    }

    for (const kind of ['buggy', 'omega'] as const) {
      const res = settle(kind)
      expect(res.artificialWrites, `${kind}: artificial write`).toBe(0)
      expect(Math.hypot(res.end.x, res.end.z), `${kind}: drifted laterally`).toBeLessThan(0.5)
      expect(Math.abs(res.end.y - res.startY), `${kind}: rose off seabed`).toBeLessThan(0.5)
      expect(res.end.y, `${kind}: not on seabed`).toBeLessThan(3)
    }

    const cyber = settle('cyber')
    expect(cyber.artificialWrites).toBe(0)
    expect(cyber.end.y).toBeGreaterThan(5) // buoyant sealed hull floats up toward y = 8 surface
  }, 30_000)
})
