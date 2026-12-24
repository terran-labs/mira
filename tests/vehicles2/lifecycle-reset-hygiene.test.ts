import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Tank } from '../../src/vehicles/Tank'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import type { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import type { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

describe('fleet-wide vehicle and effects lifecycle reset hygiene', () => {
  it('clears Buggy and Vehicle liquidState, inLiquid, wheelEffects, and motor state across park, teleport, and world reset', () => {
    const h = harness()
    h.terrain.liquidKindAt = () => 'lava'
    h.terrain.liquidHeightAt = () => 4
    const buggy = new MiraBuggy(h.game, h.terrain, new THREE.Vector3(0, 3.2, 0))
    buggy.isLocal = false
    buggy.input.y = 1
    h.step(buggy, 20)
    expect(buggy.liquidState.heat).toBe(1)
    expect(buggy.liquidState.lavaDepth).toBeGreaterThan(0)
    expect(buggy.inLiquid).toBe(true)

    // Teleport clears immersion/inLiquid/wheelEffects while preserving heat for natural cooling.
    buggy.teleport(new THREE.Vector3(0, 10, 0), 0)
    expect(buggy.liquidState.lavaDepth).toBe(0)
    expect(buggy.liquidState.stuck).toBe(false)
    expect(buggy.liquidState.hullWet).toBe(0)
    expect(buggy.inLiquid).toBe(false)
    expect(buggy.liquidState.heat).toBe(1)
    expect(buggy.getWheelEffects().every(e => !e.grounded && e.slip === 0)).toBe(true)

    // Park (swap away) cools lava heat and clears transient state immediately.
    buggy.body.setTranslation({ x: 0, y: 3.2, z: 0 }, true)
    h.step(buggy, 10)
    expect(buggy.liquidState.heat).toBe(1)
    buggy.setParked(true)
    expect(buggy.liquidState.heat).toBe(0)
    expect(buggy.liquidState.lavaDepth).toBe(0)
    expect(buggy.liquidState.stuck).toBe(false)
    expect(buggy.inLiquid).toBe(false)
    expect(buggy.motorSpeed).toBe(0)
    expect(buggy.wingsOpen).toBe(false)
    buggy.setParked(false)

    // World reset clears everything including heat and hull wet columns.
    buggy.body.setTranslation({ x: 0, y: 3.2, z: 0 }, true)
    h.step(buggy, 10)
    buggy.resetForWorld()
    expect(buggy.liquidState.heat).toBe(0)
    expect(buggy.liquidState.hull.mean).toBe(0)
    expect(buggy.inLiquid).toBe(false)
    buggy.dispose()
    h.world.free()
  })

  it('clears Hovercraft submarine wingsOpen and padForces when parked on vehicle swap', () => {
    const h = harness()
    h.terrain.liquidKindAt = () => 'water'
    h.terrain.liquidHeightAt = () => 10
    const hover = new Hovercraft(h.game, h.terrain, new THREE.Vector3(0, 8, 0))
    hover.isLocal = false
    h.step(hover, 1)
    hover.input.special = true
    h.step(hover, 10)
    expect(hover.wingsOpen).toBe(true)

    hover.setParked(true)
    expect(hover.wingsOpen).toBe(false)
    expect(hover.padForces.every(f => f === 0)).toBe(true)
    expect(hover.liquidState.lavaDepth).toBe(0)
    hover.dispose()
    h.world.free()
  })

  it('clears Tank motor speeds, bellyUp, and pod state across park, teleport, and world reset', () => {
    const h = harness()
    const tank = new Tank(h.game, h.terrain, new THREE.Vector3(0, 1.2, 0))
    tank.isLocal = false
    tank.input.y = 1
    h.step(tank, 30)
    expect(tank.wheelsGrounded).toBeGreaterThan(0)

    tank.setParked(true)
    expect(tank.wheelsGrounded).toBe(0)
    expect(tank.getWaterWheels().every(w => w.rimSpeed === 0)).toBe(true)
    expect(tank.podLift.every(v => v === 0)).toBe(true)
    tank.setParked(false)

    h.step(tank, 30)
    tank.resetForWorld()
    expect(tank.wheelsGrounded).toBe(0)
    expect(tank.getWaterWheels().every(w => w.rimSpeed === 0)).toBe(true)
    tank.dispose()
    h.world.free()
  })

  it('breaks VehicleEffects tyre marks on short portal transits (< 6 m) via teleportSeq and suppresses fake landing puffs after teleport', () => {
    const systems: System[] = []
    const camera = new THREE.PerspectiveCamera()
    const game = {
      scene: new THREE.Scene(),
      camera,
      renderer: { toneMappingExposure: 1 },
      add(s: System) { systems.push(s); return s },
      remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
    } as unknown as Game
    const terrain = {
      size: 400,
      heightAt: () => 0,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    } as unknown as Terrain

    // 1. Short 3.5 m portal jump on a fast wheeled vehicle must reset marks via teleportSeq instead of stretching.
    const obj = new THREE.Group()
    let x = 0, vx = 0, vy = 0
    const contacts = [[-1, -1.3], [1, -1.3], [-1, 1.3], [1, 1.3]].map(() => ({
      grounded: true, point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0), slip: 4,
    }))
    const offsets = [[-1.1, -1.3], [1.1, -1.3], [-1.1, 1.3], [1.1, 1.3]]
    const v = {
      kind: 'hovercraft',
      object: obj,
      body: { linvel: () => ({ x: vx, y: vy, z: 0 }) },
      input: { x: 0, y: 1, z: 0, brakes: false, special: false },
      colors: { accent: '#40c0ff' },
      wheelsGrounded: 0,
      wingsOpen: false,
      landedThisStep: false,
      landingImpact: 0,
      teleportSeq: 0,
      getWheelEffects() {
        contacts.forEach((c, i) => c.point.set(obj.position.x + offsets[i][0], 0, obj.position.z + offsets[i][1]))
        return contacts
      },
    }
    const detach = attachVehicleEffects(game, terrain, v as unknown as Vehicle, { local: false })
    const world = systems[0] as unknown as { marks: RibbonBatch; dust: ParticleBatch; update(dt: number): void }

    // Falling fast while airborne -> teleport onto dry ground -> must NOT emit fake landing dust puff!
    vx = 0; vy = -25
    obj.position.set(0, 12, 0)
    world.update(0.05)
    const dustBeforeTeleport = world.dust.emitted
    v.teleportSeq++
    vy = 0
    v.wheelsGrounded = 4
    obj.position.set(0, 0.5, 0)
    world.update(0.05)
    expect(world.dust.emitted).toBe(dustBeforeTeleport)

    // Lay a tyre mark, then perform a short 3.5 m portal transit (below isEffectDiscontinuity's 6 m floor).
    vx = 10
    x = 0
    obj.position.set(x, 0.5, 0)
    world.update(0.05)
    x = 1.5
    obj.position.set(x, 0.5, 0)
    world.update(0.05)
    const marksBeforePortal = world.marks.used
    expect(marksBeforePortal).toBeGreaterThan(0)
    v.teleportSeq++
    x = 5.0 // 3.5 m jump (< 6 m)
    obj.position.set(x, 0.5, 0)
    world.update(0.05)
    // Mark restarted cleanly at the new portal exit without bridging a quad across the 3.5 m gap.
    expect(world.marks.used).toBe(marksBeforePortal)
    detach()
  })
})
