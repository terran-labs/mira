import type { RigidBody } from '@dimforge/rapier3d-compat'
import { sceneryStemStrength, sceneryBrushStrength } from '../../../shared/previewParams'
import type { SceneryPart } from './sceneryCatalog'
export interface Lean { x: number; z: number; vx: number; vz: number }
export const newLean = (): Lean => ({ x: 0, z: 0, vx: 0, vz: 0 })

let lastDecayDt = -1
let lastDecayDamping = -1
let lastDecay = 1

/** Fixed-step angular spring, expressed in world axes so wrapping cannot reverse a bend. */
export function recover(lean: Lean, dt: number, stiffness: number, damping: number, limit: number): boolean {
  if (!Number.isFinite(lean.x + lean.z + lean.vx + lean.vz)) {
    lean.x = lean.z = lean.vx = lean.vz = 0
    return false
  }
  if (!(dt > 0) || !Number.isFinite(dt + stiffness + damping + limit) || !(limit > 0)) {
    return lean.x !== 0 || lean.z !== 0 || lean.vx !== 0 || lean.vz !== 0
  }
  if (dt !== lastDecayDt || damping !== lastDecayDamping) {
    lastDecayDt = dt; lastDecayDamping = damping
    lastDecay = Math.exp(-damping * dt)
  }
  const decay = lastDecay
  lean.vx = (lean.vx - stiffness * lean.x * dt) * decay
  lean.vz = (lean.vz - stiffness * lean.z * dt) * decay
  lean.x += lean.vx * dt
  lean.z += lean.vz * dt
  if (!Number.isFinite(lean.x + lean.z + lean.vx + lean.vz)) {
    lean.x = lean.z = lean.vx = lean.vz = 0
    return false
  }
  const lenSq = lean.x * lean.x + lean.z * lean.z
  if (lenSq > limit * limit) {
    const inv = limit / Math.sqrt(lenSq)
    lean.x *= inv; lean.z *= inv
    return true
  }
  if (lenSq > 4e-8) return true
  const velSq = lean.vx * lean.vx + lean.vz * lean.vz
  if (velSq > 4e-8) return true
  if (lenSq + velSq > 1e-8 && Math.sqrt(lenSq) + Math.sqrt(velSq) > 0.0002) return true
  lean.x = lean.z = lean.vx = lean.vz = 0
  return false
}

export function contact(part: SceneryPart, scale: number, dx: number, dz: number, reach: number,
  vx: number, vz: number, dt: number) {
  const distSq = dx * dx + dz * dz
  if (!(reach > 0 && distSq < reach * reach && scale > 0 && dt > 0) || !Number.isFinite(vx + vz + scale + reach + dt)) return
  const distance = Math.sqrt(distSq)
  let speed = -1
  let nx: number, nz: number
  if (distance > 0.0001) {
    const invDist = 1 / distance
    nx = dx * invDist; nz = dz * invDist
  } else {
    speed = Math.sqrt(vx * vx + vz * vz)
    if (speed > 0) { const invSpd = 1 / speed; nx = -vx * invSpd; nz = -vz * invSpd }
    else { nx = 1; nz = 0 }
  }
  const depth = reach - distance
  const approachRaw = -(vx * nx + vz * nz)
  const approach = approachRaw > 0 ? approachRaw : 0
  if (part.tier === 'springy') {
    const rigidity = scale ** part.restoreScaleExponent
    const push = Math.min(80, sceneryStemStrength.value * rigidity * (part.stiffness * depth + part.damping * approach)) * dt
    const bend = Math.min(12, (approach + depth) * part.stiffness / (1 + scale ** part.massScaleExponent)) * dt
    return { x: nx * push, y: 0, z: nz * push, bendX: -nx * bend, bendZ: -nz * bend }
  }
  if (part.tier !== 'resistant') return
  if (speed < 0) speed = Math.sqrt(vx * vx + vz * vz)
  if (!speed) return
  const clampedSpeed = speed < 10 ? speed : 10
  const share = Math.min(1, depth / reach) * sceneryBrushStrength.value
  const drag = Math.min(0.15, part.drag * share * dt)
  const push = part.lateralPush * clampedSpeed * dt * share
  return { x: nx * push - vx * drag, y: part.verticalPush * clampedSpeed * dt * share,
    z: nz * push - vz * drag, bendX: vx * drag - nx * push, bendZ: vz * drag - nz * push }
}

const _probe = { x: 0, y: 0, z: 0 }
const _impulse = { x: 0, y: 0, z: 0 }

/**
 * How far a point is from a vehicle's chassis, metres: its nearest solid collider at its
 * current orientation. Negative inside one. Infinity for a body with no solid collider.
 */
export function chassisGap(body: RigidBody, point: { x: number; y: number; z: number }, closest?: { x: number; y: number; z: number }): number {
  let gap = Infinity
  const numColliders = body.numColliders()
  for (let i = 0; i < numColliders; i++) {
    const collider = body.collider(i)
    if (collider.isSensor()) continue
    const hit = collider.projectPoint(point, false)
    if (!hit) continue
    const hp = hit.point
    const hx = hp.x - point.x, hy = hp.y - point.y, hz = hp.z - point.z
    const sepSq = hx * hx + hy * hy + hz * hz
    if (!hit.isInside && gap > 0 && sepSq >= gap * gap) continue
    const separation = Math.sqrt(sepSq)
    const signed = hit.isInside ? -separation : separation
    if (signed < gap) {
      gap = signed
      if (closest) {
        closest.x = hp.x
        closest.y = hp.y
        closest.z = hp.z
      }
    }
  }
  return gap
}

/** Use the actual chassis at its current orientation, including a nose-first approach. */
export function vehicleContact(body: RigidBody, part: SceneryPart, scale: number, dx: number, dz: number,
  radius: number, vx: number, vz: number, dt: number) {
  if (!Number.isFinite(scale + dx + dz + radius + vx + vz + dt)) return
  const maxR = radius + 8
  const d2 = dx * dx + dz * dz
  if (d2 > maxR * maxR || !body.isDynamic()) return
  const p = body.translation()
  if (!Number.isFinite(p.x + p.y + p.z)) return
  _probe.x = p.x - dx; _probe.y = p.y; _probe.z = p.z - dz
  const gap = chassisGap(body, _probe)
  if (gap >= radius) return
  return contact(part, scale, dx, dz, Math.sqrt(d2) + radius - gap, vx, vz, dt)
}

export function applyContact(body: RigidBody, force: NonNullable<ReturnType<typeof contact>>) {
  const m = body.mass()
  if (!Number.isFinite(m + force.x + force.y + force.z) || !(m > 0)) return
  _impulse.x = force.x * m; _impulse.y = force.y * m; _impulse.z = force.z * m
  body.applyImpulse(_impulse, true)
}
