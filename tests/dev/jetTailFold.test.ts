import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { MK2_FITTINGS, SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { boomSkin, readFins, readShippedTail, TAILLESS_JET, TAIL_SCHEMES, TailRig } from '../../src/dev/vehicleLab/jetTail/rig'

/**
 * The vehicle lab's tail fold study (issue #287) rebuilds the shipped ring from the shipped
 * design's own numbers. These hold what the study promises: unfolded it is the shipped tail,
 * and fully folded nothing of the ring is left on show but what a scheme means to keep.
 */
describe('jet tail fold study', () => {
  const DETAIL = .6
  const CORNERS = ['tail-nu-R', 'tail-nu-L', 'tail-nl-R', 'tail-nl-L']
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

  it('every scheme stays finite all the way and stows the ring at 100 %', () => {
    const { rig } = study()
    for (let scheme = 1; scheme < TAIL_SCHEMES.length; scheme++) {
      for (let i = 1; i <= 200; i++) {
        rig.pose(scheme, i / 200)
        expect(rig.matrices().every(Number.isFinite), `${TAIL_SCHEMES[scheme].id} at ${i / 2} %`).toBe(true)
      }
      // Scheme 1 keeps its four corner nodes on the fin tips; the others stow everything.
      expect(rig.shownNames(), TAIL_SCHEMES[scheme].id).toEqual(scheme === 1 ? CORNERS : [])
    }
  })

  it('scheme 1 never moves the four corner nodes, and keeps the top and bottom nodes whole', () => {
    const { rig } = study(), part = (name: string) => rig.object.getObjectByName(name)!
    const identity = new THREE.Matrix4().elements
    // Another scheme first, so a pose it left behind would show.
    rig.pose(2, .8)
    for (let i = 1; i <= 100; i++) {
      rig.pose(1, i / 100)
      for (const name of CORNERS) {
        expect(part(name).visible, `${name} at ${i} %`).toBe(true)
        part(name).matrix.elements.forEach((v, k) => expect(v).toBeCloseTo(identity[k], 9))
      }
      // The two halves of each of those nodes travel as one.
      for (const node of ['tail-nt', 'tail-nb']) expect(part(`${node}-R`).matrix.elements).toEqual(part(`${node}-L`).matrix.elements)
    }
    // Half way: the top node has gone left and down, the bottom one right and up (+x is the jet's right).
    rig.pose(1, .4)
    const top = part('tail-nt-R').matrix.elements, bottom = part('tail-nb-R').matrix.elements
    expect(top[12]).toBeLessThan(-.1); expect(top[13]).toBeLessThan(-.05)
    expect(bottom[12]).toBeGreaterThan(.1); expect(bottom[13]).toBeGreaterThan(.05)
  })

  it('scheme 1 slides each side column whole: the right one up into its upper corner, the left one down', () => {
    const { rig } = study(), part = (name: string) => rig.object.getObjectByName(name)!
    const spec = readShippedTail(), top = spec.flank.b[1], foot = spec.flank.a[1]
    const span = (name: string) => { const box = bounds(part(name)); return [box.min.y, box.max.y] }
    for (const fold of [.4, .5, .6, .7, .8]) {
      rig.pose(1, fold)
      // Right column: its two halves still meet, its foot has left the lower corner and its head stops at the upper one.
      const [lowR, midR] = span('tail-fl1-R'), headR = part('tail-fl2-R').visible ? span('tail-fl2-R') : [midR, midR]
      expect(headR[0]).toBeCloseTo(midR, 4)
      expect(lowR).toBeGreaterThan(foot + .02)
      expect(headR[1]).toBeLessThanOrEqual(top + 1e-4)
      // Left column: the mirror of that, downward.
      const [midL, highL] = span('tail-fl2-L'), footL = part('tail-fl1-L').visible ? span('tail-fl1-L') : [midL, midL]
      expect(footL[1]).toBeCloseTo(midL, 4)
      expect(highL).toBeLessThan(top - .02)
      expect(footL[0]).toBeGreaterThanOrEqual(foot - 1e-4)
    }
  })

  it('the fins start on the booms\u2019 skin, clear of the boom thrusters\u2019 throats', () => {
    const { fins, boom } = readFins(), nozzle = MK2_FITTINGS.nozzles[1]
    for (const [root] of fins) {
      // Along the whole chord the root is on or under the skin, so no gap shows...
      for (let i = 0; i <= 10; i++) expect(boomSkin(boom, root[0], root[1], root[2] + root[3] * i / 10)).toBeLessThanOrEqual(1)
      // ...and it stays outside the nozzle's lip radius, so nothing stands in the open throat.
      expect(Math.hypot(root[0] - boom.x, root[1] - nozzle.y)).toBeGreaterThanOrEqual(nozzle.r)
    }
  })
})
