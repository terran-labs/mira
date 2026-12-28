import { Quaternion, Vector3 } from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER, TIMBER_GROUPS } from '../../core/physics'
import { DOOR_HALF_WIDTH, type BigfootHomeSite, type Facing } from './bigfootHomeSite'
import type { TerrainStaticObstacle } from '../Terrain'

/** The whole recess is occupied. Use one solid across both doorposts
 * so there is no gap a driver could wedge a vehicle into. */
export function homeSolids(world: RAPIER.World, size: number, site: BigfootHomeSite) {
  const pieces: { p: Facing; collider: RAPIER.Collider; at: Vector3; enabled: boolean }[] = []
  const obstacles: TerrainStaticObstacle[] = []
  const up = new Vector3(0,1,0)
  function add(p: Facing, width: number, bottom: number, top: number, depth: number, bevel: number, mask: number) {
    const at = new Vector3(p.x,p.y+(top+bottom)/2,p.z)
    const rotation = new Quaternion().setFromAxisAngle(up,Math.atan2(p.dx,p.dz))
    const half = (top-bottom)/2
    const shape = RAPIER.ColliderDesc.roundCuboid(width-bevel,half-bevel,depth-bevel,bevel)
    const collider = world.createCollider(shape.setTranslation(at.x,at.y,at.z).setRotation(rotation)
      .setCollisionGroups(mask).setFriction(.68).setEnabled(false))
    pieces.push({ p, collider, at, enabled:false })
    for (let i=-2;i<=2;i++) obstacles.push({
      x:p.x+p.dz*i*width*.36, z:p.z-p.dx*i*width*.36, radius:depth, topY:p.y+top,
    })
  }
  const { hollow, log } = site
  if (hollow) {
    add(hollow,DOOR_HALF_WIDTH,-1.12,3.38,.8,.54,TIMBER_GROUPS)
    // The old trunk already has a solid core. Round the wider base into
    // it so neither shoulder has a slot between the tree and the jamb.
    add({ ...hollow, ...hollow.skirt },2.46,-1.35,3.7,2.48,2.35,TIMBER_GROUPS)
  }
  add(log,1.56,-.09,.91,.51,.33,groups(GROUP_TERRAIN,GROUP_ALL))

  const position = new Vector3(), rotation = new Quaternion(), at = new Vector3(), turn = new Quaternion()
  let close: RAPIER.RigidBody[] = [], next: RAPIER.RigidBody[] = []
  // A load or a world change can restore a car before its hull has
  // caught up with its body. Check in the body's current frame.
  function occupied(collider: RAPIER.Collider, active: boolean) {
    for (const body of next) {
      if (active && close.includes(body)) continue
      body.translation(position)
      body.rotation(rotation)
      for (let i=0;i<body.numColliders();i++) {
        const hull = body.collider(i)
        if (hull.isSensor() || !hull.isEnabled()) continue
        hull.translationWrtParent(at)
        hull.rotationWrtParent(turn)
        at.applyQuaternion(rotation).add(position)
        turn.premultiply(rotation)
        const hit = collider.contactShape(hull.shape,at,turn,0)
        if (hit && hit.distance < (active ? -.05 : 0)) return true
      }
    }
    return false
  }

  function syncColliders(player: RAPIER.RigidBody, movers: readonly RAPIER.RigidBody[]) {
    next.length = 0
    let x = log.x, z = log.z, arrived = false
    for (let i=-1;i<movers.length;i++) {
      const body = i<0 ? player : movers[i]
      body.translation(position)
      const tx = nearestImage(log.x,position.x,size), tz = nearestImage(log.z,position.z,size)
      if (Math.abs(tx-position.x)>96 || Math.abs(tz-position.z)>96) continue
      if (!next.length) { x = tx; z = tz }
      next.push(body)
      if (!close.includes(body)) arrived = true
    }
    for (const piece of pieces) {
      const { p, at, collider } = piece
      const px = p.x+(x-log.x), pz = p.z+(z-log.z)
      if (at.x !== px || at.z !== pz) {
        at.x = px
        at.z = pz
        collider.setTranslation(at)
      }
      if (piece.enabled && !arrived) continue
      const enable = !occupied(collider,piece.enabled)
      if (piece.enabled !== enable) {
        collider.setEnabled(enable)
        piece.enabled = enable
      }
    }
    const prior = close
    close = next
    next = prior
  }
  return {
    obstacles, syncColliders,
    dispose() {
      for (const { collider } of pieces) if (collider.isValid()) world.removeCollider(collider,true)
      pieces.length = close.length = next.length = 0
    },
  }
}
