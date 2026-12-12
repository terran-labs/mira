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
import { treadPoints, treadReach, treadStats } from '../../src/vehicles/skins/treadReach'
import { warmAlternateTreads } from '../../src/vehicles/treadWarm'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { OmegaWheels } from '../../src/vehicles/omega/omegaWheels'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'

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

/**
 * Seating walks only each tyre's extreme points (treadPoints), not every vertex. The bug this
 * catches: a reduction that drops a point the tyre stands on, drawing it sunk into the ground.
 * Checked on the stock tyres the game mounts, against the full walk, over the tilts, spins, steers
 * and sizes seating meets.
 */
describe('a tyre reduced to its contact points reaches as far as the whole tyre (issue 592)', () => {
  const full = (geometry: THREE.BufferGeometry) => {
    const p = geometry.attributes.position, out = new Float32Array(p.count * 3)
    for (let i = 0; i < p.count; i++) { out[i * 3] = p.getX(i); out[i * 3 + 1] = p.getY(i); out[i * 3 + 2] = p.getZ(i) }
    return out
  }
  const check = (name: string, geometry: THREE.BufferGeometry) => {
    const all = full(geometry), few = treadPoints(geometry)
    expect(few.length, `${name} keeps fewer points`).toBeLessThan(all.length)
    let seed = 7
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const n = new THREE.Vector3(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ')
    let worst = 0
    for (let k = 0; k < 3000; k++) {
      // A support normal no more than 60 degrees from up (WheelRenderSupport.setPlane), any steer and spin, sizes 0.8 to 1.6.
      const tilt = rand() * Math.PI / 3, around = rand() * Math.PI * 2
      n.set(Math.sin(tilt) * Math.cos(around), Math.cos(tilt), Math.sin(tilt) * Math.sin(around))
      const size = 0.8 + 0.8 * rand(), width = 0.8 + 0.8 * rand()
      m.compose(new THREE.Vector3(), q.setFromEuler(e.set(rand() * Math.PI * 2, (rand() - 0.5) * 1.2, 0)), new THREE.Vector3(width, size, size))
      worst = Math.max(worst, treadReach(all, n, m) - treadReach(few, n, m))
    }
    expect(worst, `${name}: ${(worst * 1000).toFixed(3)} mm short of the whole tyre`).toBeLessThan(1e-5)
  }

  it('Cyber stock tyres', async () => {
    for (const config of [0, 1, 3]) {
      const [, , wheels] = await loadCyberShape(config)
      wheels!.updateMatrixWorld(true)
      const inv = wheels!.matrixWorld.clone().invert()
      wheels!.traverse(o => {
        const mesh = o as THREE.Mesh
        const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
        if (mesh.isMesh && material?.name === 'CyberTyre') check(`cyber ${config} ${mesh.name}`, mesh.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, mesh.matrixWorld)))
      })
    }
  })

  it('Omega stock wheels as mounted', async () => {
    for (const build of OMEGA_BUILDS.filter(b => b.gear !== 'tracks')) {
      const [base, delta] = await loadOmegaShape(build.id)
      const node = delta?.getObjectByName('omega-wheel') ?? base.getObjectByName('omega-wheel')
      const gear = new OmegaWheels(build.gear, build.wheels.length)
      gear.adoptGlb(node!, build.width, () => new THREE.MeshStandardMaterial())
      for (const mesh of gear.meshes) check(`omega ${build.id} ${mesh.name}`, mesh.geometry)
    }
  })
})

/**
 * The loading cover finds every alternate build's tyre hull (treadWarm.ts). The bug this catches: a
 * Behemoth, Leviathan or 6x6 that works out its hull the first time it appears in play, a hitch the
 * owner's rule (a longer load beats any hitch in play) forbids.
 */
describe('the loading cover prepares every alternate build\'s tyres (issue 592)', () => {
  it('mounting an alternate build in play finds no new hull to work out', async () => {
    await warmAlternateTreads(['cyber', 'omega'], async () => {})
    const before = treadStats.hulls
    for (const config of [1, 3]) {
      const [, , wheels] = await loadCyberShape(config)
      wheels!.traverse(o => {
        const mesh = o as THREE.Mesh
        const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
        // CyberSkin mounts this very geometry (its mount transform is the identity).
        if (mesh.isMesh && material?.name === 'CyberTyre') treadPoints(mesh.geometry)
      })
    }
    for (const build of OMEGA_BUILDS.filter(b => b.gear !== 'tracks')) {
      const [base, delta] = await loadOmegaShape(build.id)
      const node = delta?.getObjectByName('omega-wheel') ?? base.getObjectByName('omega-wheel')
      new OmegaWheels(build.gear, build.wheels.length).adoptGlb(node!, build.width, () => new THREE.MeshStandardMaterial())
    }
    expect(treadStats.hulls - before).toBe(0)
  })
})
