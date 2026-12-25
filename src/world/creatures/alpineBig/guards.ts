import * as THREE from 'three/webgpu'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import type { Game } from '../../../core/Game'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, type WorldPerson } from '../../people'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CreaturePose } from '../pose'
import { absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  createShieldBounce, stepCreatureShield, type ShieldActor } from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import type { ShieldEllipsoid } from '../worldFauna/batch'

export interface Resident {
  root: THREE.Group
  bounds: ShieldEllipsoid
  bear: boolean
  species?: { id: string; label: string; height: number; radius: number; buffer: number }
  // A resident still finding a trail has no position for bots to avoid.
  frame: { body?: CreaturePose }
}

export function guardResidents(game: Game, residents: Resident[], size: number, mobile: boolean) {
  const shields = residents.map(({ root, bounds, bear }) => {
    const actor: ShieldActor = { x: 0, y: 0, z: 0, radius: bounds.radius, naturalEscape: false }
    return { root, bounds, bear, actor, state: createCreatureShieldState(), pulse: 0,
      visual: undefined as CreatureShieldVisual | undefined }
  })
  const bounce = createShieldBounce(), cooldown = new Map<number, number>()
  const pool = [new CreatureShieldVisual(game.scene)]
  pool[0].resetForPool()
  let now = 0, step = 0, warmed: CreatureShieldVisual | undefined

  const unregister = registerWildlifeSource(visit => {
    if (!faunaRange.value) return
    // Bot avoidance uses the shared pose even beyond the camera's draw range.
    for (const { frame, root, bear, species } of residents) {
      const p = frame.body, s = root.scale.x
      if (!p) continue
      if (species) {
        visit(p.x, p.y + s * species.height, p.z, s * species.radius, species.buffer, species.id, species.label, true)
        continue
      }
      visit(p.x, p.y + s * (bear ? .67 : 1.155), p.z, s * (bear ? 1.24 : 1.74), bear ? 3 : 4, bear ? 'black-bear' : 'elk',
        bear ? 'Black bears' : 'Elk', true)
    }
  })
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
  function update(dt: number, seconds: number, vehicles: readonly WorldPerson[], tile: THREE.Vector3) {
    now = seconds
    step = dt
    for (const { root, actor, bounds } of shields) {
      actor.x = root.position.x + bounds.offsetX * Math.cos(root.rotation.y)
      actor.z = root.position.z - bounds.offsetX * Math.sin(root.rotation.y)
      actor.y = root.position.y + bounds.offsetY
    }
    if (faunaShield.value && dt > 0) forEachActiveShot(shot)
    for (const field of shields) {
      const { root, actor, bounds, state } = field
      if (root.visible && faunaShield.value && dt > 0) {
        if (stepCreatureShield(state, actor, vehicles, now, faunaShieldBounce.value, bounce, undefined, cooldown, size)) {
          deflectVehicle(bounce.vehicleId, bounce.vx, bounce.vy, bounce.vz, bounce.wx, bounce.wy, bounce.wz)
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
    if (cooldown.size > 32) for (const [id, at] of cooldown) if (now - at > 10) cooldown.delete(id)
  }
  return {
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
      unregister()
      unhear()
      for (const field of shields) field.visual?.dispose()
      for (const visual of pool) visual.dispose()
      pool.length = shields.length = 0
      cooldown.clear()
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
