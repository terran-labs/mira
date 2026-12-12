/**
 * Issue 507: parked with the buggy's canopy half under water, the whole canopy snapped between its
 * crisp above-water look and its refracted underwater look, because it was sorted across the water
 * as one mesh by its centre (AcrossSurface.visit).
 *
 * Bugs these catch:
 * - A see-through vehicle part is still flipped across the water whole while it is split per pixel.
 * - The beyond-water half wears a different material from the part (a second material, a second
 *   pipeline, or a stale tier's material after a shading change).
 * - A part's split stops when the showroom re-dresses it at another tier.
 * - Clear of the water the part costs a second draw.
 * - Anything is created after the model is dressed (a clone per tier change or per frame).
 * - A part that cannot split (its tier wears a plain material) is left unsorted: it must fall back
 *   to the whole-mesh sort.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { RideVehicleLook } from '../../src/vehicles/effects/rideVisibility'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { AcrossSurface, BELOW_WATER_SHIFT } from '../../src/world/water/acrossSurface'
import { attachFollowingWaterHalf, beyondSurface, isWaterHalfMaterial, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves, weighWaterHalf } from '../../src/world/water/sideOfSurface'

afterEach(() => { params.set(vehicleShading.def.id, 3); resetWaterSplitSurface() })

const std = (name: string, extra: Partial<Pick<T.MeshStandardMaterial, 'transparent' | 'opacity' | 'depthWrite' | 'side'>> = {}) => { const m = new T.MeshStandardMaterial({ color: 0x336699 }); Object.assign(m, extra); m.name = name; return m }
/** A vehicle with a body, a canopy (role canopy, opaque source as the buggy's is) and a see-through hovercraft-style dome. */
function vehicle() {
  const owner = new T.Group(), root = new T.Group(); owner.add(root)
  owner.userData.vehicleColors = { accent: new T.Color(0x00ffcc) }
  const body = new T.Mesh(new T.BoxGeometry(2, 1, 4), setRole(std('Body'), 'paint'))
  const canopy = new T.Mesh(new T.SphereGeometry(0.8), setRole(std('Cockpit'), 'canopy'))
  canopy.position.y = 0.9
  const dome = new T.Mesh(new T.SphereGeometry(0.6), setRole(std('Dome', { transparent: true, opacity: 0.18, depthWrite: false, side: T.DoubleSide }), 'canopy'))
  dome.position.set(0, 0.9, 1.4)
  root.add(body, canopy, dome)
  return { owner, root, body, canopy, dome }
}
const beyondOf = (mesh: T.Mesh) => mesh.children.find(c => c.userData.waterFarHalf) as T.Mesh | undefined
let meshCount = 0
const countMeshes = (o: T.Object3D) => { meshCount = 0; o.traverse(c => { if ((c as T.Mesh).isMesh) meshCount++ }); return meshCount }

describe('vehicle canopies split at the waterline per pixel', () => {
  it('draws a straddling canopy as two halves of one material, at every shading tier, never flipped whole', () => {
    setWaterSplitSurface(true, 0, false)
    params.set(vehicleShading.def.id, 3)
    const v = vehicle()
    const dispose = applyShowroom(v.root, () => {})
    try {
      const meshes = countMeshes(v.owner)
      for (const tier of [3, 2, 1, 0, 2]) {
        params.set(vehicleShading.def.id, tier)
        for (const part of [v.canopy, v.dome]) {
          const beyond = beyondOf(part)!
          expect(beyond, `tier ${tier}`).toBeTruthy()
          // The beyond half wears the part's own material, whatever the tier: no second material.
          expect(beyond.material).toBe(part.material)
          expect(isWaterHalfMaterial(part.material as T.Material), `tier ${tier} ${(part.material as T.Material).name}`).toBe(true)
          expect(beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
          expect(part.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
          // The whole-mesh sort leaves it alone: a canopy with its centre under the surface keeps its order.
          const across = new AcrossSurface(), before = part.renderOrder
          across.begin(false, () => 2)
          v.owner.updateMatrixWorld(true)
          v.root.traverseVisible(across.visit)
          expect(part.renderOrder).toBe(before)
        }
        // Nothing is created by a tier change.
        expect(countMeshes(v.owner)).toBe(meshes)
      }
    } finally { dispose() }
    // Disposed: the clones are gone and the parts are sorted as whole meshes again.
    expect(beyondOf(v.canopy)).toBeUndefined()
    expect(v.canopy.userData.splitAcrossWater).toBeUndefined()
  })

  it('keeps both halves of a faded ride canopy across shading changes without weighting it twice', () => {
    setWaterSplitSurface(true, 0, false)
    const v = vehicle(), ride = new RideVehicleLook()
    const dispose = applyShowroom(v.root, () => {})
    const canopy: T.Mesh = v.canopy, beyond = beyondOf(canopy)!
    v.owner.position.y = 0.2 - canopy.position.y
    v.owner.updateMatrixWorld(true)
    ride.select({ object: v.owner, colors: { body: 0x336699, accent: 0x00ffcc } })
    try {
      for (const tier of [2, 0, 2]) {
        params.set(vehicleShading.def.id, tier)
        const original = canopy.material as T.NodeMaterial
        ride.apply(75)
        syncWaterHalves(1.5)
        expect(beyond.visible).toBe(true)
        expect(beyond.material).toBe(canopy.material)
        expect(canopy.material).not.toBe(original)
        expect((canopy.material as T.NodeMaterial).outputNode).toBe(original.outputNode)
        expect(isWaterHalfMaterial(v.body.material)).toBe(false)
        const across = new AcrossSurface()
        across.begin(true, () => 0)
        syncWaterHalves(-1.5)
        v.owner.traverseVisible(across.visit)
        expect(beyond.visible).toBe(true)
        expect(beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
        expect(canopy.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
        ride.restore()
        expect(canopy.material).toBe(original)
      }
    } finally { ride.dispose(); dispose() }
  })

  it('costs one draw clear of the water and two only near it', () => {
    setWaterSplitSurface(true, 0, false)
    const v = vehicle()
    const dispose = applyShowroom(v.root, () => {})
    try {
      const beyond = beyondOf(v.canopy)!
      v.owner.position.y = 40; v.owner.updateMatrixWorld(true)
      syncWaterHalves(45)
      expect(beyond.visible).toBe(false)
      v.owner.position.y = -0.4; v.owner.updateMatrixWorld(true)
      syncWaterHalves(1.5)
      expect(beyond.visible).toBe(true)
    } finally { dispose() }
  })

  it('splits per pixel: the two halves\' weights add to one through the surface band, for either camera side', () => {
    for (const camBelow of [0, 1]) for (let y = -0.3; y <= 0.3; y += 0.01) {
      const far = beyondSurface(y, 0, camBelow)
      expect(far + (1 - far)).toBeCloseTo(1, 12)
      expect(far).toBeGreaterThanOrEqual(0); expect(far).toBeLessThanOrEqual(1)
    }
    // Not a switch: inside the band both halves draw part of the canopy.
    expect(beyondSurface(0, 0, 0)).toBeGreaterThan(0.2); expect(beyondSurface(0, 0, 0)).toBeLessThan(0.8)
  })

  it('falls back to the whole-mesh sort while the part wears a material without the half weight', () => {
    setWaterSplitSurface(true, 0, false)
    const part: T.Mesh = new T.Mesh(new T.SphereGeometry(0.5), new T.MeshStandardMaterial({ transparent: true }))
    const root = new T.Group(); root.add(part)
    const detach = attachFollowingWaterHalf(part, 1)
    try {
      const beyond = beyondOf(part)!
      expect(beyond.visible).toBe(false)
      expect(part.userData.splitAcrossWater).toBe(false)
      const across = new AcrossSurface()
      across.begin(false, () => 2)
      root.updateMatrixWorld(true)
      root.traverseVisible(across.visit)
      expect(part.renderOrder).toBe(-BELOW_WATER_SHIFT)
      // Now dressed in a weighted node material: split, and its own order back.
      part.material = weighWaterHalf(new T.MeshBasicNodeMaterial({ transparent: true }))
      expect(part.userData.splitAcrossWater).toBe(true)
      expect(part.renderOrder).toBe(0)
      expect(beyond.material).toBe(part.material)
    } finally { detach() }
  })
})
