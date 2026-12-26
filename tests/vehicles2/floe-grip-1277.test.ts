/**
 * A slab adrift holds like the ice sheet beside it, and lets go as it tips (#1277, #1019).
 *
 * The owner, 25 December 2026, of the floating ice: "increase it a lot more on the floating ice sheets. It's
 * impossible to stay on them in the buggy right now". And of the slabs: ice "that tilt and players can slide off of".
 *
 * The bugs these catch: a slab that grips like Glacial's land ice beside a sheet that grips like sea ice, because
 * only the fixed sheet answers isSeaIceAt; and a tipped slab that no longer sheds a tyre or a hull.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { surfaceSeaIceFriction, surfaceSeaIceGrip } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { gripAt } from '../../src/vehicles/surfaceGrip'
import { createSeaIceCollider } from '../../src/world/terrain/seaIce'
import { SEA, TOP, leanDeg, reach, scene } from './floe-scene'

beforeAll(initPhysics)

/** The slab under a buggy parked `share` of the way to its rim, with a fixed sheet 200 m off. */
function parked(share: number, seconds: number) {
  const s = scene('buggy', new THREE.Vector3(0, TOP + 1.6, 0))
  s.v.body.setTranslation({ x: reach(s.plan) * share, y: TOP + 1.6, z: 0 }, true)
  Object.assign(s.input.state, { brakes: true })
  s.h.terrain.liquidKindAt = x => x > 200 ? null : 'water'
  s.h.terrain.isSeaIceAt = x => x > 200
  s.step(Math.round(seconds / FIXED_DT))
  /** Grip of a tyre on the slab, `x` metres from its middle. */
  const grip = (x: number): number => gripAt(s.h.terrain, x, 0, s.floes.topAt(x, 0))
  /** Frictions of the slab's own colliders: top, body and the keel that grips nothing. */
  const frictions = (): number[] => {
    const out: number[] = []
    s.h.world.bodies.forEach(b => { if (b.isKinematic()) for (let i = 0; i < b.numColliders(); i++) out.push(b.collider(i).friction()) })
    return out.sort((a, b) => b - a)
  }
  return { s, grip, frictions, sheet: gripAt(s.h.terrain, 300, 0, SEA) }
}

describe('a slab adrift and the ice sheet beside it', () => {
  it('give a tyre and a hull the same hold while the slab is level', () => {
    const { s, grip, frictions, sheet } = parked(0, 3)
    expect(leanDeg(s.floes)).toBeLessThan(1)
    expect(sheet).toBeCloseTo(surfaceSeaIceGrip.value, 6)
    expect(grip(0)).toBeCloseTo(sheet, 6)
    const fixed = createSeaIceCollider(s.h.world, { size: 4096 } as never, 300, 0, SEA)
    expect(frictions()[0]).toBeCloseTo(fixed.friction(), 2)
    expect(frictions()[1]).toBeCloseTo(surfaceSeaIceFriction.value, 2)
    expect(frictions()[2]).toBe(0)
  }, 60_000)

  it('part once it tips: the slab holds less, and the sheet as before', () => {
    const { s, grip, frictions, sheet } = parked(0.8, 3)
    expect(leanDeg(s.floes)).toBeGreaterThan(4)
    expect(grip(0)).toBeLessThan(sheet / 2)
    expect(frictions()[0]).toBeLessThan(surfaceSeaIceFriction.value / 2)
    expect(sheet).toBeCloseTo(surfaceSeaIceGrip.value, 6)
  }, 60_000)
})
