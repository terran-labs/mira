import * as THREE from 'three/webgpu'
import { faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { wrapDelta } from '../../../../shared/wrap'
import type { Game } from '../../../core/Game'
import { FIXED_DT } from '../../../core/physics'
import { deflectVehicle, worldVehicles } from '../../people'
import { chassisGap } from '../../terrain/sceneryContact'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  SHIELD_FAST_SPEED, type ShieldActor } from '../shield'
import { CAMP_COOLDOWN, cushionCampBounce } from '../glacialFauna/yetiPassage'
import { CreatureShieldVisual } from '../shieldVisual'
import type { ShieldEllipsoid } from '../worldFauna/batch'
import { parked } from './passage'

export interface Resident {
  root: THREE.Group
  bounds: ShieldEllipsoid
  bear?: boolean
}

export function guardResidents(game: Game, residents: Resident[], size: number, mobile: boolean) {
  function shield({ root, bounds, bear }: Resident) {
    const actor: ShieldActor = { x: 0, y: 0, z: 0, radius: bounds.radius, naturalEscape: false }
    // A Buggy can cross the cub's remaining clearance in one physics step.
    // Sweep the approach without enlarging the field beside a passing car.
    if (bear) actor.sweepSeconds = FIXED_DT
    return { root, bounds, actor, state: createCreatureShieldState(), pulse: 0,
      visual: undefined as CreatureShieldVisual | undefined }
  }
  const shields: ReturnType<typeof shield>[] = []
  const contact = createShieldBounce()
  const moving: ReturnType<typeof worldVehicles>[number][] = []
  const touching: typeof moving = []
  const probe = new THREE.Vector3()
  const cooldowns = new Map<number, number>()
  const pool = [new CreatureShieldVisual(game.scene)]
  pool[0].resetForPool()
  let now = 0, step = 0, warmed: CreatureShieldVisual | undefined

  const unhear = onDisturbance((x, y, z, radius, _source, kind) => {
    if (!faunaShield.value || game.isPaused || kind !== DISTURBANCE_LASER) return
    for (const { root, state, actor } of shields) {
      if (root.visible) absorbCreatureShieldLaser(state, actor, x, y, z, radius, now, size)
    }
  })
  const shot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const { root, state, actor } of shields) {
      if (root.visible) absorbCreatureShieldShot(state, actor, x, y, z, vx, vy, vz, step, now, size)
    }
  }
  function update(dt: number, seconds: number, tile: THREE.Vector3) {
    for (const { root, actor, bounds } of shields) {
      actor.radius = bounds.radius
      actor.x = root.position.x + bounds.offsetX * Math.cos(root.rotation.y)
      actor.z = root.position.z - bounds.offsetX * Math.sin(root.rotation.y)
      actor.y = root.position.y + bounds.offsetY
    }
    if (game.isPaused || !(dt > 0)) {
      // A stroke can remove an animal while its shield is still lit.
      for (const field of shields) if (!field.root.visible && field.visual) {
        field.visual.resetForPool()
        pool.push(field.visual)
        field.visual = undefined
      }
      return
    }
    now = seconds
    step = dt
    if (faunaShield.value) forEachActiveShot(shot)
    moving.length = 0
    for (const v of worldVehicles()) if (!parked(v)) moving.push(v)
    for (const field of shields) {
      const { root, actor, bounds, state } = field
      if (root.visible && faunaShield.value) {
        // A standing animal may have no time to step aside. Only moving
        // vehicles reach this check, so a parked visitor stays put.
        let bounced = stepCreatureShield(state, actor, moving, seconds, faunaShieldBounce.value, contact, undefined, cooldowns, size)
        // A slow glance off one animal can carry a wheel into its neighbour
        // before the next full bounce. The camp cushion needs real hull contact.
        if (!bounced) {
          touching.length = 0
          for (const car of moving) {
            if (!car.chassis || (car.vx ?? 0) ** 2 + (car.vz ?? 0) ** 2 >= SHIELD_FAST_SPEED ** 2) continue
            const dx = wrapDelta(car.x, actor.x, size), dz = wrapDelta(car.z, actor.z, size)
            if (dx * dx + dz * dz > (actor.radius + 8) ** 2) continue
            probe.set(car.x + dx, THREE.MathUtils.clamp(car.y, root.position.y, actor.y + bounds.ry), car.z + dz)
            // The widest tyres extend .39 m beyond the solid chassis.
            if (chassisGap(car.chassis, probe) < actor.radius + .4) touching.push(car)
          }
          if (touching.length) {
            bounced = stepCreatureShield(state, actor, touching, seconds, faunaShieldBounce.value, contact,
              undefined, cooldowns, size, CAMP_COOLDOWN)
            if (bounced) cushionCampBounce(contact, touching)
          }
        }
        if (bounced) {
          deflectVehicle(contact.vehicleId, contact.vx, contact.vy, contact.vz, contact.wx, contact.wy, contact.wz)
        }
        if (state.pulseSeq > field.pulse && !field.visual) {
          field.visual = pool.pop() ?? new CreatureShieldVisual(game.scene)
          field.visual.activateFromPool()
        }
        field.pulse = state.pulseSeq
        if (!field.visual) continue
        field.visual.update(dt, now, state, actor.x + tile.x, actor.y, actor.z + tile.z,
          bounds.rx, bounds.ry, bounds.rz, root.rotation.y, mobile)
        if (field.visual.mesh.visible) continue
      }
      if (field.visual) {
        field.visual.resetForPool()
        pool.push(field.visual)
        field.visual = undefined
      }
    }
  }
  return {
    ready() { shields.push(...residents.map(shield)) },
    update,
    *warm() {
      warmed = pool[0]
      if (warmed) {
        warmed.prepareForWarm(game.camera)
        yield warmed.mesh
      }
    },
    finishWarm() {
      warmed?.resetForPool()
      warmed = undefined
    },
    dispose() {
      unhear()
      for (const field of shields) field.visual?.dispose()
      for (const visual of pool) visual.dispose()
      pool.length = shields.length = 0
    },
  }
}

// A fixed walking envelope misses raised paws and antlers. A batch vertex is
// placed between the places its bones would carry it to, never outside them,
// so a vertex goes in the box of every bone it follows. The transformed corners
// of those boxes then enclose the skin for every rotation, at all three levels.
export function movingShield(top: THREE.Group, root: THREE.Group) {
  const boxes = new Map<THREE.Object3D, Map<number, THREE.Box3>>()
  const point = new THREE.Vector3()
  for (const node of top.children) {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || !mesh.name.startsWith(root.name + ',')) continue
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes, { bones, boneInverses } = mesh.skeleton
    for (let i = 0; i < position.count; i++) for (let k = 0; k < 4; k++) {
      if (!skinWeight.getComponent(i, k)) continue
      const slot = skinIndex.getComponent(i, k), bone = bones[slot]
      let sections = boxes.get(bone)
      if (!sections) boxes.set(bone, sections = new Map())
      point.fromBufferAttribute(position, i).applyMatrix4(boneInverses[slot])
      // Split long or branched parts so empty corners between the antlers
      // don't inflate the field. These boxes never change after creation.
      const key = Math.floor(point.x * 3) + 64 * Math.floor(point.y * 3) + 4096 * Math.floor(point.z * 3)
      let box = sections.get(key)
      if (!box) sections.set(key, box = new THREE.Box3())
      box.expandByPoint(point)
    }
  }
  const parts = Array.from(boxes, ([bone, sections]) => {
    const corners: THREE.Vector3[] = []
    for (const { min, max } of sections.values()) for (let k = 0; k < 8; k++) {
      corners.push(new THREE.Vector3(k & 1 ? min.x : max.x, k & 2 ? min.y : max.y, k & 4 ? min.z : max.z))
    }
    return { bone, corners, posed: corners.map(() => new THREE.Vector3()) }
  })
  const inv = new THREE.Matrix4(), matrix = new THREE.Matrix4()
  const bounds: ShieldEllipsoid = { offsetX: 0, offsetY: 0, rx: 1, ry: 1, rz: 1, radius: root.scale.x }
  root.userData.shieldBounds = bounds
  function fit() {
    root.updateMatrixWorld(true)
    inv.copy(root.matrixWorld).invert()
    let low = Infinity, high = -Infinity, back = Infinity, front = -Infinity, side = 0
    for (const { bone, corners, posed } of parts) {
      matrix.multiplyMatrices(inv, bone.matrixWorld)
      for (let j = 0; j < corners.length; j++) {
        const p = posed[j].copy(corners[j]).applyMatrix4(matrix)
        low = Math.min(low, p.y)
        high = Math.max(high, p.y)
        back = Math.min(back, p.x)
        front = Math.max(front, p.x)
        side = Math.max(side, Math.abs(p.z))
      }
    }
    const x = (back + front) * .5, y = (low + high) * .5, scale = root.scale.x
    const rx = front - x, ry = high - y
    let q = 1
    for (const { posed } of parts) for (const p of posed) {
      q = Math.max(q, ((p.x - x) / rx) ** 2 + ((p.y - y) / ry) ** 2 + (p.z / side) ** 2)
    }
    const k = scale * Math.sqrt(q)
    bounds.offsetX = x * scale
    bounds.offsetY = y * scale
    bounds.rx = k * rx + .085
    bounds.ry = k * ry + .085
    bounds.rz = k * side + .085
    bounds.radius = Math.max(bounds.rx * .85, bounds.rz + .12)
  }
  return { bounds, fit }
}
