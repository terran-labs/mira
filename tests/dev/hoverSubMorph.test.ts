import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { visibleBounds } from '../../src/dev/vehicleLab/logic'
import { HoverSubRig, SUB_SCHEMES } from '../../src/dev/vehicleLab/hoverSub/rig'

/**
 * The vehicle lab's hover to submarine study (issue #373). The owner, 6 December 2026: nothing
 * may drop through what looks like a solid surface; the pieces have to assemble mechanically.
 * These hold that: through every morph of every variation, no panel, fin, shell or carriage that
 * moves in the open reaches into the hull, every pose is finite, and a morph there and back
 * ends where it began.
 */
describe('hover to submarine study', () => {
  const rig = new HoverSubRig()
  const bounds = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return visibleBounds(o).clone() }
  const schemes = SUB_SCHEMES.map((s, i) => [s.id, i] as const)
  /** A panel's hinge edge bows a few millimetres off its straight hinge line; more than this is a part through the skin. */
  const SKIN = .012

  it('has the five variations, each with its own hull', () => {
    expect(SUB_SCHEMES.map(s => s.id)).toEqual(['argonaut', 'sepia', 'ammonite', 'spirula', 'abalone'])
    expect(new Set(SUB_SCHEMES.map(s => JSON.stringify(s.hull.rows))).size).toBe(5)
  })

  it.each(schemes)('%s stays finite and keeps every moving part out of the hull, from hover to submarine', (id, scheme) => {
    for (let i = 0; i <= 100; i += 2) {
      rig.setHeight(.3 + .75 * i / 100)
      rig.pose(scheme, i / 100, i * .13)
      rig.spin(.016, .5)
      expect(rig.matrices().every(Number.isFinite), `${id} at ${i} %`).toBe(true)
      const box = bounds(rig.object)
      expect([...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite), `${id} bounds at ${i} %`).toBe(true)
      const deepest = rig.clearance()
      expect(deepest.depth, `${id} at ${i} %: ${deepest.part} is ${(deepest.depth * 1000).toFixed(1)} mm inside the hull`).toBeLessThan(SKIN)
    }
  })

  it.each(schemes)('%s returns to its hover shape after a full morph', (_id, scheme) => {
    rig.pose(scheme, 0, 3)
    const rest = rig.matrices()
    rig.pose(scheme, 1, 7)
    expect(rig.matrices()).not.toEqual(rest)
    rig.pose(scheme, 0, 3)
    expect(rig.matrices()).toEqual(rest)
  })
})
