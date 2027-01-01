import { Euler, Quaternion, Vector3 } from 'three/webgpu'
import { residentsOn } from '../../../shared/faunaParams'
import { nearestImage } from '../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'
import type { HarpSite } from '../creatures/glacialFauna/yetiHarpWalk'
import { keystoneCelebrationFor } from '../creatures/celebrations'
import type { TerrainStaticObstacle } from '../Terrain'
import { activeFestiveStructures, FESTIVE_CAMP_LAYOUT } from './celebration'
import { DRUM } from './drumSite'
import { HARP_SIZE, HARP_TOPS } from './iceHarpShape'
import { rackEnds, rackX, railX, railZ, shelterBack, shelterFront, signHeight, sleds, stakes, stoneX, stoneZ } from './layout'

/** Local +Z points out of the arch toward the visitor. The planner reserves
 * the centre 1.6 m for the fire and the outer 5.6 to 9.5 m for furniture. */
export function campSolids(world: RAPIER.World, site: YetiGathering, size: number, ground: (x: number, z: number) => number, harp?: HarpSite) {
  const { hearth, approach } = site
  const yaw = Math.atan2(approach.x, approach.z)
  type SolidPiece = { dx: number; dz: number; at: Vector3; collider: RAPIER.Collider; enabled: boolean }
  const baseObstacles: TerrainStaticObstacle[] = []
  const basePieces: SolidPiece[] = []
  const festiveObstacles: TerrainStaticObstacle[] = []
  const festivePieces: SolidPiece[] = []
  let combinedObstacles: TerrainStaticObstacle[] = baseObstacles
  let activeFestiveKey = ''
  let x = hearth.x, z = hearth.z, pending = true

  function addTo(
    targetPieces: SolidPiece[],
    targetObstacles: TerrainStaticObstacle[],
    shape: RAPIER.ColliderDesc,
    lx: number,
    ly: number,
    lz: number,
    angle = 0,
    pitch = 0,
    roll = 0,
  ) {
    const dx = lx * approach.z + lz * approach.x, dz = lz * approach.z - lx * approach.x
    const at = new Vector3(x + dx, 0, z + dz)
    at.y = ground(hearth.x + dx, hearth.z + dz) + ly
    const turn = new Quaternion().setFromEuler(new Euler(pitch, yaw + angle, roll, 'YXZ'))
    const collider = world.createCollider(shape.setTranslation(at.x, at.y, at.z).setRotation(turn)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(.55).setEnabled(false))
    targetPieces.push({ dx, dz, at, collider, enabled: false })
    // Steering uses circles in the original tile. The physics copy moves at the seam.
    const hull = shape.shape
    const ox = hearth.x + dx, oz = hearth.z + dz
    if (hull instanceof RAPIER.Cuboid) {
      const { x: hx, y: hy, z: hz } = hull.halfExtents
      const radius = Math.hypot(hx, hz) + hy * (Math.abs(Math.sin(roll)) + Math.abs(Math.sin(pitch)))
      targetObstacles.push({ x: ox, z: oz, radius, topY: at.y + hy + hx * Math.abs(Math.sin(roll)) + hz * Math.abs(Math.sin(pitch)) })
    } else if (hull instanceof RAPIER.Cylinder || hull instanceof RAPIER.RoundCylinder) {
      const rim = hull instanceof RAPIER.RoundCylinder ? hull.borderRadius : 0
      const radius = hull.radius + rim + hull.halfHeight * Math.abs(Math.sin(roll))
      targetObstacles.push({ x: ox, z: oz, radius, topY: at.y + hull.halfHeight + rim })
    }
  }
  const add = (shape: RAPIER.ColliderDesc, lx: number, ly: number, lz: number, angle = 0, pitch = 0, roll = 0) =>
    addTo(basePieces, baseObstacles, shape, lx, ly, lz, angle, pitch, roll)
  const addFestive = (shape: RAPIER.ColliderDesc, lx: number, ly: number, lz: number, angle = 0, pitch = 0, roll = 0) =>
    addTo(festivePieces, festiveObstacles, shape, lx, ly, lz, angle, pitch, roll)
  const allPieces = function* () {
    for (const p of basePieces) yield p
    for (const p of festivePieces) yield p
  }
  function clearFestive() {
    for (const { collider } of festivePieces) if (collider.isValid()) world.removeCollider(collider, true)
    festivePieces.length = 0
    festiveObstacles.length = 0
    combinedObstacles = baseObstacles
    activeFestiveKey = ''
  }
  function syncFestive(): boolean {
    const active = activeFestiveStructures(keystoneCelebrationFor('glacial-yeti'))
    const key = active.join(',')
    if (key === activeFestiveKey) return false
    clearFestive()
    if (!active.length) return true
    const { presentHut, leftTent, rightTent, starTree, snowYeti } = FESTIVE_CAMP_LAYOUT
    // Snug solid colliders gated 1-to-1 by `activeFestiveStructures(cycle)` so holidays without
    // a present hut (Holi, Vesak, Midsummer, Obon, Dia de los Muertos) never spawn an invisible collider.
    for (const kind of active) {
      if (kind === 'presentHut') {
        addFestive(RAPIER.ColliderDesc.cuboid(presentHut.halfW - .03, presentHut.height * .48, presentHut.halfD),
          presentHut.x, presentHut.height * .46, presentHut.z, presentHut.angle)
      } else if (kind === 'leftTent') {
        addFestive(RAPIER.ColliderDesc.cylinder(leftTent.height * .45, leftTent.radius - .06),
          leftTent.x, leftTent.height * .43, leftTent.z)
      } else if (kind === 'rightTent') {
        addFestive(RAPIER.ColliderDesc.cylinder(rightTent.height * .45, rightTent.radius - .06),
          rightTent.x, rightTent.height * .43, rightTent.z)
      } else if (kind === 'starTree') {
        addFestive(RAPIER.ColliderDesc.cylinder(starTree.height * .48, starTree.radius),
          starTree.x, starTree.height * .46, starTree.z)
      } else if (kind === 'snowYeti') {
        addFestive(RAPIER.ColliderDesc.cylinder(snowYeti.height * .48, snowYeti.radius),
          snowYeti.x, snowYeti.height * .46, snowYeti.z)
      }
    }
    combinedObstacles = [...baseObstacles, ...festiveObstacles]
    activeFestiveKey = key
    pending = true
    return true
  }
  if (site.seats[DRUM.player]) add(RAPIER.ColliderDesc.cylinder(DRUM.head / 2, DRUM.radius), DRUM.x, DRUM.head / 2, DRUM.z)
  const box = RAPIER.ColliderDesc.cuboid
  const mid = (shelterFront + shelterBack) / 2, half = (shelterFront - shelterBack) / 2
  // Back, two uprights, two sloped shoulders and the crown. Leave the mouth open.
  add(box(2.28, 1.36, .10), 0, 1.16, shelterBack)
  for (const side of [-1, 1]) {
    add(box(.19, 1.03, half), side * 2.42, .80, mid, side * .16)
    add(box(.94, .14, half), side * 1.74, 2.18, mid, 0, -.18, -side * .83)
  }
  add(box(1.23, .14, half), 0, 2.89, mid, 0, -.29)
  for (const { size: s, across, along, angle } of sleds) {
    const top = s === 1 ? .62 : .28
    add(box(.66 * s, (top + .18) / 2, 1.51 * s), across, (top - .18) / 2, along, angle)
  }
  const post = (x: number, z: number, h: number, r: number) =>
    add(RAPIER.ColliderDesc.cylinder(h / 2 + .08, r), x, h / 2 - .08, z)
  for (const [x, z, h] of stakes) post(x, z, h, .085)
  for (const z of rackEnds) for (const side of [-1, 1]) {
    add(RAPIER.ColliderDesc.cylinder(1.14, .065), rackX + side * .27, .97, z, 0, 0, side * .27)
  }
  for (const side of [-1, 1]) {
    post(railX(side * .84), railZ(side * .84), signHeight + .15, .07)
    post(stoneX(side), stoneZ(side), 1.40 - side * .16, .40)
  }
  if (harp) {
    // The sled and its blades are one wall. Nothing of the frost before it is solid.
    const dx = harp.x - hearth.x, dz = harp.z - hearth.z, tall = HARP_TOPS[HARP_TOPS.length - 2].y / 2 + .05
    add(box(HARP_SIZE.width / 2 - .06, tall, .17), dx * approach.z - dz * approach.x, tall - .1, dx * approach.x + dz * approach.z,
      Math.atan2(-harp.hx, -harp.hz) - yaw)
  }
  // Bury the vertical part of the rim. A wheel meets only the rounded shoulder.
  add(RAPIER.ColliderDesc.roundCylinder(.08, .94, .25), 0, -.14, 0)
  syncFestive()

  const position = new Vector3(), rotation = new Quaternion(), at = new Vector3(), turn = new Quaternion()
  let nearby: RAPIER.RigidBody[] = [], arriving: RAPIER.RigidBody[] = []
  // A saved vehicle can be placed before Rapier propagates its new pose to
  // the colliders. Compose each hull part from the body's current transform.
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
        // A tyre resting on the roof or a nose against a wall needs its
        // support. Let physics resolve shallow contact on arrival. Once a
        // piece is deferred, wait for the whole vehicle to leave it.
        const contact = piece.contactShape(hull.shape, at, turn, 0)
        if (contact && contact.distance < (present ? 0 : -.05)) return true
      }
    }
    return false
  }
  function syncColliders(player: RAPIER.RigidBody, movers: readonly RAPIER.RigidBody[]) {
    const festiveChanged = syncFestive()
    if (residentsOn.value <= 0) {
      if (nearby.length || !pending || festiveChanged) {
        for (const p of allPieces()) if (p.enabled) { p.collider.setEnabled(false); p.enabled = false }
        nearby.length = 0
        pending = true
      }
      return
    }
    let nextX = x, nextZ = z, inspect = pending || festiveChanged
    arriving.length = 0
    // keepSeam has already brought the other drivers into the player's tile.
    // Follow a distant mover too, even when the player is half a world away.
    for (let i = -1; i < movers.length; i++) {
      const body = i < 0 ? player : movers[i]
      body.translation(position)
      const tx = nearestImage(hearth.x, position.x, size), tz = nearestImage(hearth.z, position.z, size)
      if (i === -1) { nextX = tx; nextZ = tz }
      if (Math.abs(tx - position.x) > 40 || Math.abs(tz - position.z) > 40) continue
      if (!arriving.length) { nextX = tx; nextZ = tz }
      arriving.push(body)
      if (!nearby.includes(body)) inspect = true
    }
    if (nextX !== x || nextZ !== z) {
      x = nextX
      z = nextZ
      for (const p of allPieces()) {
        p.at.x = x + p.dx
        p.at.z = z + p.dz
        p.collider.setTranslation(p.at)
      }
    }
    if (!inspect && nearby.length === arriving.length) return
    // Only a new arrival may suppress an active piece. A driving collision
    // must stay solid, even on the step when another driver joins.
    pending = false
    for (const piece of allPieces()) {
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
    get obstacles() {
      syncFestive()
      return residentsOn.value > 0 ? combinedObstacles : undefined
    },
    syncColliders,
    dispose() {
      clearFestive()
      for (const { collider } of basePieces) if (collider.isValid()) world.removeCollider(collider, true)
      nearby.length = 0
      arriving.length = 0
    },
  }
}
