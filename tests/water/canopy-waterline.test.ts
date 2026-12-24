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
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { AcrossSurface, BELOW_WATER_SHIFT } from '../../src/world/water/acrossSurface'
import { buildWaterLevelMap, clearWaterLevelMap } from '../../src/world/weather/waterLevelMap'
import { localSurfaceAt } from '../../src/world/water/localSurface'
import { COLUMN_SCATTER, groundSeenThroughWater, sightNumbers, waterSight } from '../../src/world/water/sight'
import { attachFollowingWaterHalf, beyondSurface, isWaterHalfMaterial, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves, weighWaterHalf } from '../../src/world/water/sideOfSurface'

afterEach(() => { params.set(vehicleShading.def.id, 3); resetWaterSplitSurface(); clearWaterLevelMap() })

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
  return { owner, root, canopy, dome }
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

  it('splits against the water it is under, not the sea: a lake 48.8 m up seen from the air (#563)', () => {
    // The owner's Mire frame: camera in air at 60 m over a lake at 48.8 m, the buggy on the bed at 43.7 m.
    // Against the sea's plane at 0 both are on the same side and the far half was culled: the canopy drew
    // after the lake, untouched by it. Against the lake the canopy is beyond the surface.
    const inLake = (x: number, z: number) => Math.hypot(x, z) < 60
    buildWaterLevelMap(512, 0, (x, z) => (inLake(x, z) ? 48.8 : 0), (x, z) => (inLake(x, z) ? 43 : 70), 128)
    setWaterSplitSurface(true, 0, true)
    const v = vehicle()
    const dispose = applyShowroom(v.root, () => {})
    try {
      const beyond = beyondOf(v.canopy)!
      v.owner.position.set(0, 43.7, 0); v.owner.updateMatrixWorld(true)
      syncWaterHalves(60.2)
      expect(beyond.visible).toBe(true)
      v.owner.position.set(61, 47, 0); v.owner.updateMatrixWorld(true)
      syncWaterHalves(60.2)
      expect(beyond.visible, 'a dry centre cannot cull a canopy crossing the bank').toBe(true)
      // The same canopy on dry ground high above every water: one draw.
      v.owner.position.set(150, 75, 150); v.owner.updateMatrixWorld(true)
      syncWaterHalves(80)
      expect(beyond.visible).toBe(false)
    } finally { dispose() }
  })

  it('keeps the Mire bed mark below the lake draw and attenuates its contrast through the local column', () => {
    const inLake = (x: number, z: number) => Math.hypot(x, z) < 60
    buildWaterLevelMap(512, 0, (x, z) => inLake(x, z) ? 48.8 : 0, (x, z) => inLake(x, z) ? 43.7 : 70, 128)
    const mark = new RibbonBatch(32, tyreMarkAlpha)
    try {
      const bed = 43.7
      const water = localSurfaceAt(0, 0)
      expect(beyondSurface(bed, water, 0)).toBe(1)
      expect(mark.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
      expect(mark.mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
      const contrast = (surface: number, height: number) => groundSeenThroughWater(
        sightNumbers, 0, 0, waterSight.extinction, Math.max(0, surface - height), waterSight.columnLoss * COLUMN_SCATTER,
      )
      expect(contrast(water, bed)).toBeLessThan(1)
      expect(contrast(localSurfaceAt(100, 100), 70)).toBe(1)
    } finally { mark.dispose() }
  })

  it('retains the split on a fading Ride glass clone without wrapping its water weight again', () => {
    const material = weighWaterHalf(new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false }))
    const part = new T.Mesh(new T.SphereGeometry(0.5), material)
    const root = new T.Group()
    root.add(part)
    setWaterSplitSurface(true, 0, false)
    const detach = attachFollowingWaterHalf(part, 1)
    const ride = new RideVehicleLook()
    try {
      const beyond = beyondOf(part)!
      ride.select({ object: root })
      ride.apply(80)
      syncWaterHalves(0)
      expect(part.material).not.toBe(material)
      expect(isWaterHalfMaterial(part.material)).toBe(true)
      expect(beyond.visible).toBe(true)
      expect(beyond.material).toBe(part.material)
      const output = part.material.outputNode
      expect(output).not.toBe(material.outputNode)
      weighWaterHalf(part.material)
      expect(part.material.outputNode).toBe(output)
      ride.apply(100)
      expect(part.material).toBe(material)
    } finally { ride.dispose(); detach(); part.geometry.dispose(); material.dispose() }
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
