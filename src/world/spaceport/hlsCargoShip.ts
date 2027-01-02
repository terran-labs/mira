import * as T from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import {
  HLS_ELEVATOR_LENGTH,
  HLS_ELEVATOR_OFFSET_Z,
  HLS_ELEVATOR_TOP_Y,
  HLS_ELEVATOR_WIDTH,
} from './elevator'
import { Metalwork, tau, type Detail, type Ground } from './metalwork'
import { canonical, type HlsSite, type PortSite } from './site'

/** Secondary Parked Mars Cargo / HLS Starship geometric constants (HLS-local metres, +Z faces plaza). */
export const HLS_HEIGHT = 50
export const HLS_RADIUS = 4.5
export const HLS_BAY_FLOOR_Y = HLS_ELEVATOR_TOP_Y
export const HLS_BAY_HEIGHT = 5.4
export const HLS_BAY_WIDTH = 6.2
export const HLS_BAY_DEPTH = 6.8
export const HLS_CRANE_Y = HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT + 0.55
export const HLS_RAIL_Z = 4.68
export const HLS_RAIL_HALF_X = 3.1

export interface HlsCargoShipVisuals {
  readonly root: T.Group
  readonly hull: T.Mesh
  readonly basket: T.Mesh
  readonly cables: T.Mesh
  readonly meshes: readonly T.Mesh[]
  updateLift(deckY: number): void
  dispose(): void
}

/**
 * Build the secondary parked Mars Cargo / HLS Starship on its grounded concrete blast apron,
 * complete with 4 anchored landing legs, open illuminated upper cargo bay garage, overhead
 * winch crane gantry, dual exterior hull guide rails, moving rover/crew winch basket, and
 * dynamically tensioned steel winch cables.
 */
export function buildHlsCargoShip(
  hls: HlsSite,
  ground: Ground = () => 0,
  detail: Detail = 'middle',
): HlsCargoShipVisuals {
  const m = new Metalwork()
  const near = detail === 'near', far = detail === 'far'
  const n = near ? 48 : far ? 16 : 32
  const rApron = hls.apronRadius
  const skirtY = Math.min(-4, hls.skirtBottom)

  // 1. Grounded concrete cargo blast apron with buried perimeter skirt & zero-lip transition.
  const segs = far ? 16 : 32
  m.turn('stone', [[rApron, 0.02], [0, 0.02]], segs, 0, tau, 0, 0)
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * tau
    const a1 = ((i + 1) / segs) * tau
    const ix0 = rApron * Math.sin(a0), iz0 = rApron * Math.cos(a0)
    const ix1 = rApron * Math.sin(a1), iz1 = rApron * Math.cos(a1)
    const ox0 = (rApron + 4.5) * Math.sin(a0), oz0 = (rApron + 4.5) * Math.cos(a0)
    const ox1 = (rApron + 4.5) * Math.sin(a1), oz1 = (rApron + 4.5) * Math.cos(a1)
    const gy0 = Math.min(-0.15, ground(hls.x + ox0, hls.z + oz0) - 0.22)
    const gy1 = Math.min(-0.15, ground(hls.x + ox1, hls.z + oz1) - 0.22)
    m.face('stone', [ox0, gy0, oz0], [ox1, gy1, oz1], [ix1, 0.02, iz1], [ix0, 0.02, iz0])
    m.face('iron', [ox0, skirtY, oz0], [ox1, skirtY, oz1], [ox1, gy1, oz1], [ox0, gy0, oz0])
  }
  // High-contrast blast pad hazard ring & winch docking markings.
  if (!far) {
    m.turn('copper', [[10.4, 0.03], [9.95, 0.03]], segs, 0, tau, 0, 0)
    m.box('enamel', [0, 0.03, HLS_ELEVATOR_OFFSET_Z], [HLS_ELEVATOR_WIDTH + 0.9, 0.03, HLS_ELEVATOR_LENGTH + 0.9])
    m.box('iron', [0, 0.04, HLS_ELEVATOR_OFFSET_Z], [HLS_ELEVATOR_WIDTH + 0.4, 0.03, HLS_ELEVATOR_LENGTH + 0.4])
  }

  // 2. Full 50 m procedural stainless-steel Mars Cargo / HLS Starship hull.
  // Lower thrust skirt & cylindrical barrel up to the open upper cargo bay floor (y = 3.2..34.0 m).
  const lowerBarrel: [number, number][] = [
    [HLS_RADIUS, 3.2],
    [HLS_RADIUS, 10],
    [HLS_RADIUS, 18],
    [HLS_RADIUS, 26],
    [HLS_RADIUS, HLS_BAY_FLOOR_Y],
  ]
  m.turn('steel', lowerBarrel, n, 0, tau)
  // Engine skirt bulkhead & 6 landing Raptor bells underneath (y = 1.9..3.4 m).
  m.turn('iron', [[0, 3.4], [4.25, 3.4], [HLS_RADIUS, 3.2]], n)
  for (let i = 0; i < 6; i++) {
    const a = (i * tau) / 6
    const r = i % 2 ? 0.68 : 1.18
    const d = i % 2 ? 1.2 : 2.7
    const ex = Math.sin(a) * d, ez = Math.cos(a) * d
    m.turn('iron', [[r, 2.0], [r * 0.62, 3.35]], far ? 8 : 14, 0, tau, ex, ez)
    m.turn('coal', [[0, 3.25], [r * 0.58, 3.25], [r * 0.9, 2.0], [r, 2.0]], far ? 8 : 14, 0, tau, ex, ez)
  }

  // Upper cargo-bay level hull shell (leaves forward +Z cargo bay garage doorway WIDE OPEN!).
  // Open arc spans -0.78 rad to +0.78 rad around +Z; solid stainless steel wraps the rear 270 deg.
  const openHalfArc = 0.78
  const bayTopY = HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT
  m.turn('steel', [[HLS_RADIUS, HLS_BAY_FLOOR_Y], [HLS_RADIUS, bayTopY]], Math.round(n * 0.75), openHalfArc, tau - 2 * openHalfArc)
  // Ogive nosecone above the cargo bay (y = 39.4..50.0 m).
  const nose: [number, number][] = [
    [HLS_RADIUS, bayTopY],
    [4.28, 41.8],
    [3.82, 44.0],
    [3.12, 46.0],
    [2.22, 47.6],
    [1.3, 48.9],
    [0.52, 49.7],
    [0, HLS_HEIGHT],
  ]
  m.turn('steel', nose, n, 0, tau)
  if (!far) {
    // Circumferential weld seams & lunar/Mars thermal white-enamel upper crew deck band.
    for (let y = 5; y < HLS_BAY_FLOOR_Y; y += 2.6) {
      m.turn('weld', [[HLS_RADIUS + 0.015, y - 0.025], [HLS_RADIUS + 0.025, y], [HLS_RADIUS + 0.015, y + 0.025]], n)
    }
    m.turn('enamel', [[4.32, 41.6], [3.95, 43.4]], n)
    // Recessed crew deck observation windows above the cargo bay.
    for (let i = -3; i <= 3; i++) {
      const a = i * 0.22
      m.turn('window', [[4.25, 41.9], [4.1, 42.85]], 4, a - 0.08, 0.16)
      m.turn('warm', [[4.27, 42.0], [4.25, 42.12]], 4, a - 0.06, 0.12)
    }
    // High-mounted Mars HLS thrusters (radial attitude pods around y = 30.5 m).
    for (let i = 0; i < 6; i++) {
      const a = (i + 0.5) * (tau / 6)
      if (Math.abs(Math.sin(a)) < 0.4 && Math.cos(a) > 0) continue
      m.box('iron', [Math.sin(a) * (HLS_RADIUS + 0.32), 30.8, Math.cos(a) * (HLS_RADIUS + 0.32)], [0.65, 1.35, 0.65], a)
      m.box('copper', [Math.sin(a) * (HLS_RADIUS + 0.48), 30.25, Math.cos(a) * (HLS_RADIUS + 0.48)], [0.45, 0.35, 0.45], a)
    }
  }

  // 3. Four heavy deployed Mars landing legs anchored squarely onto the concrete blast apron.
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * (tau / 4)
    const s = Math.sin(a), c = Math.cos(a)
    const footR = 7.45
    const footX = s * footR, footZ = c * footR
    // Anchored steel footpad bolted into concrete apron.
    m.box('iron', [footX, 0.24, footZ], [1.9, 0.46, 2.2], a)
    m.box('copper', [footX, 0.52, footZ], [1.3, 0.16, 1.5], a)
    // Primary telescoping main strut + twin A-frame lateral braces up to hull ring at y = 11.2 m.
    m.beam('iron', [footX, 0.45, footZ], [s * 4.45, 11.4, c * 4.45], 0.68, 0.68)
    m.beam('satin', [footX, 0.5, footZ], [s * 4.48, 5.2, c * 4.48], 0.44, 0.44)
    if (!far) {
      const tx = -c * 1.15, tz = s * 1.15
      m.beam('rib', [footX, 0.7, footZ], [s * 4.4 + tx, 7.6, c * 4.4 + tz], 0.3)
      m.beam('rib', [footX, 0.7, footZ], [s * 4.4 - tx, 7.6, c * 4.4 - tz], 0.3)
      m.box('frame', [s * 4.65, 11.3, c * 4.65], [1.2, 1.6, 0.8], a)
    }
  }

  // 4. Open Upper Cargo Bay Garage (y = 34.0..39.4 m) with warm amber interior bay lighting.
  const bayHalfW = HLS_BAY_WIDTH * 0.5
  const bayBackZ = 4.2 - HLS_BAY_DEPTH
  const bayMidZ = (4.75 + bayBackZ) * 0.5
  const bayLen = 4.75 - bayBackZ
  // Solid walkable/drivable interior cargo deck floor & ceiling.
  m.box('iron', [0, HLS_BAY_FLOOR_Y - 0.35, bayMidZ], [HLS_BAY_WIDTH + 0.6, 0.7, bayLen])
  m.box('satin', [0, HLS_BAY_FLOOR_Y - 0.01, bayMidZ], [HLS_BAY_WIDTH - 0.2, 0.04, bayLen - 0.1])
  m.box('iron', [0, bayTopY + 0.25, bayMidZ], [HLS_BAY_WIDTH + 0.6, 0.5, bayLen])
  // Interior cargo bay walls (left, right, back) + warm amber overhead & floor bay lights.
  for (const sx of [-1, 1]) {
    m.box('satin', [sx * (bayHalfW + 0.18), HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT * 0.5, bayMidZ], [0.36, HLS_BAY_HEIGHT, bayLen])
    m.box('warm', [sx * (bayHalfW - 0.12), HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT - 0.35, bayMidZ], [0.16, 0.22, bayLen - 0.6])
    m.box('warm', [sx * (bayHalfW - 0.3), HLS_BAY_FLOOR_Y + 0.05, bayMidZ], [0.14, 0.06, bayLen - 0.6])
    // Open clamshell cargo bay doors hinged cleanly outward on left & right of bay mouth.
    m.box('satin', [sx * (bayHalfW + 1.15), HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT * 0.5, 4.75], [0.24, HLS_BAY_HEIGHT - 0.2, 2.3], sx * 0.38)
    m.box('copper', [sx * (bayHalfW + 0.35), HLS_BAY_FLOOR_Y + 1.2, 4.55], [0.5, 0.26, 0.6])
    m.box('copper', [sx * (bayHalfW + 0.35), bayTopY - 1.2, 4.55], [0.5, 0.26, 0.6])
  }
  m.box('iron', [0, HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT * 0.5, bayBackZ], [HLS_BAY_WIDTH + 0.4, HLS_BAY_HEIGHT, 0.38])
  m.box('warm', [0, HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT * 0.65, bayBackZ + 0.24], [HLS_BAY_WIDTH - 1.4, 0.32, 0.1])
  m.box('warm', [0, bayTopY - 0.08, bayMidZ], [HLS_BAY_WIDTH - 1.8, 0.14, bayLen - 1.4])

  // 5. Top Winch Crane Gantry Frame overhanging the exterior lift basket (y = HLS_CRANE_Y).
  const gantryZEnd = HLS_ELEVATOR_OFFSET_Z + HLS_ELEVATOR_LENGTH * 0.5 + 0.35
  const gantryLen = gantryZEnd - 3.6
  const gantryMidZ = (3.6 + gantryZEnd) * 0.5
  for (const sx of [-1, 1]) {
    const gx = sx * HLS_RAIL_HALF_X
    m.box('frame', [gx, HLS_CRANE_Y, gantryMidZ], [0.46, 0.56, gantryLen])
    m.beam('iron', [gx, bayTopY + 1.6, 3.8], [gx, HLS_CRANE_Y + 0.1, gantryZEnd - 1.2], 0.34)
    if (!far) {
      m.wheel(gx, HLS_CRANE_Y - 0.15, HLS_ELEVATOR_OFFSET_Z - HLS_ELEVATOR_LENGTH * 0.42, 12)
      m.wheel(gx, HLS_CRANE_Y - 0.15, HLS_ELEVATOR_OFFSET_Z + HLS_ELEVATOR_LENGTH * 0.42, 12)
    }
  }
  m.box('iron', [0, HLS_CRANE_Y, gantryZEnd - 0.3], [HLS_RAIL_HALF_X * 2 + 0.6, 0.52, 0.52])
  m.box('ice', [0, HLS_CRANE_Y + 0.36, gantryZEnd - 0.3], [HLS_RAIL_HALF_X * 1.4, 0.16, 0.16])

  // 6. Dual Vertical Exterior Hull Guide Rails running down the stainless-steel flank (y = 0..HLS_CRANE_Y).
  const railH = HLS_CRANE_Y
  for (const sx of [-1, 1]) {
    const rx = sx * HLS_RAIL_HALF_X
    m.box('iron', [rx, railH * 0.5, HLS_RAIL_Z], [0.38, railH, 0.42])
    m.box('steel', [rx, railH * 0.5, HLS_RAIL_Z + 0.24], [0.16, railH, 0.16])
    // Structural standoff brackets anchoring the guide rails cleanly to Starship's barrel every 4.5 m.
    for (let y = 4.5; y < HLS_BAY_FLOOR_Y; y += 4.5) {
      m.beam('frame', [rx, y, HLS_RAIL_Z - 0.1], [sx * 2.55, y, 3.65], 0.26)
      if (!far) m.box('warm', [rx + sx * 0.22, y, HLS_RAIL_Z + 0.15], [0.1, 0.22, 0.14])
    }
    // Anchored concrete/steel base pedestals for both vertical rails.
    m.box('stone', [rx, (skirtY + 0.3) * 0.5, HLS_RAIL_Z], [1.1, 0.3 - skirtY, 1.2])
  }

  const hull = m.mesh('Mars HLS cargo Starship')

  // 7. Working Exterior Rail-and-Winch Cargo/Rover Elevator Basket (top deck at local y = 0).
  const bm = new Metalwork()
  const bw = HLS_ELEVATOR_WIDTH, bl = HLS_ELEVATOR_LENGTH
  const bhw = bw * 0.5, bhl = bl * 0.5
  bm.box('iron', [0, -0.45, 0], [bw, 0.9, bl])
  bm.box('satin', [0, -0.015, 0], [bw - 0.4, 0.04, bl - 0.3])
  // Rear guide-rail carriage shoes sliding directly along the dual hull tracks.
  for (const sx of [-1, 1]) {
    bm.box('frame', [sx * (bhw - 0.14), 0.42, 0], [0.28, 0.84, bl - 0.3])
    bm.box('iron', [sx * HLS_RAIL_HALF_X, 1.4, -bhl - 0.12], [0.5, 3.4, 0.55])
    if (!far) {
      bm.box('ice', [sx * (bhw - 0.24), 0.68, 0], [0.08, 0.14, bl - 1.0])
    }
  }
  // Open overhead winch spreader frame (clearance 3.6 m > Leviathan 3.1 m).
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      bm.box('iron', [sx * (bhw - 0.14), 1.85, sz * (bhl - 0.28)], [0.24, 3.7, 0.24])
    }
    bm.box('frame', [sx * (bhw - 0.14), 3.75, 0], [0.28, 0.28, bl - 0.3])
  }
  bm.box('copper', [0, -0.04, bhl - 0.12], [bw - 0.6, 0.1, 0.24])
  bm.box('copper', [0, -0.04, -bhl + 0.12], [bw - 0.6, 0.1, 0.24])
  if (!far) {
    bm.box('warm', [0, 3.62, bhl - 0.28], [bw - 1.2, 0.12, 0.14])
    bm.box('warm', [0, 3.62, -bhl + 0.28], [bw - 1.2, 0.12, 0.14])
  }
  const basket = bm.mesh('HLS flank winch elevator basket')
  basket.position.set(0, 0.22, HLS_ELEVATOR_OFFSET_Z)

  // 8. Four thin visible steel winch cables of unit height (0 to -1), scaled dynamically each frame.
  const cm = new Metalwork()
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      cm.box('steel', [sx * (bhw - 0.14), -0.5, sz * (bhl - 0.35)], [0.075, 1.0, 0.075])
    }
  }
  const cables = cm.mesh('HLS winch cables')
  cables.position.set(0, HLS_CRANE_Y, HLS_ELEVATOR_OFFSET_Z)

  const root = new T.Group()
  root.name = 'Parked Mars HLS Cargo Starship'
  root.position.set(hls.x, hls.y, hls.z)
  root.rotation.y = hls.yaw
  root.add(hull, basket, cables)

  function updateLift(deckY: number) {
    basket.position.y = deckY
    const cableTop = HLS_CRANE_Y
    const cableAttach = deckY + 3.75
    cables.scale.y = Math.max(0.15, cableTop - cableAttach)
  }
  updateLift(0.22)

  return {
    root,
    hull,
    basket,
    cables,
    meshes: [hull, basket, cables],
    updateLift,
    dispose() {
      root.removeFromParent()
      hull.geometry.dispose()
      basket.geometry.dispose()
      cables.geometry.dispose()
    },
  }
}

/** Static Rapier colliders for the grounded parked Mars HLS Cargo Starship:
 * concrete blast apron, landing legs, lower hull, walkable upper cargo bay interior
 * (floor, walls, ceiling flush with elevator top), and nosecone. */
export function hlsCargoCollision(world: RAPIER.World, site: PortSite, staged = false) {
  const hls = site.hls
  if (!hls) return { stand() {}, dispose() {} }
  const colliders: RAPIER.Collider[] = []
  const permanent: RAPIER.Collider[] = []
  const yaw = site.yaw + hls.yaw
  const rot = { x: 0, y: Math.sin(yaw * 0.5), z: 0, w: Math.cos(yaw * 0.5) }
  const cosH = Math.cos(hls.yaw), sinH = Math.sin(hls.yaw)

  function add(desc: RAPIER.ColliderDesc, lx: number, ly: number, lz: number) {
    const px = hls!.x + cosH * lx + sinH * lz
    const pz = hls!.z - sinH * lx + cosH * lz
    const q = canonical(site, { x: px, y: hls!.y + ly, z: pz })
    const c = world.createCollider(
      desc
        .setTranslation(q.x, q.y, q.z)
        .setRotation(rot)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.95)
        .setRestitution(0)
        .setEnabled(!staged),
    )
    if (staged) permanent.push(c)
    colliders.push(c)
    return c
  }

  const D = RAPIER.ColliderDesc
  // Grounded concrete cargo apron deck collider (top flush at y = 0.02 m, buried deep below).
  const apronThick = Math.max(2, -hls.skirtBottom * 0.5)
  add(D.cylinder(apronThick, hls.apronRadius), 0, 0.02 - apronThick, 0)

  // Lower stainless-steel hull barrel below the upper cargo bay (y = 2.0..33.4 m).
  add(D.cylinder(15.7, HLS_RADIUS), 0, 17.7, 0)

  // Four landing leg footpads & lower braces.
  for (let i = 0; i < 4; i++) {
    const a = (i + 0.5) * (tau / 4)
    add(D.cuboid(1.1, 1.8, 1.1), Math.sin(a) * 6.8, 1.8, Math.cos(a) * 6.8)
  }

  // Walkable/drivable Upper Cargo Bay Interior (floor top flush at HLS_BAY_FLOOR_Y = 34.0 m!).
  const bayBackZ = 4.2 - HLS_BAY_DEPTH
  const bayMidZ = (4.75 + bayBackZ) * 0.5
  const bayHalfL = (4.75 - bayBackZ) * 0.5
  const bayHalfW = HLS_BAY_WIDTH * 0.5
  // Interior cargo deck floor.
  add(D.cuboid(bayHalfW + 0.3, 0.35, bayHalfL), 0, HLS_BAY_FLOOR_Y - 0.35, bayMidZ)
  // Interior cargo bay ceiling.
  add(D.cuboid(bayHalfW + 0.3, 0.35, bayHalfL), 0, HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT + 0.35, bayMidZ)
  // Interior cargo bay left, right, and back walls (leaving +Z mouth wide open to the flank winch!).
  for (const sx of [-1, 1]) {
    add(D.cuboid(0.28, HLS_BAY_HEIGHT * 0.5, bayHalfL), sx * (bayHalfW + 0.28), HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT * 0.5, bayMidZ)
  }
  add(D.cuboid(bayHalfW + 0.3, HLS_BAY_HEIGHT * 0.5, 0.3), 0, HLS_BAY_FLOOR_Y + HLS_BAY_HEIGHT * 0.5, bayBackZ)

  // Upper nosecone collider above cargo bay (y = 39.8..50.0 m).
  add(D.cone(5.1, HLS_RADIUS * 0.96), 0, 44.9, 0)

  return {
    stand() {
      for (const c of permanent) c.setEnabled(true)
    },
    dispose() {
      for (const c of colliders) world.removeCollider(c, true)
      colliders.length = 0
      permanent.length = 0
    },
  }
}
