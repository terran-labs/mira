/**
 * A plant as a chain of rigid bands on one spring (issue 710).
 *
 * The owner, 14 December 2026, under a 5.4 m staghorn coral pressed flat as paper beside his
 * Omega: "These are supposed to have squishy, multi-jointed colliders, such as the mushrooms."
 * The mushrooms' contact (mushroomContact.ts) is two stem capsules and a rigid cap, posed along a
 * quadratic Bezier by one two-axis spring at the root (springFlora.ts). This is the same joint and
 * the same solver for any plant, cut from the plant's own drawn shape instead of a mushroom's
 * profile:
 *
 *  - The shape is cut into `bands` slices by height. Each slice is cut into `sectors` wedges about
 *    the plant's axis, and each wedge is the convex hull of the drawn vertices in it (the cap
 *    wedges of issue 625, applied up the whole plant). A forked coral keeps its fork: each arm
 *    falls in its own wedge, and no hull bridges the water between them.
 *  - Each band is a joint. Its pieces are posed as one rigid body at the curve's point and
 *    tangent for the band's middle (`sampleMushroomBend`, the mushrooms' own curve, run over the
 *    whole height). A section turns as it bends; it never squashes, so the plant keeps its volume
 *    however far it is pushed.
 *  - How firmly it resists and whether it is solid come from its size: the girth of its foot and
 *    the volume of its pieces, never its kind's name.
 *
 * Everything the hulls need is worked out once per drawn shape (the pieces are in the unit
 * shape's frame, and each plant's girth, height and yaw are affine, so a convex piece stays
 * convex): a plant waking in play hands Rapier finished convex meshes.
 */
import { ConvexHull } from 'three/addons/math/ConvexHull.js'
import * as THREE from 'three/webgpu'
import { Vector3 } from 'three/webgpu'
import { RAPIER } from '../../core/physics'
import { defineParam } from '../../../shared/params'
import { sampleMushroomBend } from './mushroomBend'

/**
 * Large plants bend on jointed spring colliders (issue 710). 0 is the game before it: the soft reef
 * is drawn bent by the sea's wake and pressed to a hull's keel, with no body of its own.
 */
export const plantChainContact = defineParam({
  id: 'world.plantChain', label: 'Large plants: jointed spring colliders', group: 'World', scope: 'world',
  default: 1, min: 0, max: 1, step: 1,
})
/** Bend at the tip, radians, at which a chained plant stops bending further. */
export const plantChainBend = defineParam({
  id: 'world.plantChainBend', label: 'Large plants: most bend at the tip (radians)', group: 'World', scope: 'world',
  default: 1.35, min: 0.3, max: 1.55, step: 0.05,
})
/** How hard a chained plant is to push over, against a mushroom of the same volume. */
export const plantChainResistance = defineParam({
  id: 'world.plantChainResistance', label: 'Large plants: resistance to a push', group: 'World', scope: 'world',
  default: 1, min: 0.2, max: 4, step: 0.05,
})
/**
 * Metres: a plant whose foot is at least this thick is solid, like a grown mushroom; a thinner one
 * is a sensor, like a young mushroom, and pushes back through the sea's drag instead.
 */
export const plantChainSolidGirth = defineParam({
  id: 'world.plantChainSolidGirth', label: 'Large plants: thinnest solid foot (metres)', group: 'World', scope: 'world',
  default: 0.12, min: 0, max: 1, step: 0.01,
})

/**
 * How readily a solid plant gives way to a vehicle pressing it: 0 never past where its spring
 * balances the push, 1 it is pressed over by the vehicle's weight and, once held, goes over to its
 * limit away from the vehicle. It stays solid either way.
 */
export const plantChainYield = defineParam({
  id: 'world.plantChainYield', label: 'Large plants: how readily they give way to a vehicle', group: 'World', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})

/** How hard a soft plant (a sensor chain: a fern stand) drags a vehicle pushing through it. 0 not at all. */
export const plantChainSoftDrag = defineParam({
  id: 'world.plantChainSoftDrag', label: 'Soft large plants: drag on a vehicle pushing through', group: 'World', scope: 'world',
  default: 1, min: 0, max: 3, step: 0.05,
})

/** Height slices and wedges per slice. Physics, so the same on every graphics level and every client. */
export const CHAIN_BANDS = 4
export const CHAIN_SECTORS = 4
/** Share of a band's height each band reaches into its neighbours, so joints overlap and leave no seam. */
const BAND_OVERLAP = 0.18
/** Vertices this close to the axis, as a share of the band's widest, belong to every wedge, so wedges meet at the middle. */
const AXIS_SHARE = 0.18

export interface ChainPiece { vertices: Float32Array; indices: Uint32Array }
export interface ChainBand {
  /** The band's joint, as a share of the shape's height (0 the root, 1 the top). */
  at: number
  /** Convex pieces about the joint, in the unit shape's frame with the joint at the origin. */
  pieces: ChainPiece[]
}
/** A drawn shape cut into a chain, once per shape. */
export interface ChainShape {
  /** The unit shape's height above its root. */
  top: number
  bands: ChainBand[]
  /** Radius of the unit shape's foot (the lowest tenth), metres at unit girth. */
  foot: number
  /** Volume of all its pieces at unit size, cubic metres. */
  volume: number
  /**
   * Height of its neck at unit size: it bends on the curve below it, and everything above rides
   * the neck's tangent as one, as a mushroom's cap does. Chosen from its shape so that nothing
   * below the neck is squeezed to less than half its length on the inside of a full bend.
   */
  neck: number
  /** The most it may bend at the neck, radians: below `plantChainBend` for a plant too wide low down to bend further without squeezing. */
  bend: number
}

/** The most a vertex on the inside of a full bend may be squeezed: to half its length. */
const SQUEEZE_MOST = 0.5

/**
 * The neck and bend limit of a shape: the neck the least squeezed anything below it is at the
 * setting's bend, and then the bend held to what keeps that within SQUEEZE_MOST. A vertex `r` from
 * the axis on a curve of length `neck` turned through `bend` is squeezed by about r * bend / neck.
 */
function neckOf(position: ArrayLike<number>, H: number, setting: number): { neck: number; bend: number } {
  const n = Math.floor(position.length / 3)
  const STEPS = 32
  const widest = new Float64Array(STEPS + 1)
  for (let i = 0; i < n; i++) {
    // A buried vertex sits at the curve's foot: it counts toward the low part's width, so a low-poly
    // shape whose buried ring joins straight to its crown is not bent as if nothing were there.
    const y = Math.max(0, position[i * 3 + 1])
    const k = Math.min(STEPS, Math.ceil((y / H) * STEPS))
    widest[k] = Math.max(widest[k], Math.hypot(position[i * 3], position[i * 3 + 2]))
  }
  for (let k = 1; k <= STEPS; k++) widest[k] = Math.max(widest[k], widest[k - 1])
  let neck = H, squeeze = Infinity
  for (let k = Math.ceil(STEPS * 0.2); k <= STEPS; k++) {
    const h = (k / STEPS) * H, q = widest[k] * setting / h
    if (q < squeeze - 1e-9) { squeeze = q; neck = h }
  }
  const bend = squeeze > SQUEEZE_MOST ? setting * SQUEEZE_MOST / squeeze : setting
  return { neck, bend }
}

const hullVolume = (v: Float32Array, idx: Uint32Array): number => {
  let sum = 0
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    sum += v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1])
      - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c])
      + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c])
  }
  return Math.abs(sum) / 6
}

function hull(points: readonly Vector3[]): ChainPiece | null {
  if (points.length < 4) return null
  try {
    const h = new ConvexHull().setFromPoints(points as Vector3[])
    const index = new Map<Vector3, number>(), vertices: number[] = [], indices: number[] = []
    const id = (p: Vector3) => {
      let k = index.get(p)
      if (k === undefined) { k = vertices.length / 3; index.set(p, k); vertices.push(p.x, p.y, p.z) }
      return k
    }
    for (const face of h.faces) {
      const ring: number[] = []
      let edge = face.edge
      do { ring.push(id(edge.head().point)); edge = edge.next } while (edge !== face.edge)
      for (let k = 1; k + 1 < ring.length; k++) indices.push(ring[0], ring[k], ring[k + 1])
    }
    if (indices.length < 12) return null
    const piece = { vertices: Float32Array.from(vertices), indices: Uint32Array.from(indices) }
    // A flat or needle piece has no volume to collide with: skip it rather than hand Rapier a sliver.
    return hullVolume(piece.vertices, piece.indices) > 1e-6 ? piece : null
  } catch {
    return null
  }
}

/**
 * Cut a drawn shape (positions, three floats a vertex, root at y = 0) into a chain of `bands`
 * slices of `sectors` wedges. The same positions always give the same chain.
 */
export function chainShape(position: ArrayLike<number>, top: number, bands = CHAIN_BANDS, sectors = CHAIN_SECTORS): ChainShape {
  const H = Math.max(1e-3, top)
  const n = Math.floor(position.length / 3)
  const out: ChainBand[] = []
  let volume = 0
  // The foot: the widest a vertex in the lowest tenth stands from the axis, trimmed of flared roots.
  const footR: number[] = []
  for (let i = 0; i < n; i++) {
    const y = position[i * 3 + 1]
    if (y >= 0 && y <= H * 0.1) footR.push(Math.hypot(position[i * 3], position[i * 3 + 2]))
  }
  footR.sort((a, b) => a - b)
  const foot = footR.length ? footR[Math.floor(footR.length * 0.75)] : 0
  for (let b = 0; b < bands; b++) {
    const lo = b / bands, hi = (b + 1) / bands, pad = (hi - lo) * BAND_OVERLAP
    const from = (lo - (b === 0 ? 1 : pad)) * H, to = (hi + (b === bands - 1 ? 1 : pad)) * H
    const at = (lo + hi) / 2, pivot = at * H
    const inBand: number[] = []
    let widest = 0
    for (let i = 0; i < n; i++) {
      const y = position[i * 3 + 1]
      if (y < from || y > to) continue
      inBand.push(i)
      widest = Math.max(widest, Math.hypot(position[i * 3], position[i * 3 + 2]))
    }
    const pieces: ChainPiece[] = []
    const near = widest * AXIS_SHARE
    // A sparse band (a low-poly bush) is one piece: wedges of it would hold too few points to wrap.
    const wedges = inBand.length < sectors * 8 ? 1 : sectors
    const step = (Math.PI * 2) / wedges
    for (let s = 0; s < wedges; s++) {
      const a0 = -Math.PI + s * step
      const pts: Vector3[] = []
      for (const i of inBand) {
        const x = position[i * 3], y = position[i * 3 + 1], z = position[i * 3 + 2]
        const r = Math.hypot(x, z)
        let a = Math.atan2(z, x) - a0
        a -= Math.floor(a / (Math.PI * 2)) * Math.PI * 2
        // Its own wedge, a sliver of the next on each side so wedges meet, and the middle for all.
        if (wedges === 1 || r <= near || a <= step * 1.08 || a >= Math.PI * 2 - step * 0.08) pts.push(new Vector3(x, y - pivot, z))
      }
      const piece = hull(pts)
      if (piece) { pieces.push(piece); volume += hullVolume(piece.vertices, piece.indices) }
    }
    if (pieces.length) out.push({ at, pieces })
  }
  // A shape too sparse for every band to wrap (a low-poly bush) is cut into fewer, down to one.
  if (out.length < bands && bands > 1) return chainShape(position, top, bands - 1, sectors)
  const { neck, bend } = neckOf(position, H, plantChainBend.value)
  return { top: H, bands: out, foot, volume, neck, bend }
}

/**
 * A geometry's vertex positions as three floats a vertex, whatever its attribute's layout (an
 * interleaved buffer's array holds other attributes too), and its height above the root.
 */
export function geometryPoints(geometry: THREE.BufferGeometry): { position: Float32Array; top: number } {
  const attr = geometry.getAttribute('position')
  const position = new Float32Array(attr.count * 3)
  let top = 0
  for (let i = 0; i < attr.count; i++) {
    position[i * 3] = attr.getX(i); position[i * 3 + 1] = attr.getY(i); position[i * 3 + 2] = attr.getZ(i)
    top = Math.max(top, position[i * 3 + 1])
  }
  return { position, top }
}

/** One plant's chain: its shape and how it stands. */
export interface PlantChain {
  shape: ChainShape
  /** Horizontal and vertical scale of the drawn instance, and its yaw (radians, about +y, as `Quaternion.setFromAxisAngle`). */
  girth: number
  scale: number
  yaw: number
  /** Metres from root to top as drawn. */
  height: number
  /** Thinner than `plantChainSolidGirth` at its foot: sensors, like a young mushroom. */
  soft: boolean
  /** Inertia against a push, 1 for a plant of a cubic metre or less. */
  resistance: number
  /** Metres from the root to its neck as drawn; see ChainShape.neck. */
  neck: number
  /** The most it bends, radians (ChainShape.bend). */
  bend: number
}

/** A plant's chain from its drawn shape, girth, height scale and yaw. Size alone decides how it answers. */
export function plantChain(shape: ChainShape, girth: number, scale: number, yaw: number): PlantChain {
  const volume = shape.volume * girth * girth * scale
  return {
    shape, girth, scale, yaw, height: shape.top * scale, neck: shape.neck * scale, bend: shape.bend,
    soft: shape.foot * girth < plantChainSolidGirth.value,
    // As a mushroom's (mushroomResistance, then its 0.85 power in SpringFlora): a grown 3.6 m
    // mushroom resists 2.5, and resistance grows as the square of size. A slight plant (less
    // than a cubic metre for each metre of height) gives a little more.
    resistance: Math.pow(Math.max(0.5, plantChainResistance.value * 2.5 * (shape.top * scale / 3.6) ** 2
      * Math.min(1, Math.sqrt(volume / Math.max(0.1, shape.top * scale)))), 0.85),
  }
}

/** Per shape, how its solid pieces widen with height at unit size: each entry is wider than every one below it. */
const rims = new WeakMap<ChainShape, { y: number; r: number }[]>()

/**
 * How far out from its root a plant's solid pieces reach within `high` metres of the ground, metres. This is what a car meets: a
 * cycad's foot is under half a metre and its arms are solid to more than two.
 */
export function plantChainReach(c: PlantChain, high: number): number {
  let rim = rims.get(c.shape)
  if (!rim) {
    const points: { y: number; r: number }[] = []
    for (const band of c.shape.bands) for (const { vertices: v } of band.pieces) {
      for (let i = 0; i < v.length; i += 3) points.push({ y: v[i + 1] + band.at * c.shape.top, r: Math.hypot(v[i], v[i + 2]) })
    }
    rim = []
    let widest = c.shape.foot
    for (const p of points.sort((p, q) => p.y - q.y)) if (p.r > widest) { widest = p.r; rim.push(p) }
    rims.set(c.shape, rim)
  }
  let r = c.shape.foot
  for (const p of rim) { if (p.y * c.scale > high) break; r = p.r }
  return r * c.girth
}

const a = new THREE.Vector3(), axis = new THREE.Vector3(), centre = new THREE.Vector3()
const turn = new THREE.Quaternion()
const sample = { offset: 0, height: 0, angle: 0 }

/** The piece's vertices in the plant's frame (girth, height and yaw applied), about its joint. */
function posed(c: PlantChain, piece: ChainPiece): Float32Array {
  const v = piece.vertices, out = new Float32Array(v.length)
  const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw)
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i] * c.girth, z = v[i + 2] * c.girth
    // As the instance matrix: scale, then turn about +y.
    out[i] = x * cos + z * sin
    out[i + 1] = v[i + 1] * c.scale
    out[i + 2] = -x * sin + z * cos
  }
  return out
}

/** The plant's colliders at rest: each band's pieces about its joint, in band order. */
export function chainColliders(c: PlantChain): RAPIER.ColliderDesc[] {
  const shapes: RAPIER.ColliderDesc[] = []
  for (const band of c.shape.bands) {
    for (const piece of band.pieces) {
      const v = posed(c, piece)
      // A piece Rapier refuses keeps its place as a speck of a sensor, so the bands' order and
      // counts stay as `bendChainColliders` reads them.
      const desc = RAPIER.ColliderDesc.convexMesh(v, piece.indices) ?? RAPIER.ColliderDesc.convexHull(v)
        ?? RAPIER.ColliderDesc.ball(0.01).setSensor(true)
      shapes.push(desc.setTranslation(0, band.at * c.height, 0).setSensor(c.soft || desc.isSensor))
    }
  }
  return shapes
}

/**
 * Pose the colliders of `body` (made by `chainColliders`, in that order) for a lean of
 * (x, z) radians: each band rigid at the curve's point and tangent for its joint.
 */
export function bendChainColliders(body: RAPIER.RigidBody, c: PlantChain, x: number, z: number, angle: number): void {
  const dx = angle ? x / angle : 0, dz = angle ? z / angle : 0
  axis.set(dz, 0, -dx)
  let k = 0
  const count = body.numColliders()
  for (const band of c.shape.bands) {
    // The band's joint on the curve below the neck, or carried rigidly on the neck's tangent above it.
    const y = band.at * c.height, yc = Math.min(y, c.neck)
    sampleMushroomBend(c.neck, angle, c.neck > 1e-4 ? yc / c.neck : 0, sample)
    if (angle > 0) turn.setFromAxisAngle(axis, sample.angle)
    else turn.identity()
    a.set(0, y - yc, 0).applyQuaternion(turn)
    centre.set(dx * sample.offset + a.x, sample.height + a.y, dz * sample.offset + a.z)
    for (let p = 0; p < band.pieces.length && k < count; p++, k++) {
      const col = body.collider(k)
      col.setTranslationWrtParent(centre)
      col.setRotationWrtParent(turn)
    }
  }
}

/**
 * Where the drawing puts a vertex of the plant, given its rest place in the plant's frame (root at
 * the origin, the instance's girth, height and yaw applied) and a lean of (leanX, leanZ) radians:
 * the same arithmetic as `curveOntoSpring` (mushroomBendNode.ts) runs per vertex. Its rest height,
 * held to the neck's, picks the point and tangent of the curve; the rest of it (its section, and
 * all of it above the neck) is swung by that tangent. A function of the rest place alone, so vertices that meet at rest meet
 * bent, and the skin stays closed at any bend.
 */
export function chainBentPoint(c: PlantChain, leanX: number, leanZ: number, local: { x: number; y: number; z: number }, out: THREE.Vector3): THREE.Vector3 {
  const angle = Math.hypot(leanX, leanZ)
  if (!(angle > 1e-6)) return out.set(local.x, local.y, local.z)
  const dx = leanX / angle, dz = leanZ / angle
  axis.set(dz, 0, -dx)
  const y = Math.max(0, Math.min(c.neck, local.y))
  const t = c.neck > 1e-4 ? y / c.neck : 0
  sampleMushroomBend(c.neck, angle, t, sample)
  a.set(local.x, local.y - y, local.z).applyQuaternion(turn.setFromAxisAngle(axis, sample.angle))
  return out.set(a.x + dx * sample.offset, a.y + sample.height, a.z + dz * sample.offset)
}
