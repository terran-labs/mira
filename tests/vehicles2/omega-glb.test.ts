/** Authored Omega configurations as the game mounts, articulates and releases them. */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { camMode, ChaseCamera } from '../../src/core/ChaseCamera'
import { initPhysics } from '../../src/core/physics'
import { RIDE_HULL_LAYER, RideVehicleLook, rideOverlayState, rideVehicleVisibility } from '../../src/vehicles/effects/rideVisibility'
import { Omega } from '../../src/vehicles/omega/Omega'
import { HINGE_X, HINGE_Z } from '../../src/vehicles/omega/driverDoor'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import {
  DROP_GLASS, SIDE_GLASS_LEAN, SIDE_GLASS_FOOT_Y, glassX, OMEGA_6X6_REAR_SHIFT_Z, OMEGA_GLB_MATERIALS,
  ROOF_BAY_PITCH, ROOF_BAY_Z, omegaGlassPose, omegaRoofCrown, omegaRoofPanelPose,
} from '../../src/vehicles/omega/omegaGlb'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { PALETTE_SLOTS } from '../../src/vehicles/skins/palette'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { harness } from './harness'

beforeAll(initPhysics)

const BASE_NODES = [
  'omega-body', 'omega-shared-front', 'omega-shared-rear', 'omega-drop-glass-side', 'omega-drop-glass-back',
  'omega-roof', 'omega-steering', 'omega-wheel', 'omega-lod1', 'omega-lod2',
]
const DELTA_NODES: Readonly<Record<number, readonly string[]>> = {
  1: ['omega-body', 'omega-wheel', 'omega-lod1', 'omega-lod2'],
  2: ['omega-body', 'omega-lod1', 'omega-lod2'],
  3: ['omega-body', 'omega-lod1', 'omega-lod2'],
}
const BUILDS = OMEGA_BUILDS.map(b => [b.name, b.id] as const)

function triangles(root: THREE.Object3D): number {
  let n = 0
  root.traverse(o => { if (o instanceof THREE.Mesh) n += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 })
  return n
}

function shown(object: THREE.Object3D): boolean {
  for (let part: THREE.Object3D | null = object; part; part = part.parent) {
    if (!part.visible) return false
  }
  return true
}
/** The mean z, in the truck's frame, of every vertex drawn in source material `material`, wherever it was merged to. */
function meanZ(root: THREE.Object3D, material: THREE.Material): number {
  root.updateWorldMatrix(true, true)
  let sum = 0, count = 0
  const v = new THREE.Vector3(), inverse = root.matrixWorld.clone().invert()
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh) || !o.visible) return
    const sources = mergedSurfaces.get(o.material as THREE.Material)
    const index = sources ? sources.indexOf(material as THREE.MeshStandardMaterial) : (o.material === material ? 0 : -1)
    if (index < 0) return
    const p = o.geometry.attributes.position, id = sources ? o.geometry.attributes.surfaceId : null
    for (let i = 0; i < p.count; i++) {
      if (id && Math.round(id.getX(i)) !== index) continue
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).applyMatrix4(inverse)
      sum += v.z; count++
    }
  })
  expect(count).toBeGreaterThan(0)
  return sum / count
}

describe('Omega procedural base and configuration geometry', () => {
  it.each(BUILDS)('%s: every node the game mounts is there, unrotated and unscaled', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const nodes = (delta ?? base).children
    const required = id === 0 ? BASE_NODES : DELTA_NODES[id]
    const names = nodes.map(node => node.name)
    for (const name of required) expect(names, name).toContain(name)
    for (const node of nodes) {
      expect(node.quaternion.toArray(), node.name).toEqual([0, 0, 0, 1])
      expect(node.scale.toArray(), node.name).toEqual([1, 1, 1])
    }
  })

  it.each(BUILDS)('%s: distant levels within budget, every material mapped', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const scene = delta ?? base
    // Bug caught: a distant level exported at full detail, paid for by every far-off truck (PERFORMANCE-STANDARDS).
    expect(triangles(scene.getObjectByName('omega-lod1')!)).toBeLessThanOrEqual(3000)
    expect(triangles(scene.getObjectByName('omega-lod2')!)).toBeLessThanOrEqual(750)
    // Bug caught: a new material name in a re-export silently falls back to black trim (or vanishes from the map).
    const body = new OmegaBody()
    scene.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      const name = (o.material as THREE.Material).name
      expect(OMEGA_GLB_MATERIALS as readonly string[], `unlisted material ${name}`).toContain(name)
      expect(body.glbMaterial(name), `unmapped material ${name}`).toBeDefined()
    })
    body.dispose()
  })
})

describe('Omega sculpted meshes mounted', () => {
  it.each(BUILDS)('%s: opens the actual driver side shell without lifting the roof', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const body = new OmegaBody()
    try {
      body.attachGlb(base, delta)
      const hull = body.object.getObjectByName('omega-body')!
      body.object.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(new THREE.Vector3(-2, .1, -.05), new THREE.Vector3(1, 0, 0), 0, 1.23)
      // The inside pull projects beyond the skin toward Rey's thigh.
      const pull = new THREE.Raycaster(new THREE.Vector3(-.75, .155, -.2), new THREE.Vector3(1, 0, 0), 0, .12)
      const roof = body.sculptedParts!.panels[0]
      const home = roof.position.clone()
      expect(ray.intersectObject(hull, true).length).toBeGreaterThan(0)
      expect(pull.intersectObject(hull, true).length).toBeGreaterThan(0)
      body.setDriverDoor(1)
      expect(roof.position).toEqual(home)
      expect(ray.intersectObject(hull, true)).toHaveLength(0)
      expect(pull.intersectObject(hull, true)).toHaveLength(0)
      // No corner of the reflector should hang in front of the rider.
      const draw = hull.getObjectByName('Merged static surfaces') as THREE.Mesh
      const slot = mergedSurfaces.get(draw.material as THREE.Material)!.indexOf(body.glbMaterial('mirror')!)
      const { position, surfaceId } = draw.geometry.attributes
      const point = new THREE.Vector3(), homePoint = new THREE.Vector3()
      let corners = 0
      for (let i = 0; i < position.count; i++) {
        if (surfaceId.getX(i) !== slot || position.getX(i) >= 0) continue
        draw.getVertexPosition(i, point)
        homePoint.fromBufferAttribute(position, i).applyMatrix4(body.driverDoorMatrix!)
        expect(point.distanceTo(homePoint)).toBeLessThan(1e-5)
        corners++
      }
      expect(corners).toBeGreaterThan(0)
      body.setDriverDoor(0)
      expect(ray.intersectObject(hull, true).length).toBeGreaterThan(0)
    } finally { body.dispose() }
  })

  it.each(BUILDS)('%s: fades the dashboard and footwell with the hull while hiding cabin details', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    const ride = new RideVehicleLook()
    try {
      truck.mountSculpted(base, undefined, delta)
      truck.craft.setRoofOpen(0)
      const body = truck.craft.object.getObjectByName('omega-body')!
      const draws = body.children.filter((o): o is THREE.Mesh =>
        o instanceof THREE.Mesh && !Array.isArray(o.material) && mergedSurfaces.has(o.material))
      expect(draws).toHaveLength(2)
      const hull = draws.find(draw => !draw.userData.rideInterior)!
      const cabin = draws.find(draw => draw.userData.rideInterior)!
      const hullMaterials = mergedSurfaces.get(hull.material as THREE.Material)!
      const cabinMaterials = mergedSurfaces.get(cabin.material as THREE.Material)!
      expect(hullMaterials.length).toBeLessThanOrEqual(PALETTE_SLOTS)

      const fascia = base.getObjectByName('omega-dashboard-fascia')!
      for (const role of ['screen', 'seat', 'bronze', 'trimlight']) {
        const source = fascia.getObjectByName(role) as THREE.Mesh
        const material = truck.craft.glbMaterial(role)!
        const slot = hullMaterials.indexOf(material)
        expect(slot, role).toBeGreaterThanOrEqual(0)
        expect(area(hull.geometry, slot), role).toBeCloseTo(area(source.geometry), 4)
        if (role !== 'screen') expect(cabinMaterials, role).toContain(material)
      }
      expect(cabinMaterials).not.toContain(truck.craft.glbMaterial('screen'))

      // The hull retains the actual tub and inner shell faces in their original tint.
      // The same tint on unrelated cabin fittings still belongs to the hidden draw.
      const tub = base.getObjectByName('omega-cabin-tub')!
      const shell = (delta ?? base).getObjectByName('omega-body')!
      const cabinTint = truck.craft.glbMaterial('cabin')!
      const floorSlot = hullMaterials.indexOf(cabinTint)
      expect(floorSlot).toBeGreaterThanOrEqual(0)
      // Splitting a long face on a jamb adds vertices. Check the actual
      // surface in each material so the inner wall cannot disappear.
      function area(g: THREE.BufferGeometry, slot?: number) {
        const face = new THREE.Triangle()
        let total = 0
        const positions = g.attributes.position
        for (let i = 0; i < (g.index?.count ?? positions.count); i += 3) {
          if (slot !== undefined && g.attributes.surfaceId.getX(i) !== slot) continue
          face.a.fromBufferAttribute(positions, g.index?.getX(i) ?? i)
          face.b.fromBufferAttribute(positions, g.index?.getX(i + 1) ?? i + 1)
          face.c.fromBufferAttribute(positions, g.index?.getX(i + 2) ?? i + 2)
          total += face.getArea()
        }
        return total
      }
      let structuralArea = 0
      for (const root of [tub, shell]) {
        root.traverse(o => {
          if (o instanceof THREE.Mesh && !Array.isArray(o.material) && o.material.name === 'cabin') {
            structuralArea += area(o.geometry)
          }
        })
      }
      expect(structuralArea).toBeGreaterThan(0)
      expect(area(hull.geometry, floorSlot)).toBeCloseTo(structuralArea, 4)
      expect(cabinMaterials).toContain(cabinTint)

      const closedGlass = truck.craft.sculptedParts!.closedGlass!
      const driverMeshes: THREE.Mesh[] = []
      truck.craft.driver.object.traverse(o => { if (o instanceof THREE.Mesh) driverMeshes.push(o) })
      expect(driverMeshes.length).toBeGreaterThan(0)
      const steeringMeshes: THREE.Mesh[] = []
      truck.craft.sculptedParts!.steer.traverse(o => { if (o instanceof THREE.Mesh) steeringMeshes.push(o) })
      expect(steeringMeshes.length).toBeGreaterThan(0)
      const hidden = [cabin, closedGlass, ...driverMeshes, ...steeringMeshes]
      const originalMasks = hidden.map(mesh => mesh.layers.mask)
      ride.select(truck)
      for (const percent of [99, 80]) {
        ride.apply(percent)
        expect(hull.layers.mask).toBe(1 << RIDE_HULL_LAYER)
        for (const mesh of hidden) expect(mesh.layers.mask).toBe(0)
      }
      ride.apply(0)
      expect(hull.layers.mask).toBe(0)
      ride.apply(100)
      expect(hull.layers.mask).toBe(1)
      expect(hidden.map(mesh => mesh.layers.mask)).toEqual(originalMasks)
    } finally {
      ride.dispose()
      truck.dispose()
    }
  })

  it('keeps the Ride fade alive when the sculpted wheels arrive mid-drive', async () => {
    const [base] = await loadOmegaShape(0)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
    const ride = new RideVehicleLook()
    const wheel = truck.gear.meshes[0]
    const original = wheel.material as THREE.Material
    let retired = 0
    original.addEventListener('dispose', () => { retired++ })
    ride.select(truck)
    ride.apply(75)
    expect(wheel.layers.mask).toBe(1 << RIDE_HULL_LAYER)
    expect(wheel.material).toBe(original)
    try {
      truck.mountSculpted(base)
      expect(retired).toBe(1)
      ride.restore()
      ride.apply(75)
      expect(rideOverlayState.active).toBe(true)
      expect(truck.gear.meshes[0].layers.mask).toBe(1 << RIDE_HULL_LAYER)
      expect((truck.gear.meshes[0].material as THREE.Material).transparent).toBe(false)
      ride.restore()
      expect(truck.gear.meshes[0].layers.mask).toBe(1)
    } finally {
      ride.dispose()
      truck.dispose()
    }
  })

  it.each(BUILDS)('%s: keeps a second truck drawn and independently paintable when the first leaves', async (_name, id) => {
    const h = harness()
    const spawn = async () => {
      const [base, delta] = await loadOmegaShape(id)
      const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
      truck.mountSculpted(base, undefined, delta)
      return truck
    }
    const [first, second] = await Promise.all([spawn(), spawn()])
    const bodyDraw = (truck: Omega) => truck.craft.object.getObjectByName('omega-body')!
      .getObjectByName('Merged static surfaces') as THREE.Mesh
    const geometry = bodyDraw(first).geometry
    expect(bodyDraw(second).geometry).toBe(geometry)
    expect(first.craft.glbMaterial('paint')).not.toBe(second.craft.glbMaterial('paint'))
    let disposed = false
    const onDispose = () => { disposed = true }
    geometry.addEventListener('dispose', onDispose)
    first.dispose()
    expect(disposed).toBe(false)
    second.craft.setRoofOpen(1)
    expect(second.craft.sculptedParts!.drop.position.y).toBeCloseTo(-DROP_GLASS)
    second.dispose()
    expect(disposed).toBe(true)
    geometry.removeEventListener('dispose', onDispose)
  })

  it.each(BUILDS)('%s: faces forward, takes the roof off and puts it back, turns its wheel', async (_name, id) => {
    const [baseScene, deltaScene] = await loadOmegaShape(id)
    const h = harness()
    const v = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    v.mountSculpted(baseScene, undefined, deltaScene)
    const craft = v.craft
    expect(craft.sculpted).toBe(true)
    const parts = craft.sculptedParts!

    // Bug caught: the mesh mounted back to front (-Z is forward): headlamps must lead and tail lamps trail.
    // On 6x6 Leviathan, shared rear hardware must shift +OMEGA_6X6_REAR_SHIFT_Z along +Z.
    const head = craft.glbMaterial('head')!, tail = craft.glbMaterial('tail')!
    // The lit faces must stay connected to the truck's lamps as it recedes.
    for (const level of [0, 1, 2] as const) {
      craft.setLevel(level)
      expect(meanZ(craft.object, head)).toBeLessThan(-2)
      expect(meanZ(craft.object, tail)).toBeGreaterThan(OMEGA_BUILDS[id].is6x6 ? 2 + OMEGA_6X6_REAR_SHIFT_Z * 0.8 : 2)
    }
    craft.setLevel(0)

    // Bug caught: the player's colours miss the sculpted body (paint, cladding accent, and trim channel #529).
    v.setColors(0x22aa44, 0xaa2244, 0x334455)
    expect(craft.glbMaterial('paint')!.color.getHex()).toBe(0x22aa44)
    expect(craft.glbMaterial('accent')!.color.getHex()).toBe(0xaa2244)
    expect(craft.glbMaterial('gloss')!.color.getHex()).toBe(0x334455)

    // Bug caught: the roof is not four Sky Panels that move on their own, or opening leaves one overhead, or the
    // door glass sticks up out of the doors; closing does not restore them.
    expect(parts.panels).toHaveLength(4)
    for (const panel of parts.panels) expect(panel.children.length).toBeGreaterThan(0)
    craft.setRoofOpen(0)
    expect(parts.drop.position.y).toBe(0)
    const homes = parts.panels.map(p => p.position.clone())
    // Halfway: the front pair has gone back, the rear pair has not moved yet.
    craft.setRoofOpen(0.45)
    expect(parts.panels[0].position.z).toBeGreaterThan(homes[0].z + 0.5)
    expect(parts.panels[2].position.distanceTo(homes[2])).toBeLessThan(1e-9)
    craft.setRoofOpen(1)
    for (const [i, panel] of parts.panels.entries()) {
      expect(panel.visible).toBe(true)
      // Every panel has gone back past the rear bay, under the solid rear roof.
      expect(panel.position.z).toBeGreaterThan(ROOF_BAY_Z[1] + ROOF_BAY_PITCH / 2)
      expect(panel.position.y).toBeLessThan(homes[i].y + 0.01)
    }
    expect(parts.drop.position.y).toBeCloseTo(-DROP_GLASS, 6)
    expect(parts.glass.left.rotation.z).toBe(0)
    expect(parts.glass.right.rotation.z).toBe(0)
    expect(parts.glass.left.position.x).toBeCloseTo(-SIDE_GLASS_LEAN * DROP_GLASS)
    expect(parts.glass.right.position.x).toBeCloseTo(SIDE_GLASS_LEAN * DROP_GLASS)
    craft.setRoofOpen(0)
    for (const [i, panel] of parts.panels.entries()) {
      expect(panel.position.distanceTo(homes[i])).toBeLessThan(1e-9)
      expect(panel.rotation.x).toBe(0)
    }
    expect(parts.drop.position.y).toBe(0)
    expect(parts.glass.left.rotation.z).toBe(0)

    // Bug caught: a covered warm-up with the roof off draws the panels slid away, not in their closed places.
    craft.setRoofOpen(1)
    let homeInWarm = false
    v.drawCoveredRunningGear(() => { homeInWarm = parts.panels.every((p, i) => p.position.distanceTo(homes[i]) < 1e-9) })
    expect(homeInWarm).toBe(true)
    expect(parts.panels[0].position.z).toBeGreaterThan(homes[0].z + 1)
    craft.setRoofOpen(0)

    // Bug caught: the sculpted steering wheel does not turn with the driver's hands.
    for (let i = 0; i < 30; i++) craft.update(1, 0, 1 / 60)
    const turned = parts.steer.quaternion.angleTo(new THREE.Quaternion())
    expect(turned).toBeGreaterThan(0.05)
    expect(turned).toBeCloseTo(Math.abs(craft.driver.pose.wheel), 5)

    // Bug caught: from the seat the windows block the view out (ChaseCamera hides `hideInRide`), or the body itself is hidden.
    const hidden: THREE.Mesh[] = []
    craft.object.traverse(o => { if (o instanceof THREE.Mesh && o.userData.hideInRide === true) hidden.push(o) })
    expect(hidden.length).toBeGreaterThan(0)
    for (const mesh of hidden) expect(mesh.material).toBe(craft.glbMaterial('glass'))
    expect(craft.driver.object.userData.hideInRide).toBe(true)

    // Bug caught: the road wheels are not the sculpted ones, or a right-hand wheel shows its back face out.
    if (OMEGA_BUILDS[id].gear !== 'tracks') {
      expect(v.gear.meshes.map(m => m.name).some(n => n.includes(':wheel'))).toBe(true)
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3()
      v.gear.set(0, 1, 0, 0, 0, 0, 1, 1); v.gear.set(1, -1, 0, 0, 0, 0, 1, 1)
      v.gear.meshes[0].getMatrixAt(0, m); m.decompose(p, q, s)
      expect(new THREE.Vector3(-1, 0, 0).applyQuaternion(q).x).toBeCloseTo(1, 6)
      v.gear.meshes[0].getMatrixAt(1, m); m.decompose(p, q, s)
      expect(new THREE.Vector3(-1, 0, 0).applyQuaternion(q).x).toBeCloseTo(-1, 6)
      // Bug caught: swapWheelGlb silently no-ops when a sculpted wheel is already mounted.
      if (id === 1) {
        const beforeTris = v.gear.triangles
        v.swapWheelGlb(baseScene)
        expect(v.gear.triangles).toBeLessThan(beforeTris)
      }
    }

    // Bug caught: other players see the box build (or nothing) at distance once the sculpted meshes mount.
    craft.setLevel(1)
    const lod1 = craft.object.getObjectByName(`${craft.object.name}-lod1`)!
    expect(lod1.visible).toBe(true)
    expect(triangles(lod1)).toBeLessThanOrEqual(3000)
    craft.setLevel(0)
    expect(lod1.visible).toBe(false)
    v.dispose()
  })

  it('the Sky Panels are closed at 0, finite for any input, and the front pair always passes under the rear pair', () => {
    // Bug caught: a NaN opening from the network throws a panel to infinity.
    for (const open of [NaN, -1, 0, 0.3, 0.7, 1, 2]) for (let i = 0; i < 4; i++) {
      const pose = omegaRoofPanelPose(i, open)
      expect([pose.dy, pose.dz, pose.tilt].every(Number.isFinite)).toBe(true)
    }
    for (let i = 0; i < 4; i++) expect(omegaRoofPanelPose(i, 0)).toEqual({ dy: 0, dz: 0, tilt: 0 })
    // Bug caught: two panels at the same place at the same height (they would cut through each other), or a
    // panel standing proud of the roof it slides under. A panel's drop below the roof's line where it is now:
    for (const is6x6 of [false, true]) {
      const dropOf = (i: number, t: number) => {
        const p = omegaRoofPanelPose(i, t, is6x6), z0 = ROOF_BAY_Z[i < 2 ? 0 : 1]
        return { z: z0 + p.dz, drop: omegaRoofCrown(z0 + p.dz, is6x6) - omegaRoofCrown(z0, is6x6) - p.dy }
      }
      for (let k = 0; k <= 200; k++) {
        const t = k / 200
        for (const side of [0, 1]) {
          const f = dropOf(side, t), r = dropOf(2 + side, t)
          expect(f.drop).toBeGreaterThanOrEqual(-1e-9)
          expect(r.drop).toBeGreaterThanOrEqual(-1e-9)
          // Overlapping along the body: the front panel is under the rear one by more than a panel's thickness.
          if (Math.abs(f.z - r.z) < ROOF_BAY_PITCH - 0.02 && (f.z > ROOF_BAY_Z[0] + 0.05)) expect(f.drop - r.drop, `t ${t}`).toBeGreaterThan(0.02)
        }
      }
    }
  })

  it('rolls the side panes along their guides over the whole stroke', () => {
    expect(omegaGlassPose(0)).toEqual({ drop: 0, sideDx: 0, rearDz: 0 })
    expect(omegaGlassPose(1).drop).toBeCloseTo(DROP_GLASS, 9)
    let last = -1
    for (let k = 0; k <= 100; k++) {
      const pose = omegaGlassPose(k / 100)
      expect(pose.drop).toBeGreaterThanOrEqual(last)
      last = pose.drop
      expect(glassX(.82) + pose.sideDx).toBeCloseTo(glassX(.82 - pose.drop), 9)
    }
    for (const bad of [NaN, -3, 7]) expect(Object.values(omegaGlassPose(bad)).every(Number.isFinite)).toBe(true)
  })

  it.each(BUILDS)('%s: swings each skin and mirror about a fixed front pin, independently', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const body = new OmegaBody()
    try {
      body.attachGlb(base, delta)
      const hull = body.object.getObjectByName('omega-body')!
      const draw = hull.getObjectByName('Merged static surfaces') as THREE.Mesh
      const position = draw.geometry.attributes.position
      const point = new THREE.Vector3(), home = new THREE.Vector3()
      for (const side of [-1, 1] as const) {
        const pin = new THREE.Vector3(side * HINGE_X, 0, HINGE_Z)
        let previous = 0
        for (let step = 0; step <= 20; step++) {
          body.setFrontDoor(side, step / 20)
          let reach = 0, radiusError = 0, mirror = 0
          for (let i = 0; i < position.count; i++) {
            home.fromBufferAttribute(position, i)
            draw.getVertexPosition(i, point)
            if (home.x * side < 0 && !point.equals(home)) throw Error('Opposite door moved')
            if (home.z < HINGE_Z - .001 && !point.equals(home)) throw Error('Fender moved')
            if (home.x * side > 1.1 && home.y > .49 && home.y < .61 && Math.abs(home.z + .67) < .07) {
              mirror = Math.max(mirror, side * (point.x - home.x))
            }
            if (home.distanceToSquared(point) < 1e-12) continue
            if (point.y < .3 && (point.z < HINGE_Z || Math.abs(home.x) > HINGE_X && home.z < -.25)) {
              throw Error('Door carries the flare or crosses the front jamb')
            }
            radiusError = Math.max(radiusError, Math.abs(point.distanceTo(pin) - home.distanceTo(pin)))
            if (home.z > 0 && home.y < .45 && Math.abs(home.x) > .98) {
              if (point.z > home.z + .01) throw Error('Latch slid toward the rear')
              reach = Math.max(reach, side * (point.x - home.x))
            }
          }
          expect(radiusError).toBeLessThan(1e-6)
          if (step) {
            expect(reach).toBeGreaterThan(previous)
            expect(mirror).toBeGreaterThan(0)
          }
          previous = reach
        }
        expect(previous).toBeGreaterThan(.75)
        body.setFrontDoor(side, 0)
      }
    } finally { body.dispose() }
  })

  it('clips each descending front and rear window at the belt in its original plane, even mid-swing', async () => {
    const [base] = await loadOmegaShape(0)
    const body = new OmegaBody()
    try {
      body.attachGlb(base)
      const parts = body.sculptedParts!
      const moving = parts.movingGlass!.mesh.geometry
      const trailing = 3 * (triangles(parts.roof) + triangles(parts.fixedGlass))
      const point = new THREE.Vector3(), normal = new THREE.Vector3()
      const homeNormal = new THREE.Vector3()
      for (const open of [0, .35, .7, 1]) {
        body.setDriverDoor(open)
        const inverse = body.driverDoorMatrix!.clone().invert()
        for (const t of [.001, .1, .3, .6, .9, 1, .6, .3, .001]) {
          body.setRoofOpen(t)
          const seen = new Set<string>()
          // The side windows precede the tailgate and roof in the moving batch.
          for (let i = 0; i < moving.drawRange.count - trailing; i++) {
            point.fromBufferAttribute(moving.attributes.position, i)
            if (point.z > 1.5) break
            normal.fromBufferAttribute(moving.attributes.normal, i)
            const front = point.z < .22
            if (front && point.x < 0) {
              point.applyMatrix4(inverse)
              normal.transformDirection(inverse)
            }
            seen.add(Math.sign(point.x) + ':' + front)
            homeNormal.set(Math.sign(point.x), SIDE_GLASS_LEAN, 0).normalize()
            expect(Math.abs(normal.dot(homeNormal))).toBeCloseTo(1, 5)
            expect(Math.abs(point.x)).toBeCloseTo(glassX(point.y), 5)
            expect(point.y).toBeGreaterThanOrEqual(Math.fround(SIDE_GLASS_FOOT_Y))
          }
          expect(seen.size).toBe(omegaGlassPose(t).drop < .32 ? 4 : 0)
        }
      }
    } finally { body.dispose() }
  })

  it('keeps Omega glass forceSinglePass and LOD2 opaque receiveShadow parity (#151)', async () => {
    const [base] = await loadOmegaShape(0)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
    try {
      // Box roof glass (before sculpted mount) also carries forceSinglePass so roof-glass merges.
      const boxTruck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
      try {
        let roofGlass = 0
        boxTruck.craft.roof.object.traverse(o => {
          if (o instanceof THREE.Mesh && (o.material as THREE.Material).userData.glass) {
            roofGlass++
            expect((o.material as THREE.Material).forceSinglePass).toBe(true)
          }
        })
        expect(roofGlass).toBeGreaterThan(0)
      } finally {
        boxTruck.dispose()
      }

      truck.mountSculpted(base)
      let glassCount = 0
      truck.craft.object.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        const m = o.material as THREE.Material
        if (m.userData.glass) {
          glassCount++
          expect(m.forceSinglePass, m.name).toBe(true)
        }
      })
      expect(glassCount).toBeGreaterThan(0)

      const lod1 = truck.craft.object.getObjectByName('omega-lod1')
      const lod2 = truck.craft.object.getObjectByName('omega-lod2')
      expect(lod1).toBeDefined()
      expect(lod2).toBeDefined()
      // Distant LOD1/LOD2 merged bodies reuse the pooled merged16|p showroom pipeline (no 'tyre' role).
      for (const lod of [lod1!, lod2!]) {
        lod.traverse(o => {
          if (!(o instanceof THREE.Mesh)) return
          const m = o.material as THREE.Material
          expect(m.name).not.toContain('tyre')
        })
      }
      let opaqueLod2 = 0
      lod2!.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        const m = o.material as THREE.Material
        if (!m.transparent && m.name !== 'head' && m.name !== 'tail' && m.name !== 'amber') {
          opaqueLod2++
          expect(o.castShadow).toBe(false)
          expect(o.receiveShadow).toBe(true)
        }
      })
      expect(opaqueLod2).toBeGreaterThan(0)
    } finally {
      truck.dispose()
    }
  })

  // Bug caught: a rival's tail lamps go out as you fall back, because the distant lamp is far thinner than a phone's dot (#1015).
  it.each(BUILDS)('%s: distant tail lamps fill their opening, glow at night and answer the brake', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    try {
      truck.mountSculpted(base, undefined, delta)
      for (const level of [1, 2]) {
        const meshes: THREE.Mesh[] = []
        truck.craft.object.getObjectByName(`${truck.craft.object.name}-lod${level}`)!.traverse(o => { if (o instanceof THREE.Mesh) meshes.push(o) })
        const mesh = meshes.find(m => mergedSurfaces.has(m.material as THREE.Material))!
        const surfaces = mergedSurfaces.get(mesh.material as THREE.Material)! as THREE.MeshStandardMaterial[]
        expect(surfaces.length).toBeLessThanOrEqual(PALETTE_SLOTS)
        const slot = mesh.geometry.getAttribute('surfaceId'), at = mesh.geometry.getAttribute('position')
        const lens = surfaces.findIndex(m => m.name === 'farlens')
        let inner = Infinity, outer = -Infinity
        for (let i = 0; i < at.count; i++) if (Math.round(slot.getX(i)) === lens && at.getX(i) > 0) { inner = Math.min(inner, at.getX(i)); outer = Math.max(outer, at.getX(i)) }
        expect(outer - inner).toBeGreaterThan(0.09)
        for (const name of ['farlens', 'farbar']) {
          const lamp = surfaces.find(m => m.name === name)!
          const light = (brake: boolean, on = true) => { truck.craft.setLights(brake, on, 1); return lamp.emissive.r * lamp.emissiveIntensity }
          expect(light(false)).toBeGreaterThan(0)
          expect(light(true)).toBeGreaterThan(light(false))
          expect(light(false, false)).toBe(0)
        }
      }
    } finally {
      truck.dispose()
    }
  })

  it.each(BUILDS)('%s: dressed distant roofs move and restore in one draw across cached mounts', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const h = harness()
    const first = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    const second = new Omega(h.game, h.terrain, new THREE.Vector3(6, 2, 0), 0, id)
    let undressFirst: (() => void) | undefined, undressSecond: (() => void) | undefined
    const draws = (truck: Omega, level: number) => {
      const lod = truck.craft.object.getObjectByName(`${truck.craft.object.name}-lod${level}`)!
      const meshes: THREE.Mesh[] = []
      lod.traverseVisible(o => { if (o instanceof THREE.Mesh && shown(o)) meshes.push(o) })
      return meshes
    }
    try {
      first.mountSculpted(base, undefined, delta)
      undressFirst = applySharedPlainShowroom(first.object, { metallicPaint: true })
      // Dress the first truck before the second mount exercises the stripped cache.
      second.mountSculpted(base, undefined, delta)
      undressSecond = applySharedPlainShowroom(second.object, { metallicPaint: true })
      for (const level of [1, 2] as const) {
        first.craft.setLevel(level)
        second.craft.setLevel(level)
        const [a, b] = [first, second].map(truck => {
          const visible = draws(truck, level)
          expect(visible).toHaveLength(1)
          return visible[0]
        })
        expect(a.geometry).toBe(b.geometry)
        expect(a.geometry.getAttribute('uv')).toBeUndefined()
        const home = Array.from(a.geometry.attributes.position.array)
        const homeNormals = Array.from(a.geometry.attributes.normal.array)
        first.craft.setRoofOpen(0.45)
        const partial = Array.from(a.geometry.attributes.position.array)
        expect(partial.some((value, i) => i % 3 === 2 && value - home[i] > 0.5)).toBe(true)
        expect(Array.from(b.geometry.attributes.position.array)).toEqual(home)
        first.craft.setRoofOpen(1)
        const open = Array.from(a.geometry.attributes.position.array)
        expect(open.some((value, i) => i % 3 === 2 && value - partial[i] > 0.5)).toBe(true)
        expect(draws(first, level)).toEqual([a])
        second.craft.setRoofOpen(1)
        expect(Array.from(b.geometry.attributes.position.array)).toEqual(open)
        expect(b.geometry).not.toBe(a.geometry)
        first.craft.setRoofOpen(0)
        expect(Array.from(a.geometry.attributes.position.array)).toEqual(home)
        expect(Array.from(a.geometry.attributes.normal.array)).toEqual(homeNormals)
        expect(Array.from(b.geometry.attributes.position.array)).toEqual(open)
        second.craft.setRoofOpen(0)
        expect(Array.from(b.geometry.attributes.position.array)).toEqual(home)
      }
    } finally {
      undressSecond?.()
      undressFirst?.()
      second.dispose()
      first.dispose()
      h.world.free()
    }
  })

  it('merges sculpted wheels into one tyre4 InstancedMesh, trims interior/linkage shadows, and merges closed roof/drop glass (#445)', async () => {
    const [base] = await loadOmegaShape(0)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0)
    try {
      truck.mountSculpted(base)
      // 1. Single merged wheel InstancedMesh hitting the tyre4 palette (tyre at slot 0).
      expect(truck.gear.meshes).toHaveLength(1)
      const wheelMesh = truck.gear.meshes[0]
      expect(wheelMesh.name).toBe('omega-road:wheel')
      expect(wheelMesh.castShadow).toBe(true)
      expect(wheelMesh.receiveShadow).toBe(true)
      const sources = mergedSurfaces.get(wheelMesh.material as THREE.Material)
      expect(sources).toBeDefined()
      expect(sources!.length).toBeGreaterThanOrEqual(2)
      expect(sources!.length).toBeLessThanOrEqual(4)
      expect(sources![0].userData.showroom).toBe('tyre')

      // 2. Linkage and interior steering wheel do not cast exterior shadows.
      expect(truck.linkage).not.toBeNull()
      expect(truck.linkage!.mesh.castShadow).toBe(false)
      expect(truck.linkage!.mesh.receiveShadow).toBe(true)
      const parts = truck.craft.sculptedParts!
      parts.steer.traverse(o => {
        if (o instanceof THREE.Mesh) expect(o.castShadow).toBe(false)
      })

      // 3. The glass uses a single draw at each pose and flips cleanly on 0 -> 0.5 -> 1 -> 0.
      expect(parts.closedGlass).not.toBeNull()
      expect(parts.closedGlass!.castShadow).toBe(false)
      expect(parts.closedGlass!.receiveShadow).toBe(false)
      expect(parts.closedGlass!.userData.hideInRide).toBe(true)
      const countVisible = () => {
        let draws = 0, casters = 0
        const walk = (o: THREE.Object3D) => {
          if (!o.visible) return
          if (o instanceof THREE.Mesh) {
            draws++
            if (o.castShadow) casters++
          }
          for (const c of o.children) walk(c)
        }
        walk(truck.object)
        return { draws, casters }
      }
      truck.craft.setRoofOpen(0)
      expect(shown(parts.closedGlass!)).toBe(true)
      expect(parts.roof.visible).toBe(false)
      expect(parts.drop.visible).toBe(false)
      const closedCounts = countVisible()
      // Sculpted closed Omega: body (<=2), closedGlass (1), steer (1), driver (<=4), merged wheel (1), linkage (2) = <= 11 draws!
      expect(closedCounts.draws).toBeLessThanOrEqual(12)
      // Shadow casters: body (1), wheel (1), driver (<=3) — zero linkage, zero steering wheel, zero 3 extra wheel surfaces.
      expect(closedCounts.casters).toBeLessThanOrEqual(5)

      truck.craft.setRoofOpen(0.5)
      expect(shown(parts.closedGlass!)).toBe(false)
      expect(parts.roof.visible).toBe(true)
      expect(parts.drop.visible).toBe(true)
      const openCounts = countVisible()
      expect(openCounts.draws).toBe(closedCounts.draws)
      expect(shown(parts.movingGlass!.mesh)).toBe(true)

      truck.craft.setRoofOpen(1)
      expect(shown(parts.closedGlass!)).toBe(false)
      expect(parts.roof.visible).toBe(true)
      expect(parts.drop.visible).toBe(true)
      expect(countVisible().draws).toBe(closedCounts.draws)

      truck.craft.setRoofOpen(0)
      expect(shown(parts.closedGlass!)).toBe(true)
      expect(parts.roof.visible).toBe(false)
      expect(parts.drop.visible).toBe(false)
      expect(shown(parts.movingGlass!.mesh)).toBe(false)
    } finally {
      truck.dispose()
    }
  })

  it('sorts closed and moving panes for opposite cameras without rewriting vertices', async () => {
    const [base, delta] = await loadOmegaShape(0)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, 0)
    try {
      truck.mountSculpted(base, undefined, delta)
      const parts = truck.craft.sculptedParts!
      const camera = new THREE.PerspectiveCamera(60)
      const scene = new THREE.Scene()
      const glass = truck.craft.glbMaterial('glass')!
      for (const open of [0, 0.25]) {
        truck.craft.setRoofOpen(open)
        const mesh = open === 0 ? parts.closedGlass! : parts.movingGlass!.mesh
        mesh.updateWorldMatrix(true, false)
        const { geometry } = mesh
        const index = geometry.index!
        const position = geometry.attributes.position as THREE.BufferAttribute
        const vertices = position.array.slice()
        const positionVersion = position.version
        const renderFrom = (z: number) => {
          camera.position.copy(mesh.localToWorld(new THREE.Vector3(0, 0.7, z)))
          camera.lookAt(mesh.localToWorld(new THREE.Vector3(0, 0.7, 0)))
          camera.updateMatrixWorld()
          mesh.onBeforeRender(null!, scene, camera, geometry, glass, null!)
          const first = [0, 1, 2].map(i => position.getZ(index.getX(i)))
          return first.reduce((sum, z) => sum + z, 0) / first.length
        }
        // Looking from the nose draws the rear pane first. Looking from behind
        // draws the windshield first, including when the roof is moving.
        expect(renderFrom(-8)).toBeGreaterThan(1.5)
        expect(renderFrom(8)).toBeLessThan(-0.6)
        const backOrder = index.version
        expect(renderFrom(8)).toBeLessThan(-0.6)
        expect(index.version).toBe(backOrder)
        expect(renderFrom(-8)).toBeGreaterThan(1.5)
        expect(position.version).toBe(positionVersion)
        expect(position.array).toEqual(vertices)
      }
    } finally {
      truck.dispose()
    }
  })

  it.each(BUILDS)('%s: restores only the current glass assembly leaving Ride', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    const chase = new ChaseCamera(Object.assign(h.game, { camera: new THREE.PerspectiveCamera(60) }), h.terrain)
    const savedMode = camMode.value, savedVisibility = rideVehicleVisibility.value
    try {
      truck.mountSculpted(base, undefined, delta)
      const parts = truck.craft.sculptedParts!
      const closedGlass = parts.closedGlass!, movingGlass = parts.movingGlass!.mesh
      const proxies: THREE.Mesh[] = []
      expect(closedGlass).not.toBeNull()
      for (const group of [parts.fixedGlass, parts.roof, parts.drop]) {
        const panes: THREE.Mesh[] = []
        group.traverse(o => { if (o instanceof THREE.Mesh) panes.push(o) })
        expect(panes.length).toBeGreaterThan(0)
        proxies.push(...panes)
      }
      chase.setVehicle(truck)
      params.set(rideVehicleVisibility.def.id, 100)
      for (const [from, to] of [[0, 0.5], [0.5, 0.25], [0.5, 0], [0, 1], [1, 0]]) {
        truck.craft.setRoofOpen(from)
        params.set(camMode.def.id, 1)
        chase.update(1 / 60)
        truck.craft.setRoofOpen(to)
        chase.update(1 / 60)
        expect(shown(closedGlass)).toBe(false)
        expect(shown(movingGlass)).toBe(false)
        expect(proxies.every(pane => !shown(pane))).toBe(true)

        params.set(camMode.def.id, 0)
        chase.update(1 / 60)
        expect(shown(closedGlass)).toBe(to === 0)
        expect(shown(movingGlass)).toBe(to !== 0)
        expect(proxies.every(pane => !shown(pane))).toBe(true)
      }
    } finally {
      chase.dispose()
      params.set(camMode.def.id, savedMode)
      params.set(rideVehicleVisibility.def.id, savedVisibility)
      truck.dispose()
    }
  })

  it.each(BUILDS)('%s: translates the crowned rear pane and clips its exact sill crossings in both directions', async (_name, id) => {
    const [base, delta] = await loadOmegaShape(id)
    const h = harness()
    const truck = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    try {
      truck.mountSculpted(base, undefined, delta)
      const craft = truck.craft, parts = craft.sculptedParts!
      const moving = parts.movingGlass!.mesh.geometry
      const position = moving.attributes.position
      const shift = OMEGA_BUILDS[id].is6x6 ? OMEGA_6X6_REAR_SHIFT_Z : 0
      const worldToBody = new THREE.Matrix4()
      const rearSources: THREE.Mesh[] = []
      parts.glass.back.traverse(o => { if (o instanceof THREE.Mesh) rearSources.push(o) })
      expect(rearSources.length).toBeGreaterThan(0)
      const rearTriangles = () => {
        craft.object.updateWorldMatrix(true, true)
        worldToBody.copy(craft.object.matrixWorld).invert()
        return rearSources.flatMap(mesh => {
          const { index, attributes } = mesh.geometry
          return Array.from({ length: (index?.count ?? attributes.position.count) / 3 }, (_, face) =>
            [0, 1, 2].map(corner => new THREE.Vector3()
              .fromBufferAttribute(attributes.position, index ? index.getX(face * 3 + corner) : face * 3 + corner)
              .applyMatrix4(mesh.matrixWorld).applyMatrix4(worldToBody)))
        })
      }
      const total = (root: THREE.Object3D) => triangles(root) * 3
      const trailing = total(parts.roof) + total(parts.fixedGlass)
      const home = rearTriangles()
      const planeY = Math.fround(0.525)
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY)
      expect(home.flat().some(v => Math.abs(v.x) < 1e-6 && Math.abs(v.z - (2.2355 + shift)) < 1e-5)).toBe(true)
      for (const t of [0.12, 0.3, 0.45, 0.6, 1, 0.85, 0.6, 0.45, 0.3, 0.12, 0.45, 0]) {
        craft.setRoofOpen(t)
        const drop = -parts.drop.position.y
        const posed = rearTriangles()
        expect(parts.glass.back.rotation.x).toBe(0)
        for (const [i, face] of posed.entries()) for (const [j, v] of face.entries()) {
          const expected = home[i][j].clone().add(new THREE.Vector3(0, -drop, drop * 167 / 315))
          expect(v.distanceTo(expected)).toBeLessThan(1e-6)
        }
        const visibleGlass: THREE.Mesh[] = []
        craft.object.traverseVisible(o => {
          if (o instanceof THREE.Mesh && o.material === craft.glbMaterial('glass')) visibleGlass.push(o)
        })
        expect(visibleGlass).toEqual([t === 0 ? parts.closedGlass : parts.movingGlass!.mesh])
        if (t === 0) continue

        // Side panes now clip too, so the tailgate's start changes with each stroke.
        let rearStart = 0
        while (rearStart < moving.drawRange.count - trailing && position.getZ(rearStart) < 1.5) rearStart++
        const rearCount = moving.drawRange.count - rearStart - trailing
        expect(rearCount).toBeGreaterThanOrEqual(0)
        expect(rearCount % 3).toBe(0)
        const drawn = Array.from({ length: rearCount }, (_, i) =>
          new THREE.Vector3().fromBufferAttribute(position, rearStart + i))
        const cut = posed.flatMap(face => face.flatMap((a, i) => {
          const b = face[(i + 1) % 3]
          if ((a.y > planeY) === (b.y > planeY)) return []
          const intersection = plane.intersectLine(new THREE.Line3(a, b), new THREE.Vector3())
          return intersection ? [intersection] : []
        }))
        const surviving = posed.flat().filter(v => v.y >= planeY)
        if (drop < 0.315) {
          expect(cut.length).toBeGreaterThan(0)
          expect(drawn.length).toBeGreaterThan(0)
        }
        else expect(drawn).toHaveLength(0)
        for (const v of drawn) {
          expect(v.y).toBeGreaterThanOrEqual(planeY)
          expect([...surviving, ...cut].some(p => p.distanceTo(v) < 1e-6)).toBe(true)
        }
        for (const v of cut) {
          expect(v.z - shift).toBeGreaterThan(2.303)
          expect(v.z - shift).toBeLessThan(2.321)
          expect(drawn.some(p => p.distanceTo(v) < 1e-6)).toBe(true)
        }
        const version = (position as THREE.BufferAttribute).version
        craft.setRoofOpen(t)
        expect((position as THREE.BufferAttribute).version).toBe(version)
      }
    } finally {
      truck.dispose()
    }
  })
})
