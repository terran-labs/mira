import * as THREE from 'three/webgpu'
import { RAPIER, groups, GROUP_ALL, GROUP_TERRAIN } from '../../core/physics'
import { nearestImage } from '../../../shared/wrap'
import { floraBend, floraLaunch, floraFlip, sceneryStemStrength } from '../../../shared/previewParams'
import { SceneryOccupancy } from './sceneryOccupancy'
import { newLean, recover, type Lean } from './sceneryContact'

interface Plant {
  x: number; y: number; z: number; yaw: number; radius: number
  shapes(): RAPIER.ColliderDesc[]
  draw(tilt: THREE.Quaternion): void
  visible(): boolean
}
interface Active {
  plant: Plant; hinge: RAPIER.RigidBody; lean: Lean
  x: number; z: number; touching: boolean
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
  private hasPlants = false
  constructor(private world: RAPIER.World, private size: number) {
    this.index = new SceneryOccupancy(size)
  }
  register(plant: Plant) {
    this.hasPlants = true
    this.index.register(Object.assign(plant, { clearance: 65, category: 'flora' }))
  }
  step(body: RAPIER.RigidBody, dt: number) {
    if (!this.hasPlants && this.active.size === 0) return
    const p = body.translation(pos), v = body.linvel(velocity)
    const size = this.size
    for (const plant of this.index.candidates(p.x, p.z)) {
      if (Math.abs(p.y - plant.y) > 65) continue
      const x = nearestImage(plant.x, p.x, size), z = nearestImage(plant.z, p.z, size)
      const dx = p.x - x, dz = p.z - z
      if (dx * dx + dz * dz > 4225 || !plant.visible()) continue
      const existing = this.active.get(plant)
      if (existing && existing.x === x && existing.z === z) continue
      if (existing) this.remove(existing)
      const hinge = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(x, plant.y, z).setRotation(rotation.setFromAxisAngle(up, plant.yaw)))
      for (const shape of plant.shapes()) this.world.createCollider(shape.setFriction(0.45)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), hinge)
      this.active.set(plant, { plant, hinge, x, z, lean: newLean(), touching: false })
    }
    if (this.active.size === 0) return
    let liftBudget = Math.max(0, 10 - v.y)
    let speed = -1
    let bodyNumColliders = -1
    let bodyMass = -1
    const stemK = 17 * sceneryStemStrength.value + 1
    const maxBend = floraBend.value
    for (const entry of this.active.values()) {
      const { plant, hinge, x, z, lean } = entry
      const dx = p.x - x, dz = p.z - z
      const d2 = dx * dx + dz * dz
      if (d2 > 4225 || Math.abs(p.y - plant.y) > 65 || !plant.visible()) { this.remove(entry); continue }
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
        if (speed < 0) speed = Math.hypot(v.x, v.z)
        if (speed > 0.1) {
          const impact = Math.min(16, speed)
          const rate = entry.touching ? Math.min(1, 10 * dt) : 1
          const invSpeed = 1 / speed
          lean.vx += (v.x * invSpeed * impact - lean.vx) * rate
          lean.vz += (v.z * invSpeed * impact - lean.vz) * rate
          if (!entry.touching && liftBudget > 0) {
            const lift = Math.min(liftBudget, impact * floraLaunch.value)
            liftBudget -= lift
            if (bodyMass < 0) bodyMass = body.mass()
            point.copy(hit.point1).sub(pos).clampLength(0, 3).multiplyScalar(floraFlip.value).add(pos)
            body.applyImpulseAtPoint(impulse.set(0, lift * bodyMass, 0), point, true)
          }
        }
      }
      entry.touching = touching
      if (!(lean.vx || lean.vz || lean.x || lean.z)) continue
      recover(lean, dt, stemK, 4, maxBend)
      const angle = Math.hypot(lean.x, lean.z)
      tilt.identity()
      if (angle) tilt.setFromAxisAngle(axis.set(lean.z / angle, 0, -lean.x / angle), angle)
      hinge.setNextKinematicRotation(rotation.setFromAxisAngle(up, plant.yaw).premultiply(tilt))
      plant.draw(tilt)
    }
  }
  private remove(entry: Active) {
    entry.plant.draw(tilt.identity())
    this.world.removeRigidBody(entry.hinge)
    this.active.delete(entry.plant)
  }
  dispose() {
    for (const entry of this.active.values()) this.remove(entry)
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
  for (const hull of sources) {
    const desc = RAPIER.ColliderDesc.convexHull(hull.map((v, j) => v * (j % 3 === 1 ? scale : girth)))
    if (desc) result.push(desc)
  }
  return result
}
