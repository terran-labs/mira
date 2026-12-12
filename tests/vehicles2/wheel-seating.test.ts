/**
 * Every drawn tyre stands on the ground it is drawn on (issue 592). The bug this catches: a
 * vehicle's tyres drawn sunk into a slope or floating above it (the Cyber's front pair stood
 * 50 mm clear of a launch ramp on v26.12.1104, because nothing seated its drawn wheels).
 *
 * Every registered kind and configuration is read from the registry, so a new wheeled vehicle is
 * held here without anyone listing it. Each build says whether it seats drawn tyres
 * (Vehicle.seatsDrawnTyres). Every build that reports wheels to the liquid effects
 * (Vehicle.getWaterWheels) and draws tyres must seat them; track pods are not seated yet.
 *
 * Each build is parked, brakes held, on a plane tilted in grade and roll, at two steer angles and
 * after rolling to a second spin phase. Then it is drawn as the game draws it (update, then
 * prepareWorldDraw), and the lowest drawn tyre vertex under each grounded wheel must lie on the
 * plane to within a millimetre. Headless, the Cyber draws its generated stand-in tyres, not the
 * stock model the browser loads; the browser measurement on the issue covers that.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const BUILDS: { kind: VehicleKind; config: number; name: string }[] = VEHICLE_KINDS.flatMap(({ kind }) => {
  const configs = vehicleConfigs(kind, { includeLabOnly: true })
  return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind, config: c.id, name: `${kind} ${c.name}` }))
})

const GRADE = THREE.MathUtils.degToRad(8), ROLL = THREE.MathUtils.degToRad(4)
const TILT = new THREE.Quaternion().setFromEuler(new THREE.Euler(GRADE, 0, ROLL))
const UP = new THREE.Vector3(0, 1, 0).applyQuaternion(TILT)

type Seated = Vehicle & { prepareWorldDraw?(): void }

function isRole(material: THREE.Material | THREE.Material[], name: string, role: 'tyre' | 'track'): boolean {
  const list = Array.isArray(material) ? material : [material]
  return list.some(m => roleOf(m, name) === role || (mergedSurfaces.get(m) ?? []).some(s => roleOf(s) === role))
}

function drawsSurface(root: THREE.Object3D, role: 'tyre' | 'track'): boolean {
  let found = false
  root.traverseVisible(o => { if (o instanceof THREE.Mesh && isRole(o.material, o.name, role)) found = true })
  return found
}

/** The drawn tyre meshes at full detail: visible all the way up, with a tyre surface. */
function drawnTyres(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverseVisible(o => { if (o instanceof THREE.Mesh && isRole(o.material, o.name, 'tyre')) out.push(o) })
  return out
}

/** Lowest drawn tyre vertex over the plane, per wheel: each vertex goes to the nearest wheel hub. */
function clearances(v: Vehicle): number[] {
  v.object.updateMatrixWorld(true)
  const hubs = v.getWaterWheels().map(w => new THREE.Vector3(w.x, w.y, w.z).applyMatrix4(v.object.matrixWorld))
  const low = hubs.map(() => Infinity)
  const point = new THREE.Vector3(), instance = new THREE.Matrix4(), toWorld = new THREE.Matrix4()
  for (const mesh of drawnTyres(v.object)) {
    const position = mesh.geometry.attributes.position
    const count = mesh instanceof THREE.InstancedMesh ? mesh.count : 1
    for (let k = 0; k < count; k++) {
      toWorld.copy(mesh.matrixWorld)
      if (mesh instanceof THREE.InstancedMesh) toWorld.multiply(instance.fromArray(mesh.instanceMatrix.array, k * 16))
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(toWorld)
        let best = 0
        for (let h = 1; h < hubs.length; h++) if (point.distanceToSquared(hubs[h]) < point.distanceToSquared(hubs[best])) best = h
        low[best] = Math.min(low[best], point.dot(UP))
      }
    }
  }
  return low
}

async function park(build: (typeof BUILDS)[number], steer: number, roll: number) {
  const h = harness(9.81, false)
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(500, .5, 500).setTranslation(-UP.x * .5, -UP.y * .5, -UP.z * .5)
    .setRotation(TILT).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  h.world.step()
  const v = createVehicle(h.game, h.terrain, build.kind, new THREE.Vector3(0, 1.6, 0), 0, build.config, true) as Seated
  // The skin is generated in code: ready on the next turn.
  await new Promise(resolve => setTimeout(resolve, 0))
  if (roll) { v.input.y = 1; h.step(v, roll) }
  v.input.y = 0
  v.input.x = steer
  v.input.brakes = true
  h.step(v, 180)
  v.update(1 / 60, 1)
  v.prepareWorldDraw?.()
  return v
}

describe('drawn tyres stand on the drawn ground (issue 592)', () => {
  it.each(BUILDS)('$name', async build => {
    const probe = await park(build, 0, 0)
    if (!probe.getWaterWheels().length) return
    // A build that draws tyres and no track pods must seat them, so seating that quietly switched
    // itself off on a tyred build fails here rather than going unmeasured.
    const tyred = drawsSurface(probe.object, 'tyre') && !drawsSurface(probe.object, 'track')
    if (!probe.seatsDrawnTyres()) return expect(tyred, `${build.name} draws tyres it does not seat`).toBe(false)
    expect(drawnTyres(probe.object).length, `${build.name} seats tyres it does not draw`).toBeGreaterThan(0)
    for (const [steer, roll] of [[0, 0], [1, 0], [0, 7]] as const) {
      const v = steer || roll ? await park(build, steer, roll) : probe
      const low = clearances(v)
      for (let i = 0; i < low.length; i++) {
        expect(Number.isFinite(low[i]), `${build.name} wheel ${i} draws no tyre`).toBe(true)
        expect(Math.abs(low[i]), `${build.name} wheel ${i}, steer ${steer}, rolled ${roll} steps: ${(low[i] * 1000).toFixed(1)} mm`).toBeLessThan(.001)
      }
    }
  })
})
