import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { readShippedTail, TAILLESS_JET, TAIL_SCHEMES, TailRig } from '../../src/dev/vehicleLab/jetTail/rig'

/**
 * The vehicle lab's tail fold study (issue #287) rebuilds the shipped ring from the shipped
 * design's own numbers. These hold what the study promises: unfolded it is the shipped tail,
 * and fully folded no part of the ring is left on show.
 */
describe('jet tail fold study', () => {
  const DETAIL = .6
  const study = () => {
    const jet = new NextJet(TAILLESS_JET, DETAIL), rig = new TailRig(readShippedTail(), jet.materials, DETAIL)
    jet.object.add(rig.object)
    return { jet, rig }
  }
  const bounds = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return new THREE.Box3().setFromObject(o, true) }

  it('unfolded, fills exactly the space the shipped jet does', () => {
    const shipped = bounds(new NextJet(SHIPPED_JET, DETAIL).object), { jet, rig } = study()
    for (let scheme = 0; scheme < TAIL_SCHEMES.length; scheme++) {
      rig.pose(scheme, 0)
      const box = bounds(jet.object)
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(box.min[axis]).toBeCloseTo(shipped.min[axis], 5)
        expect(box.max[axis]).toBeCloseTo(shipped.max[axis], 5)
      }
      expect(rig.shown()).toBe(20)
    }
  })

  it('without its ring, the jet is lower and shorter than the shipped one', () => {
    const shipped = bounds(new NextJet(SHIPPED_JET, DETAIL).object), bare = bounds(new NextJet(TAILLESS_JET, DETAIL).object)
    expect(bare.max.y).toBeLessThan(shipped.max.y - .3)
    expect(bare.min.y).toBeGreaterThan(shipped.min.y + .3)
  })

  it('every scheme stays finite all the way and leaves nothing of the ring at 100 %', () => {
    const { rig } = study()
    for (let scheme = 1; scheme < TAIL_SCHEMES.length; scheme++) {
      for (let i = 1; i <= 200; i++) {
        rig.pose(scheme, i / 200)
        expect(rig.matrices().every(Number.isFinite), `${TAIL_SCHEMES[scheme].id} at ${i / 2} %`).toBe(true)
      }
      expect(rig.shown(), TAIL_SCHEMES[scheme].id).toBe(0)
    }
  })
})
