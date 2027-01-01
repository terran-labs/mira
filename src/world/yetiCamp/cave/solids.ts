/**
 * Physics colliders & bot obstacle circles for the interior Yeti cave village (#1272).
 *
 * Keeps the main cavern drive-through lane and wide central hearth plaza 100% clear so vehicles
 * cruise smoothly into the grand Yeti cavern hall, around the interior fire, and back out while
 * never clipping through perimeter huts, carved totem posts, or the interior stone hearth rim.
 */
import { Quaternion, Vector3 } from 'three/webgpu'
import { residentsOn } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, TIMBER_GROUPS, groups, RAPIER } from '../../../core/physics'
import { FLOOR_LIFT, floorAt, type CavernPlacement } from '../../terrain/caves/cavernShape'
import type { TerrainStaticObstacle } from '../../Terrain'
import { planApproachLamps } from './approachLamps'
import { entry, lodge, planInteriorVillage } from './layout'

const UP = new Vector3(0, 1, 0)

export function interiorVillageSolids(
  world: RAPIER.World,
  cavern: CavernPlacement,
  size: number,
  heightAt?: (x: number, z: number) => number,
  seed = 0,
) {
  const plan = planInteriorVillage(cavern)
  if (!plan) return null

  const { hearthX, hearthY, hearthZ, huts, posts } = plan
  const obstacles: TerrainStaticObstacle[] = []
  const pieces: { dx: number; dz: number; at: Vector3; collider: RAPIER.Collider; enabled: boolean }[] = []

  const addCylinder = (
    wx: number,
    wy: number,
    wz: number,
    halfH: number,
    radius: number,
    round = 0,
    rotation?: Quaternion,
    recordObstacle = true,
    collisionGroups = groups(GROUP_TERRAIN, GROUP_ALL),
    friction = 0.55,
  ) => {
    const dx = wx - hearthX, dz = wz - hearthZ
    const at = new Vector3(wx, wy + halfH, wz)
    const desc = round > 0
      ? RAPIER.ColliderDesc.roundCylinder(halfH, radius, round)
      : RAPIER.ColliderDesc.cylinder(halfH, radius)
    desc
      .setTranslation(at.x, at.y, at.z)
      .setCollisionGroups(collisionGroups)
      .setFriction(friction)
      .setRestitution(0)
      .setEnabled(false)
    if (rotation) desc.setRotation(rotation)
    const collider = world.createCollider(desc)
    pieces.push({ dx, dz, at, collider, enabled: false })
    if (recordObstacle) {
      obstacles.push({ x: wx, z: wz, radius: radius + round, topY: wy + 2 * halfH + round })
    }
  }

  // Central interior stone hearth rim: low rounded rim matching the outdoor hearth feel.
  addCylinder(hearthX, hearthY - 0.14, hearthZ, 0.14, 1.05, 0.22)

  addCylinder(plan.second.worldX, hearthY - .14, plan.second.worldZ, .14, 1.05, .22)

  // Keep bot avoidance conservative, but let a pedestrian actually cross
  // the threshold. Join thin wall segments with rounded ends at the jambs.
  for (const hut of huts) {
    const { half, depth, peak, wall } = lodge[hut.kind]
    const { scale, worldX, worldY, worldZ } = hut
    const yaw = Math.atan2(cavern.dirX, cavern.dirZ) + hut.yaw
    const rotation = new Quaternion().setFromAxisAngle(UP, yaw)
    const panel = (x: number, z: number, width: number, angle: number, bottom = -.15, top = wall) => {
      const at = new Vector3(x, (bottom + top) / 2, z).multiplyScalar(scale).applyQuaternion(rotation)
      at.add(new Vector3(worldX, worldY, worldZ))
      const desc = RAPIER.ColliderDesc.roundCuboid(width * scale / 2, (top - bottom) * scale / 2, .045, .055)
        .setTranslation(at.x, at.y, at.z).setRotation(new Quaternion().setFromAxisAngle(UP, yaw + angle))
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(.35).setEnabled(false)
      pieces.push({ dx: at.x - hearthX, dz: at.z - hearthZ, at, collider: world.createCollider(desc), enabled: false })
    }
    const jamb = entry.half + entry.beam
    let front = depth
    if (hut.kind === 'dome') {
      const gap = Math.asin(jamb / half), step = (2 * Math.PI - 2 * gap) / 12
      front = half * Math.cos(gap)
      for (let i = 0; i < 12; i++) {
        const a = gap + step * (i + .5), r = half * Math.cos(step / 2)
        panel(Math.sin(a) * r, Math.cos(a) * r, 2 * half * Math.sin(step / 2), a)
      }
    } else {
      panel(0, -depth, 2 * half, 0)
      for (const sign of [-1, 1]) {
        panel(sign * half, 0, 2 * depth, Math.PI / 2)
        panel(sign * (half + jamb) / 2, depth, half - jamb, 0)
      }
    }
    panel(0, front, 2 * jamb, 0, entry.height + .06)
    addCylinder(worldX, worldY + wall * scale, worldZ, (peak - wall) * scale / 2, half * scale, 0, undefined, false)
    obstacles.push({ x: worldX, z: worldZ, radius: hut.radius, topY: worldY + peak * scale })
  }

  // Flanking carved entrance & plaza totem lantern posts (standing timber round cylinders).
  const postBorder = 0.04
  for (const post of posts) {
    const halfH = Math.max(0.1, post.height * 0.45 - postBorder)
    const innerR = Math.max(0.05, post.radius - postBorder)
    addCylinder(
      post.worldX, post.worldY + postBorder, post.worldZ,
      halfH, innerR, postBorder, undefined, true, TIMBER_GROUPS, 0.05,
    )
  }

  // Exterior snow-approach lamp posts: tilted standing-timber round cylinder + buried rounded stone shoulder (#1351).
  const ground = heightAt ?? (() => floorAt(cavern, 0) + FLOOR_LIFT)
  const axis = new Vector3()
  for (const lamp of planApproachLamps(cavern, seed, ground)) {
    const trunkLen = Math.hypot(lamp.leanX, lamp.height, lamp.leanZ)
    const bury = 0.18
    const trunkBorder = 0.03
    const trunkInnerR = Math.max(0.04, lamp.postRadius - trunkBorder)
    const trunkHalfH = Math.max(0.1, (trunkLen + bury) * 0.5 - trunkBorder)
    axis.set(lamp.leanX, lamp.height, lamp.leanZ).normalize()
    const tilt = (lamp.leanX !== 0 || lamp.leanZ !== 0)
      ? new Quaternion().setFromUnitVectors(UP, axis)
      : undefined
    const mid = (trunkLen - bury) * 0.5
    const tx = lamp.worldX + axis.x * mid
    const ty = lamp.worldY + axis.y * mid
    const tz = lamp.worldZ + axis.z * mid
    addCylinder(
      tx, ty - trunkHalfH, tz,
      trunkHalfH, trunkInnerR, trunkBorder, tilt, false, TIMBER_GROUPS, 0.05,
    )

    // Bury the vertical flank of the stone cairn so tyres running over the base at full speed
    // only meet a low rounded stone shoulder (matching the outdoor hearth rim in yetiCamp/solids.ts).
    const cairnTop = Math.min(lamp.cairnHeight, 0.16)
    const cairnBorder = Math.min(0.22, lamp.cairnRadius * 0.5)
    const cairnHalfH = 0.06
    const cairnInnerR = Math.max(0.05, lamp.cairnRadius - cairnBorder)
    const cy = lamp.worldY + cairnTop - cairnHalfH - cairnBorder
    addCylinder(
      lamp.worldX, cy - cairnHalfH, lamp.worldZ,
      cairnHalfH, cairnInnerR, cairnBorder, undefined, false, groups(GROUP_TERRAIN, GROUP_ALL), 0.35,
    )

    obstacles.push({
      x: lamp.worldX,
      z: lamp.worldZ,
      radius: Math.max(lamp.cairnRadius, lamp.postRadius + Math.hypot(lamp.leanX, lamp.leanZ)),
      topY: lamp.worldY + lamp.height,
    })
  }

  // Activate colliders with generous margin around both interior hall and outermost approach lamps.
  const reach = pieces.reduce(
    (maxR, p) => Math.max(maxR, Math.abs(p.dx) + 28, Math.abs(p.dz) + 28),
    56,
  )

  let cx = hearthX, cz = hearthZ, pending = true
  const position = new Vector3(), rotation = new Quaternion(), at = new Vector3(), turn = new Quaternion()
  let nearby: RAPIER.RigidBody[] = [], arriving: RAPIER.RigidBody[] = []

  function overlaps(piece: RAPIER.Collider, onlyNew: boolean) {
    for (const body of arriving) {
      const present = nearby.includes(body)
      if (onlyNew && present) continue
      body.translation(position)
      body.rotation(rotation)
      for (let i = 0; i < body.numColliders(); i++) {
        const hull = body.collider(i)
        if (hull.isSensor() || !hull.isEnabled()) continue
        hull.translationWrtParent(at)
        hull.rotationWrtParent(turn)
        at.applyQuaternion(rotation).add(position)
        turn.premultiply(rotation)
        const contact = piece.contactShape(hull.shape, at, turn, 0)
        if (contact && contact.distance < (present ? 0 : -0.05)) return true
      }
    }
    return false
  }

  function syncColliders(player: RAPIER.RigidBody, movers: readonly RAPIER.RigidBody[]) {
    if (residentsOn.value <= 0) {
      if (nearby.length || !pending) {
        for (const p of pieces) if (p.enabled) { p.collider.setEnabled(false); p.enabled = false }
        nearby.length = 0
        pending = true
      }
      return
    }
    let nextX = cx, nextZ = cz, inspect = pending
    arriving.length = 0
    for (let i = -1; i < movers.length; i++) {
      const body = i < 0 ? player : movers[i]
      body.translation(position)
      const tx = nearestImage(hearthX, position.x, size)
      const tz = nearestImage(hearthZ, position.z, size)
      if (i === -1) { nextX = tx; nextZ = tz }
      if (Math.abs(tx - position.x) > reach || Math.abs(tz - position.z) > reach) continue
      if (!arriving.length) { nextX = tx; nextZ = tz }
      arriving.push(body)
      if (!nearby.includes(body)) inspect = true
    }
    if (nextX !== cx || nextZ !== cz) {
      cx = nextX
      cz = nextZ
      for (const p of pieces) {
        p.at.x = cx + p.dx
        p.at.z = cz + p.dz
        p.collider.setTranslation(p.at)
      }
    }
    if (!inspect && nearby.length === arriving.length) return
    pending = false
    for (const piece of pieces) {
      if (piece.enabled && !arriving.length) continue
      const enable = !overlaps(piece.collider, piece.enabled)
      if (!enable) pending = true
      if (enable !== piece.enabled) {
        piece.collider.setEnabled(enable)
        piece.enabled = enable
      }
    }
    const previous = nearby
    nearby = arriving
    arriving = previous
  }

  return {
    get obstacles() { return residentsOn.value > 0 ? obstacles : undefined },
    syncColliders,
    dispose() {
      for (const { collider } of pieces) if (collider.isValid()) world.removeCollider(collider, true)
      nearby.length = 0
      arriving.length = 0
    },
  }
}
