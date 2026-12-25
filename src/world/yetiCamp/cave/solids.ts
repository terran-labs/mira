/**
 * Physics colliders & bot obstacle circles for the interior Yeti cave village (#1272).
 *
 * Keeps the main cavern drive-through lane and wide central hearth plaza 100% clear so vehicles
 * cruise smoothly into the grand Yeti cavern hall, around the interior fire, and back out while
 * never clipping through perimeter huts, carved totem posts, or the interior stone hearth rim.
 */
import { Euler, Quaternion, Vector3 } from 'three/webgpu'
import { residentsOn } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../../core/physics'
import type { CavernPlacement } from '../../terrain/caves/cavernShape'
import type { TerrainStaticObstacle } from '../../Terrain'
import { planApproachRamp, planInteriorVillage } from './village'

export function interiorVillageSolids(
  world: RAPIER.World,
  cavern: CavernPlacement,
  size: number,
  heightAt?: (x: number, z: number) => number,
) {
  const plan = planInteriorVillage(cavern)
  if (!plan) return null

  const { hearthX, hearthY, hearthZ, huts, posts } = plan
  const obstacles: TerrainStaticObstacle[] = []
  const pieces: { dx: number; dz: number; at: Vector3; collider: RAPIER.Collider; enabled: boolean }[] = []
  let rampPiece: { dx: number; dz: number; at: Vector3; collider: RAPIER.Collider; enabled: boolean } | null = null

  const addCylinder = (wx: number, wy: number, wz: number, halfH: number, radius: number, round = 0) => {
    const dx = wx - hearthX, dz = wz - hearthZ
    const at = new Vector3(wx, wy + halfH, wz)
    const desc = round > 0
      ? RAPIER.ColliderDesc.roundCylinder(halfH, radius, round)
      : RAPIER.ColliderDesc.cylinder(halfH, radius)
    const collider = world.createCollider(
      desc
        .setTranslation(at.x, at.y, at.z)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.55)
        .setEnabled(false),
    )
    pieces.push({ dx, dz, at, collider, enabled: false })
    obstacles.push({ x: wx, z: wz, radius: radius + round, topY: wy + 2 * halfH + round })
  }

  // Central interior stone hearth rim: low rounded rim matching the outdoor hearth feel.
  addCylinder(hearthX, hearthY - 0.14, hearthZ, 0.14, 1.05, 0.22)

  // Perimeter Yeti huts: smooth circular footprint collars so vehicles glide gently past walls.
  for (const hut of huts) {
    addCylinder(hut.worldX, hut.worldY, hut.worldZ, 1.55 * hut.scale + hut.ledge / 2, hut.radius * (hut.ledge ? 1 : .92))
  }

  // Flanking carved entrance & plaza totem lantern posts.
  for (const post of posts) {
    addCylinder(post.worldX, post.worldY, post.worldZ, post.height * 0.45, post.radius)
  }

  // Drivable timber-cribbed entry causeway ramp collider (floor surface only; never an obstacle wall).
  const ramp = planApproachRamp(cavern, heightAt)
  if (ramp) {
    const halfThick = 0.55
    const midX = (ramp.startX + ramp.endX) * 0.5
    const midY = (ramp.startY + ramp.endY) * 0.5
    const midZ = (ramp.startZ + ramp.endZ) * 0.5
    const q = new Quaternion().setFromEuler(new Euler(-ramp.pitch, ramp.yaw, 0, 'YXZ'))
    // Shift center along downward deck normal so top face sits flush with the timber deck.
    const up = new Vector3(0, 1, 0).applyQuaternion(q)
    const atRamp = new Vector3(
      midX - up.x * halfThick,
      midY - up.y * halfThick,
      midZ - up.z * halfThick,
    )
    const collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(ramp.halfWidth, halfThick, ramp.slopeLen * 0.5 + 1.8)
        .setTranslation(atRamp.x, atRamp.y, atRamp.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.95)
        .setEnabled(false),
    )
    rampPiece = { dx: atRamp.x - hearthX, dz: atRamp.z - hearthZ, at: atRamp, collider, enabled: false }
  }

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
      if (rampPiece?.enabled) { rampPiece.collider.setEnabled(false); rampPiece.enabled = false }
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
      if (Math.abs(tx - position.x) > 56 || Math.abs(tz - position.z) > 56) continue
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
      if (rampPiece) {
        rampPiece.at.x = cx + rampPiece.dx
        rampPiece.at.z = cz + rampPiece.dz
        rampPiece.collider.setTranslation(rampPiece.at)
      }
    }
    if (rampPiece && !rampPiece.enabled) {
      rampPiece.collider.setEnabled(true)
      rampPiece.enabled = true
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
      if (rampPiece?.collider.isValid()) world.removeCollider(rampPiece.collider, true)
      for (const { collider } of pieces) if (collider.isValid()) world.removeCollider(collider, true)
      nearby.length = 0
      arriving.length = 0
    },
  }
}
