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
  plant: Plant; hinge: RAPIER.RigidBody; lean: Lean
  x: number; z: number; touching: boolean
  mushroom?: MushroomContact; popArmed: boolean
}
const up = new THREE.Vector3(0, 1, 0)
const axis = new THREE.Vector3(), tilt = new THREE.Quaternion(), rotation = new THREE.Quaternion()
const pos = new THREE.Vector3(), velocity = new THREE.Vector3(), impulse = new THREE.Vector3(), point = new THREE.Vector3()
const tiltMat = new THREE.Matrix4(), tiltQuat = new THREE.Quaternion()
const hit = new RAPIER.ShapeContact(0, new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3())

/** Root-pivoted compound shapes. Only the nearest tile image has a physics body. */
export class SpringFlora {
  private index: SceneryOccupancy<Plant & { clearance: number; category: string }>
  private active = new Map<Plant, Active>()
  private activeList: Active[] = []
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
    const size = this.size, half = this.halfSize
    const cands = this.index.candidates(p.x, p.z)
    for (let c = 0; c < cands.length; c++) {
      const plant = cands[c]
      if (Math.abs(p.y - plant.y) > 65) continue
      const rx = plant.x - p.x, rz = plant.z - p.z
      const x = rx >= -half && rx <= half ? plant.x : nearestImage(plant.x, p.x, size)
      const z = rz >= -half && rz <= half ? plant.z : nearestImage(plant.z, p.z, size)
      const dx = p.x - x, dz = p.z - z
      if (dx * dx + dz * dz > 4225 || !plant.visible()) continue
      const existing = this.active.get(plant)
      const mushroom = mushroomSpringUpgrade.value ? plant.mushroom : undefined
      if (existing && existing.x === x && existing.z === z && existing.mushroom === mushroom) continue
      if (existing) this.remove(existing)
      const hinge = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(x, plant.y, z).setRotation(rotation.setFromAxisAngle(up, mushroom ? 0 : plant.yaw)))
      const shapes = mushroom ? mushroomColliders(mushroom) : plant.shapes()
      for (let s = 0; s < shapes.length; s++) this.world.createCollider(shapes[s].setFriction(0.45)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), hinge)
      const entry: Active = { plant, hinge, x, z, mushroom, lean: newLean(), touching: false, popArmed: true }
      this.active.set(plant, entry)
      this.activeList.push(entry)
    }
    const list = this.activeList
    if (list.length === 0) return
    let liftBudget = Math.max(0, 10 - v.y)
    let smallPopUsed = false
    let speed = -1
    let bodyNumColliders = -1
    let bodyMass = -1
    const stemK = 17 * sceneryStemStrength.value + 1
    const maxBend = floraBend.value
    for (let k = list.length - 1; k >= 0; k--) {
      const entry = list[k]
      const { plant, hinge, x, z, lean, mushroom } = entry
      const soft = mushroom && smallMushroom(mushroom)
      const dx = p.x - x, dz = p.z - z
      const d2 = dx * dx + dz * dz
      if (d2 > 4225 || Math.abs(p.y - plant.y) > 65 || !plant.visible()) { this.removeAt(k); continue }
      const resistance = mushroom ? mushroomResistance(mushroom, mushroomSpringResistance.value) : 1
      let touching = false
      const reach = plant.radius + 8
      if (d2 < reach * reach) {
        if (bodyNumColliders < 0) bodyNumColliders = body.numColliders()
        const hingeColliders = hinge.numColliders()
        for (let i = 0; i < bodyNumColliders && !touching; i++) {
          const chassis = body.collider(i)
          if (chassis.isSensor()) continue
          for (let j = 0; j < hingeColliders; j++) {
            if (chassis.contactCollider(hinge.collider(j), 0.12, hit)) { touching = true; break }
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
      const angle = Math.sqrt(lean.x * lean.x + lean.z * lean.z)
      tilt.identity()
      if (angle > 0) {
        tilt.setFromAxisAngle(axis.set(lean.z / angle, 0, -lean.x / angle), angle)
      }
      if (mushroom) bendMushroomColliders(hinge, mushroom, lean.x, lean.z, angle)
      else hinge.setNextKinematicRotation(rotation.setFromAxisAngle(up, plant.yaw).premultiply(tilt))
      plant.draw(tilt)
    }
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
