import * as THREE from 'three/webgpu'
import { RAPIER, groups, GROUP_ALL, GROUP_TERRAIN } from '../../core/physics'
import { nearestImage } from '../../../shared/wrap'
import { floraBend, floraLaunch, floraFlip, mushroomSpringPop, mushroomSpringResistance, mushroomSpringUpgrade, sceneryStemStrength } from '../../../shared/previewParams'
import { bendMushroomColliders, mushroomColliders, mushroomResistance, smallMushroom, type MushroomContact } from './mushroomContact'
import { SceneryOccupancy } from './sceneryOccupancy'
import { newLean, recover, type Lean } from './sceneryContact'

interface Plant {
  x: number; y: number; z: number; yaw: number; radius: number
  mushroom?: MushroomContact
  shapes(): RAPIER.ColliderDesc[]
  draw(tilt: THREE.Quaternion): void
  visible(): boolean
}
interface Active {
  plant: Plant; hinge: RAPIER.RigidBody; colliders: RAPIER.Collider[]; lean: Lean
  x: number; z: number; yawSin: number; yawCos: number; touching: boolean
  mushroom?: MushroomContact; popArmed: boolean
}
const tilt = new THREE.Quaternion(), rotation = new THREE.Quaternion()
const pos = new THREE.Vector3(), velocity = new THREE.Vector3(), impulse = new THREE.Vector3(), point = new THREE.Vector3()
const tiltMat = new THREE.Matrix4(), tiltQuat = new THREE.Quaternion()
const hit = new RAPIER.ShapeContact(0, new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3())
const still = new THREE.Vector3()
const pose = new THREE.Quaternion()
// The cast reports a local-space witness; apply the impulse at that chassis point.
const chassisScratch: RAPIER.Collider[] = []

/** Root-pivoted compound shapes. Only the nearest tile image has a physics body. */
export class SpringFlora {
  private index: SceneryOccupancy<Plant & { clearance: number; category: string }>
  private active = new Map<Plant, Active>()
  private activeList: Active[] = []
  private castHit?: RAPIER.ColliderShapeCastHit
  private hasPlants = false
  private readonly halfSize: number
  constructor(private world: RAPIER.World, private size: number) {
    this.halfSize = size * 0.5
    this.index = new SceneryOccupancy(size)
  }
  register(plant: Plant) {
    this.hasPlants = true
    this.index.register(Object.assign(plant, { clearance: 65, category: 'flora' }))
  }
  step(body: RAPIER.RigidBody, dt: number) {
    if (!this.hasPlants && this.activeList.length === 0) return
    const p = body.translation(pos), v = body.linvel(velocity)
    const px = p.x, py = p.y, pz = p.z
    const size = this.size, half = this.halfSize
    const cands = this.index.candidates(px, pz)
    for (let c = 0; c < cands.length; c++) {
      const plant = cands[c]
      if (Math.abs(py - plant.y) > 65) continue
      const rx = plant.x - px, rz = plant.z - pz
      const x = rx >= -half && rx <= half ? plant.x : nearestImage(plant.x, px, size)
      const z = rz >= -half && rz <= half ? plant.z : nearestImage(plant.z, pz, size)
      const dx = px - x, dz = pz - z
      if (dx * dx + dz * dz > 4225 || !plant.visible()) continue
      const existing = this.active.get(plant)
      const mushroom = mushroomSpringUpgrade.value ? plant.mushroom : undefined
      if (existing && existing.x === x && existing.z === z && existing.mushroom === mushroom) continue
      if (existing) this.remove(existing)
      const halfYaw = mushroom ? 0 : plant.yaw * 0.5
      const yawSin = Math.sin(halfYaw), yawCos = Math.cos(halfYaw)
      const hinge = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(x, plant.y, z).setRotation(rotation.set(0, yawSin, 0, yawCos)))
      const shapes = mushroom ? mushroomColliders(mushroom) : plant.shapes()
      const colliders: RAPIER.Collider[] = new Array(shapes.length)
      for (let s = 0; s < shapes.length; s++) {
        colliders[s] = this.world.createCollider(shapes[s].setFriction(0.45)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), hinge)
      }
      const entry: Active = { plant, hinge, colliders, x, z, yawSin, yawCos, lean: newLean(), touching: false, mushroom, popArmed: true }
      this.active.set(plant, entry)
      this.activeList.push(entry)
    }
    const list = this.activeList
    if (list.length === 0) return
    let liftBudget = Math.max(0, 10 - v.y)
    let smallPopUsed = false
    let speed = -1
    let chassisReady = false
    let bodyMass = -1
    const stemK = 17 * sceneryStemStrength.value + 1
    const maxBend = floraBend.value
    for (let k = list.length - 1; k >= 0; k--) {
      const entry = list[k]
      const { plant, hinge, x, z, lean, mushroom } = entry
      const soft = mushroom && smallMushroom(mushroom)
      const dx = px - x, dz = pz - z
      const d2 = dx * dx + dz * dz
      if (d2 > 4225 || Math.abs(py - plant.y) > 65 || !plant.visible()) { this.removeAt(k); continue }
      const resistance = mushroom ? mushroomResistance(mushroom, mushroomSpringResistance.value) : 1
      let touching = false
      const sweep = mushroom ? Math.sqrt(v.x*v.x + v.y*v.y + v.z*v.z) * dt : 0
      const reach = plant.radius + 8 + sweep
      if (d2 < reach * reach) {
        if (!chassisReady) {
          chassisReady = true
          chassisScratch.length = 0
          const n = body.numColliders()
          for (let i = 0; i < n; i++) {
            const c = body.collider(i)
            if (!c.isSensor()) chassisScratch.push(c)
          }
        }
        const plantColliders = entry.colliders
        const pcLen = plantColliders.length
        for (let i = 0; i < chassisScratch.length && !touching; i++) {
          const chassis = chassisScratch[i]
          for (let j = 0; j < pcLen; j++) {
            const col = plantColliders[j]
            if (!chassis.contactCollider(col, Math.max(.12, sweep), hit)) continue
            if (hit.distance > .12) {
              // Rapier CCD stops a solid cap. Sensors have no solver response, so
              // sample the same chassis shape along its next fixed-step travel.
              const crossing = chassis.castCollider(v, col, still, 0, dt, true, this.castHit)
              if (!crossing) continue
              this.castHit = crossing
              point.copy(crossing.witness1).applyQuaternion(chassis.rotation(pose)).add(chassis.translation(impulse))
              hit.point1.x = point.x; hit.point1.y = point.y; hit.point1.z = point.z
            }
            touching = true
            break
          }
        }
      }
      if (touching) {
        if (speed < 0) speed = Math.sqrt(v.x * v.x + v.z * v.z)
        if (speed > 0.1) {
          const impact = Math.min(16, speed)
          const rate = entry.touching ? Math.min(1, 10 * dt) : 1
          const invSpeed = 1 / speed
          lean.vx += (v.x * invSpeed * impact / resistance - lean.vx) * rate
          lean.vz += (v.z * invSpeed * impact / resistance - lean.vz) * rate
          // A soft cap yields under the chassis. Only a new inward crossing kicks;
          // rolling away, settling back on it or two overlapping caps cannot stack kicks.
          const approach = soft ? -(v.x * dx + v.z * dz) / Math.max(.01, Math.sqrt(d2)) : speed
          if (soft && smallPopUsed) entry.popArmed = false
          if (!entry.touching && liftBudget > 0 && (!soft || entry.popArmed && !smallPopUsed && approach > 1)) {
            const desired = soft ? Math.min(16, approach) * floraLaunch.value * mushroomSpringPop.value : impact * floraLaunch.value / resistance
            const lift = Math.min(liftBudget, soft ? Math.max(0, desired - Math.max(0, v.y)) : desired)
            liftBudget -= lift
            if (bodyMass < 0) bodyMass = body.mass()
            point.copy(hit.point1).sub(pos).clampLength(0, soft ? 1.25 : 3).multiplyScalar(floraFlip.value).add(pos)
            body.applyImpulseAtPoint(impulse.set(0, lift * bodyMass, 0), point, true)
            if (soft) { entry.popArmed = false; smallPopUsed = true }
          }
        }
      }
      if (soft && !touching && d2 > (mushroom.cap + 3) ** 2) entry.popArmed = true
      entry.touching = touching
      if (!(lean.vx || lean.vz || lean.x || lean.z)) continue
      recover(lean, dt, stemK * resistance, 4 * Math.sqrt(resistance), maxBend)
      const angleSq = lean.x * lean.x + lean.z * lean.z
      let angle = 0, tx = 0, tz = 0, tw = 1
      if (angleSq > 0) {
        angle = Math.sqrt(angleSq)
        const s = Math.sin(angle * 0.5) / angle
        tx = lean.z * s
        tz = -lean.x * s
        tw = Math.cos(angle * 0.5)
      }
      tilt.set(tx, 0, tz, tw)
      if (mushroom) bendMushroomColliders(hinge, mushroom, lean.x, lean.z, angle)
      else {
        const yc = entry.yawCos, ys = entry.yawSin
        rotation.set(tx * yc - tz * ys, tw * ys, tz * yc + tx * ys, tw * yc)
        hinge.setNextKinematicRotation(rotation)
      }
      plant.draw(tilt)
    }
    if (chassisReady) chassisScratch.length = 0
  }
  private removeAt(idx: number) {
    const list = this.activeList
    const entry = list[idx]
    entry.plant.draw(tilt.identity())
    this.world.removeRigidBody(entry.hinge)
    this.active.delete(entry.plant)
    const last = list.length - 1
    if (idx !== last) list[idx] = list[last]
    list.length = last
  }
  private remove(entry: Active) {
    const idx = this.activeList.indexOf(entry)
    if (idx >= 0) this.removeAt(idx)
    else {
      entry.plant.draw(tilt.identity())
      this.world.removeRigidBody(entry.hinge)
      this.active.delete(entry.plant)
    }
  }
  dispose() {
    this.castHit = undefined
    for (let k = this.activeList.length - 1; k >= 0; k--) this.removeAt(k)
  }
}

/** Preserve the authored yaw, nonuniform scale and buried foot while rotating about the root. */
export function instanceTilt(mesh: THREE.InstancedMesh, slot: number, rest: THREE.Matrix4) {
  const root = new THREE.Vector3(), yaw = new THREE.Quaternion(), scale = new THREE.Vector3()
  rest.decompose(root, yaw, scale)
  return (bend: THREE.Quaternion) => {
    mesh.setMatrixAt(slot, tiltMat.compose(root, tiltQuat.copy(bend).multiply(yaw), scale))
    mesh.instanceMatrix.needsUpdate = true
  }
}

export function mushroomShapes(height: number, stem: number, cap: number) {
  return [
    RAPIER.ColliderDesc.capsule(Math.max(0, height * 0.42 - stem), stem).setTranslation(0, height * 0.42, 0),
    RAPIER.ColliderDesc.roundCylinder(height * 0.045, cap * 0.9, height * 0.07).setTranslation(0, height * 0.89, 0),
  ]
}

export function shrubShapes(height: number, radius: number) {
  return [RAPIER.ColliderDesc.roundCylinder(height * 0.36, radius * 0.85, height * 0.14)
    .setTranslation(0, height / 2, 0)]
}

export function reefShapes(sources: Float32Array[], scale: number, girth: number) {
  const result: RAPIER.ColliderDesc[] = []
  for (let i = 0; i < sources.length; i++) {
    const hull = sources[i]
    const scaled = new Float32Array(hull.length)
    for (let j = 0; j < hull.length; j += 3) {
      scaled[j] = hull[j] * girth
      scaled[j + 1] = hull[j + 1] * scale
      scaled[j + 2] = hull[j + 2] * girth
    }
    const desc = RAPIER.ColliderDesc.convexHull(scaled)
    if (desc) result.push(desc)
  }
  return result
}
