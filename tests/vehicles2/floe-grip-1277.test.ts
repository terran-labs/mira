/** A slab should keep its grip under load even where the water comes up to its rim. */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { surfaceIceSlabFriction, surfaceIceSlabGrip, surfaceSeaIceFriction, surfaceSeaIceGrip } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { gripAt } from '../../src/vehicles/surfaceGrip'
import { floeHold } from '../../src/world/terrain/floes/Floes'
import { createSeaIceCollider } from '../../src/world/terrain/seaIce'
import { SEA, TOP, leanDeg, reach, scene } from './floe-scene'

beforeAll(initPhysics)

/** The slab under a vehicle parked `share` of the way to its rim, with a fixed sheet 200 m off. */
function parked(kind: 'buggy' | 'omega' | 'cyber', share: number) {
  const s = scene(kind, new THREE.Vector3(0, TOP + 1.6, 0))
  s.v.body.setTranslation({ x: reach(s.plan) * share, y: TOP + 1.6, z: 0 }, true)
  Object.assign(s.input.state, { brakes: true })
  s.h.terrain.liquidKindAt = x => x > 200 ? null : 'water'
  s.h.terrain.isSeaIceAt = x => x > 200
  s.step(Math.round(4 / FIXED_DT))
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
  it('keeps full traction through ordinary wave and vehicle tilts', () => {
    for (const degrees of [3, 4, 5, 6]) expect(floeHold(degrees)).toBe(1)
  })

  it('gives the slab more tyre and hull grip than the frozen sea', () => {
    const { s, grip, frictions, sheet } = parked('buggy', 0)
    expect(sheet).toBeCloseTo(surfaceSeaIceGrip.value, 6)
    expect(grip(0)).toBeCloseTo(surfaceIceSlabGrip.value, 6)
    expect(grip(0)).toBeGreaterThan(sheet)
    const fixed = createSeaIceCollider(s.h.world, { resolution: 65, cell: 1 } as never, 300, 0, SEA)
    expect(fixed.friction()).toBeCloseTo(surfaceSeaIceFriction.value, 5)
    expect(frictions()[0]).toBeGreaterThan(fixed.friction())
    expect(frictions()[2]).toBe(0)
  })

  it.each(['buggy', 'omega', 'cyber'] as const)('keeps a braked %s planted on a leaning slab', kind => {
    const { s, grip, frictions } = parked(kind, 0.55)
    const start = s.place()
    s.step(Math.round(6 / FIXED_DT))
    const end = s.place()
    expect(leanDeg(s.floes)).toBeGreaterThan(3)
    expect(s.onFloe()).toBe(true)
    expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeLessThan(1)
    const x = s.v.body.translation().x, top = s.floes.topAt(x, 0)
    expect(s.h.terrain.slabGripAt!(x, top, 0)).toBeCloseTo(1, 6)
    // Put the waterline just under the contact. A dry tyre must still get the full slab value.
    s.h.terrain.liquidHeightAt = () => top - 0.05
    expect(grip(x)).toBeCloseTo(surfaceIceSlabGrip.value, 6)
    for (const friction of frictions().slice(0, 2)) expect(friction).toBeCloseTo(surfaceIceSlabFriction.value, 5)
  }, 60_000)
})
