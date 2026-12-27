import * as THREE from 'three/webgpu'
import { RAPIER } from '../../core/physics'
import { sampleMushroomBend } from './mushroomBend'
import type { GrottoContactProfile } from './grottoShapes'

export type MushroomProfile = Pick<GrottoContactProfile, 'foot' | 'mid' | 'neck' | 'capHull'> & Partial<Pick<GrottoContactProfile, 'capWedges' | 'capWedgeIndices'>>
export interface MushroomContact {
  height: number; stem: number; cap: number; scale: number; neckHeight: number
  profile?: MushroomProfile; horizontalScale?: number; verticalScale?: number; yaw?: number
  /**
   * Share of the launch a vehicle gets on striking it, 1 when not given (every mushroom). A Mire
   * rosette gives less (#568): its full young-plant pop at speed tipped a truck over before it landed.
   */
  pop?: number
  /** Maximum swing of a short fork before the rim would strike the soil. */
  bend?: number
}

const YOUNG_SCALE = .9, MATURE_SCALE = 1.2
export const smallMushroom = (m: { readonly scale: number }) => m.scale <= YOUNG_SCALE
export function mushroomResistance(m: MushroomContact, matureResistance: number) {
  const growth = THREE.MathUtils.clamp((m.scale - YOUNG_SCALE) / (MATURE_SCALE - YOUNG_SCALE), 0, 1)
  // For the same strike a taller, thicker mature stem rotates less. Continue the
  // size response through the elder groves instead of giving them medium inertia.
  const relativeSize = Math.max(1, m.scale / MATURE_SCALE)
  return (1 + (matureResistance - 1) * growth) * relativeSize * relativeSize
}

const up = new THREE.Vector3(0, 1, 0)
const a = new THREE.Vector3(), b = new THREE.Vector3(), centre = new THREE.Vector3(), axis = new THREE.Vector3()
const turn = new THREE.Quaternion(), tangent = new THREE.Quaternion()
const sample = { offset: 0, height: 0, angle: 0 }

function restPoint(m: MushroomContact, index: number, out: THREE.Vector3) {
  if (!m.profile) return out.set(0, m.neckHeight * index / 2, 0)
  const point = index === 0 ? m.profile.foot : index === 1 ? m.profile.mid : m.profile.neck
  return transform(m, point[0], point[1], point[2], out)
}

function transform(m: MushroomContact, x: number, y: number, z: number, out: THREE.Vector3) {
  const yaw = m.yaw ?? 0, cos = Math.cos(yaw), sin = Math.sin(yaw)
  const h = m.horizontalScale ?? m.scale
  return out.set(h * (x * cos + z * sin), y * (m.verticalScale ?? m.scale), h * (z * cos - x * sin))
}

/** The first collider of the cap; the stem's two capsules come before it. */
export const MUSHROOM_CAP_COLLIDER = 2
/** How many of `body`'s colliders make the cap: all after the stem but a young plant's foot. */
export const mushroomCapColliders = (body: RAPIER.RigidBody, m: MushroomContact) =>
  body.numColliders() - MUSHROOM_CAP_COLLIDER - (smallMushroom(m) ? 1 : 0)

function capShape(m: MushroomContact, points: Float32Array, capY: number, indices?: Uint32Array) {
  const hull = new Float32Array(points.length)
  for (let i = 0; i < points.length; i += 3) {
    transform(m, points[i], points[i+1], points[i+2], centre)
    hull[i] = centre.x; hull[i+1] = centre.y - capY; hull[i+2] = centre.z
  }
  // The pose (yaw and scale) is affine, so a convex mesh stays convex: Rapier takes its faces as
  // given rather than computing the hull while the cap wakes in play. A hull if it ever refuses.
  return (indices && RAPIER.ColliderDesc.convexMesh(hull, indices)) || RAPIER.ColliderDesc.convexHull(hull)
}

/** A sphere around every piece of a cap, in the frame its pieces share (about the cap's origin). */
export interface CapBounds { x: number; y: number; z: number; r: number }

/**
 * The sphere that holds all of a cap's pieces, for a cheap reject before querying each piece
 * (issue 625: a cap is 16 pieces, so a chassis near a mushroom but clear of its cap must not
 * pay 16 narrow-phase queries). Built from the same points as `mushroomColliders`' pieces.
 */
export function mushroomCapBounds(m: MushroomContact): CapBounds {
  const capHalf = (m.height - m.neckHeight) / 2, capY = m.neckHeight + capHalf
  const sets = m.profile?.capWedges?.length ? m.profile.capWedges : m.profile ? [m.profile.capHull] : []
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (const points of sets) for (let i = 0; i < points.length; i += 3) {
    transform(m, points[i], points[i+1], points[i+2], centre)
    const y = centre.y - capY
    minX = Math.min(minX, centre.x); maxX = Math.max(maxX, centre.x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
    minZ = Math.min(minZ, centre.z); maxZ = Math.max(maxZ, centre.z)
  }
  // No profile: the rounded cylinder of radius m.cap and half height capHalf.
  if (!(maxX >= minX)) return { x: 0, y: 0, z: 0, r: Math.hypot(m.cap, capHalf) }
  const x = (minX + maxX) / 2, y = (minY + maxY) / 2, z = (minZ + maxZ) / 2
  let r = 0
  for (const points of sets) for (let i = 0; i < points.length; i += 3) {
    transform(m, points[i], points[i+1], points[i+2], centre)
    r = Math.max(r, Math.hypot(centre.x - x, centre.y - capY - y, centre.z - z))
  }
  return { x, y, z, r }
}

/**
 * Two overlapping capsules and the crown: one convex piece per sector of the drawn cap, so the
 * collider follows its dome and wandering rim (issue 625); young plants yield at the stem and
 * cap, with just a solid, rounded foot. Each collider count is independent of LOD. The cap's
 * pieces are colliders MUSHROOM_CAP_COLLIDER on, all posed as one rigid cap.
 */
export function mushroomColliders(m: MushroomContact): RAPIER.ColliderDesc[] {
  const soft = smallMushroom(m)
  const shapes: RAPIER.ColliderDesc[] = []
  restPoint(m, 0, a)
  for (let i = 1; i <= 2; i++) {
    restPoint(m, i, b)
    const half = a.distanceTo(b) / 2
    centre.addVectors(a, b).multiplyScalar(.5)
    turn.setFromUnitVectors(up, a.subVectors(b, a).normalize())
    shapes.push(RAPIER.ColliderDesc.capsule(half, Math.min(half, m.stem)).setSensor(soft)
      .setRotation(turn).setTranslation(centre.x, centre.y, centre.z))
    a.copy(b)
  }
  const capHalf = (m.height - m.neckHeight) / 2, capY = m.neckHeight + capHalf
  const pieces: RAPIER.ColliderDesc[] = []
  const wedges = m.profile?.capWedges
  const wedgeIndices = m.profile?.capWedgeIndices
  if (wedges) wedges.forEach((w, i) => { const d = capShape(m, w, capY, wedgeIndices?.[i]); if (d) pieces.push(d) })
  if (!pieces.length && m.profile) { const d = capShape(m, m.profile.capHull, capY); if (d) pieces.push(d) }
  if (!pieces.length) {
    const round = Math.min(capHalf * .75, m.cap * .45)
    pieces.push(RAPIER.ColliderDesc.roundCylinder(capHalf - round, m.cap - round, round))
  }
  // Every piece shares one origin, so the bend poses them all as one rigid cap.
  for (const piece of pieces) shapes.push(piece.setTranslation(0, capY, 0).setSensor(soft))
  if (soft) {
    restPoint(m, 0, a)
    shapes.push(RAPIER.ColliderDesc.ball(Math.min(m.stem, m.neckHeight / 4)).setTranslation(a.x, a.y, a.z))
  }
  return shapes
}

export function bendMushroomColliders(body: RAPIER.RigidBody, m: MushroomContact, x: number, z: number, angle: number) {
  if (!Number.isFinite(x + z + angle + m.neckHeight + m.height) || !(m.neckHeight > 1e-4)) return
  const dx = angle ? x / angle : 0, dz = angle ? z / angle : 0
  axis.set(dz, 0, -dx)
  restPoint(m, 0, a)
  for (let i = 1; i <= 2; i++) {
    restPoint(m, i, b)
    sampleMushroomBend(m.neckHeight, angle, b.y / m.neckHeight, sample)
    b.y = 0
    b.applyQuaternion(tangent.setFromAxisAngle(axis, sample.angle))
    b.x += dx * sample.offset; b.y += sample.height; b.z += dz * sample.offset
    centre.addVectors(a, b).multiplyScalar(.5)
    const col = body.collider(i-1)
    col.setTranslationWrtParent(centre)
    col.setRotationWrtParent(turn.setFromUnitVectors(up, a.subVectors(b, a).normalize()))
    a.copy(b)
  }
  sampleMushroomBend(m.neckHeight, angle, 1, sample)
  const half = (m.height - m.neckHeight) / 2
  const offset = sample.offset + half * Math.sin(angle)
  centre.set(dx * offset, sample.height + half * Math.cos(angle), dz * offset)
  turn.setFromAxisAngle(axis, angle)
  const pieces = mushroomCapColliders(body, m)
  for (let i = 0; i < pieces; i++) {
    const cap = body.collider(MUSHROOM_CAP_COLLIDER + i)
    cap.setTranslationWrtParent(centre)
    cap.setRotationWrtParent(turn)
  }
}

/**
 * Transform a rest-frame point relative to the mushroom root into its current bent local position,
 * matching the quadratic Bezier stem and cap tangent of `bendMushroomColliders`.
 */
export function mushroomBentPoint(
  m: MushroomContact, leanX: number, leanZ: number, angle: number,
  local: { x: number; y: number; z: number }, out: THREE.Vector3,
): THREE.Vector3 {
  if (!Number.isFinite(leanX + leanZ + angle) || !(angle > 1e-6)) return out.set(local.x, local.y, local.z)
  const dx = leanX / angle, dz = leanZ / angle
  axis.set(dz, 0, -dx)
  if (local.y <= m.neckHeight) {
    const t = m.neckHeight > 1e-4 ? Math.max(0, local.y / m.neckHeight) : 0
    sampleMushroomBend(m.neckHeight, angle, t, sample)
    out.set(local.x, 0, local.z).applyQuaternion(tangent.setFromAxisAngle(axis, sample.angle))
    return out.set(out.x + dx * sample.offset, out.y + sample.height, out.z + dz * sample.offset)
  }
  sampleMushroomBend(m.neckHeight, angle, 1, sample)
  const above = local.y - m.neckHeight
  out.set(local.x, above, local.z).applyQuaternion(tangent.setFromAxisAngle(axis, angle))
  return out.set(out.x + dx * sample.offset, out.y + sample.height, out.z + dz * sample.offset)
}

/**
 * Inverse of `mushroomBentPoint` (approximate for large bends, exact at rest): maps a current
 * bent root-relative point back to the rest frame so an anchor latched mid-sway tracks cleanly.
 */
export function mushroomRestPoint(
  m: MushroomContact, leanX: number, leanZ: number, angle: number,
  bent: { x: number; y: number; z: number }, out: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  if (!Number.isFinite(leanX + leanZ + angle) || !(angle > 1e-6)) { out.x = bent.x; out.y = bent.y; out.z = bent.z; return out }
  const dx = leanX / angle, dz = leanZ / angle
  axis.set(dz, 0, -dx)
  sampleMushroomBend(m.neckHeight, angle, 1, sample)
  if (bent.y > sample.height) {
    a.set(bent.x - dx * sample.offset, bent.y - sample.height, bent.z - dz * sample.offset)
      .applyQuaternion(tangent.setFromAxisAngle(axis, -angle))
    out.x = a.x; out.y = m.neckHeight + a.y; out.z = a.z
    return out
  }
  const t = sample.height > 1e-4 ? Math.max(0, Math.min(1, bent.y / sample.height)) : 0
  sampleMushroomBend(m.neckHeight, angle, t, sample)
  a.set(bent.x - dx * sample.offset, bent.y - sample.height, bent.z - dz * sample.offset)
    .applyQuaternion(tangent.setFromAxisAngle(axis, -sample.angle))
  out.x = a.x; out.y = m.neckHeight * t + a.y; out.z = a.z
  return out
}
