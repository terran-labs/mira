import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING, LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { readShippedHover } from '../../src/dev/vehicleLab/hoverSub/body'
import { visibleBounds } from '../../src/dev/vehicleLab/logic'
import { HoverSubRig, SUB_SCHEMES } from '../../src/dev/vehicleLab/hoverSub/rig'

/**
 * The vehicle lab's hover to submarine study (issue #295) takes the shipped hovercraft apart
 * and moves the pieces. These hold what the study promises: at 0 % it is the shipped craft with
 * nothing added, every scheme poses to a finite place all the way, and what a scheme adds is
 * attached to the hull, not hanging beside it.
 */
describe('hover to submarine study', () => {
  const rig = new HoverSubRig(readShippedHover(), LOWWING.paint, LOWWING.accent)
  // What is on show: a fitting that is stowed is not drawn, and does not count.
  const bounds = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return visibleBounds(o).clone() }
  const schemes = SUB_SCHEMES.map((s, i) => [s.id, i] as const)

  it('has the stock craft and four schemes', () => {
    expect(SUB_SCHEMES.map(s => s.id)).toEqual(['stock', 'manta', 'nautilus', 'torpedo', 'cuttlefish'])
  })

  it.each(schemes)('%s at 0 %% fills the space the shipped hovercraft does and adds nothing', (_id, scheme) => {
    const shipped = bounds(new HoverBody(LOWWING_SPEC, 0).object)
    rig.pose(scheme, 0)
    const box = bounds(rig.object)
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(box.min[axis]).toBeCloseTo(shipped.min[axis], 4)
      expect(box.max[axis]).toBeCloseTo(shipped.max[axis], 4)
    }
    expect(rig.shown()).toBe(0)
  })

  it.each(schemes.slice(1))('%s stays finite from 0 to 100 %% and keeps every fitting attached', (id, scheme) => {
    for (let i = 0; i <= 100; i++) {
      rig.pose(scheme, i / 100, i * .1)
      rig.spin(.016, .5)
      expect(rig.matrices().every(Number.isFinite), `${id} at ${i} %`).toBe(true)
      const box = bounds(rig.object)
      expect([...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite), `${id} bounds at ${i} %`).toBe(true)
    }
    // A scheme that shows nothing new at 100 % is not a scheme; one whose fitting hangs in the air is a stray part.
    expect(rig.shown(), id).toBeGreaterThanOrEqual(4)
    expect(rig.floating(), id).toEqual([])
  })

  it('stock ignores the morph', () => {
    rig.pose(0, 0)
    const rest = rig.matrices()
    rig.pose(0, 1, 12)
    expect(rig.matrices()).toEqual(rest)
    expect(rig.shown()).toBe(0)
  })

  it.each(schemes.slice(1))('%s returns to the shipped craft after a full morph', (_id, scheme) => {
    rig.pose(0, 0)
    const rest = bounds(rig.object)
    rig.pose(scheme, 1, 7)
    rig.pose(scheme, 0, 9)
    const box = bounds(rig.object)
    expect(box.min.toArray()).toEqual(rest.min.toArray())
    expect(box.max.toArray()).toEqual(rest.max.toArray())
    expect(rig.shown()).toBe(0)
  })
})
