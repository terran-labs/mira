import * as THREE from 'three/webgpu'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../shared/faunaParams'
import type { Game } from '../../core/Game'
import { FIXED_DT } from '../../core/physics'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../disturbance'
import { deflectVehicle, type WorldPerson } from '../people'
import { registerWildlifeMarkSource, type WildlifeMark } from '../wildlifeMarks'
import { registerWildlifeSource } from '../wildlifeRegistry'
import { bigfootNotice } from './bigfootWalker'
import type { CreaturePose } from './pose'
import { absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  createShieldBounce, stepCreatureShield, type ShieldActor } from './shield'
import { CreatureShieldVisual } from './shieldVisual'
import type { ShieldEllipsoid } from './worldFauna/batch'

export function guardWalker(game: Game, top: THREE.Group, root: THREE.Group, radius: number, size: number, mobile: boolean) {
  const { bounds, fit } = movingShield(top, root)
  const actor: ShieldActor = { x: 0, y: 0, z: 0, radius, naturalEscape: false }
  const state = createCreatureShieldState(), bounce = createShieldBounce(), cooldown = new Map<number, number>()
  const visual = new CreatureShieldVisual(game.scene)
  visual.resetForPool()
  let now = 0, step = 0, pulse = 0, warmed = false, active = false
  let activity: (() => string) | undefined
  let body: CreaturePose | undefined

  const unregister = registerWildlifeSource(visit => {
    // The shared pose is still current when the camera is on the other
    // side of the world. Bots give him room without stopping at his tree.
    if (body && faunaRange.value)
      visit(body.x, body.y + 1.32, body.z, radius, 5.4, 'bigfoot', 'Bigfoot', false, bigfootNotice, undefined, activity)
  })
  const mark: WildlifeMark = { kind: 'bigfoot', x: 0, z: 0 }
  const unmark = registerWildlifeMarkSource(emit => {
    if (!body || !faunaRange.value) return
    mark.x = body.x
    mark.z = body.z
    mark.heading = body.yaw
    emit(mark)
  })
  const unhear = onDisturbance((x, y, z, radius, _source, kind) => {
    if (root.visible && faunaShield.value && !game.isPaused && kind === DISTURBANCE_LASER)
      absorbCreatureShieldLaser(state, actor, x, y, z, radius, now, size)
  })
  const shot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    absorbCreatureShieldShot(state, actor, x, y, z, vx, vy, vz, step, now, size)
  }
  function update(pose: CreaturePose, dt: number, seconds: number, vehicles: readonly WorldPerson[], doing?: () => string) {
    activity = doing
    body = pose
    now = seconds
    step = dt
    if (root.visible && faunaShield.value) {
      fit()
      actor.x = root.position.x + bounds.offsetX * Math.cos(root.rotation.y)
      actor.z = root.position.z - bounds.offsetX * Math.sin(root.rotation.y)
      actor.y = root.position.y + bounds.offsetY
      actor.radius = bounds.radius
      if (dt <= 0) return
      forEachActiveShot(shot)
      // The buggy can travel 30 cm in one physics step. A busy frame may cover two.
      actor.sweepSeconds = Math.min(2 * FIXED_DT, Math.max(FIXED_DT, dt))
      if (stepCreatureShield(state, actor, vehicles, now, faunaShieldBounce.value, bounce, undefined, cooldown, size)) {
        deflectVehicle(bounce.vehicleId, bounce.vx, bounce.vy, bounce.vz, bounce.wx, bounce.wy, bounce.wz)
      }
      if (state.pulseSeq > pulse && !active) {
        visual.activateFromPool()
        active = true
      }
      pulse = state.pulseSeq
      if (cooldown.size > 32) for (const [id, at] of cooldown) if (now - at > 10) cooldown.delete(id)
      if (!active) return
      visual.update(dt, now, state, actor.x, actor.y, actor.z, bounds.rx, bounds.ry, bounds.rz, root.rotation.y, mobile)
      if (visual.mesh.visible) return
    }
    if (active) {
      visual.resetForPool()
      active = false
    }
  }
  return {
    update,
    *warm() {
      if (!active) {
        visual.prepareForWarm(game.camera)
        warmed = true
      }
      yield visual.mesh
    },
    /** He has gone from where he was: nobody meets him there, and his shield goes with him. */
    leave() {
      body = undefined
      if (active) visual.resetForPool()
      active = false
    },
    finishWarm() {
      if (warmed) visual.resetForPool()
      warmed = false
    },
    dispose() {
      unregister()
      unmark()
      unhear()
      visual.dispose()
    },
  }
}

// A fixed walking envelope misses the swinging hands. A batch vertex is
// placed between the places its bones would carry it to, never outside them,
// so a vertex goes in the box of every bone it follows. The transformed corners
// of those boxes then enclose the skin for every rotation, at all three levels.
function movingShield(top: THREE.Group, root: THREE.Group) {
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
      // Split long or branched parts so empty corners between the arms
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
