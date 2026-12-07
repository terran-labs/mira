import type { RigidBody } from '@dimforge/rapier3d-compat'
import { sceneryStemStrength, sceneryBrushStrength } from '../../../shared/previewParams'
import type { SceneryPart } from './sceneryCatalog'
export interface Lean { x: number; z: number; vx: number; vz: number }
export const newLean = (): Lean => ({ x: 0, z: 0, vx: 0, vz: 0 })

/** Fixed-step angular spring, expressed in world axes so wrapping cannot reverse a bend. */
export function recover(lean: Lean, dt: number, stiffness: number, damping: number, limit: number): boolean {
  const decay = Math.exp(-damping * dt)
  lean.vx = (lean.vx - stiffness * lean.x * dt) * decay
  lean.vz = (lean.vz - stiffness * lean.z * dt) * decay
  lean.x += lean.vx * dt
  lean.z += lean.vz * dt
  const lenSq = lean.x * lean.x + lean.z * lean.z
  if (lenSq > limit * limit) {
    const inv = limit / Math.sqrt(lenSq)
    lean.x *= inv; lean.z *= inv
    return true
  }
  if (lenSq > 4e-8) return true
  const velSq = lean.vx * lean.vx + lean.vz * lean.vz
  if (velSq > 4e-8 || Math.sqrt(lenSq) + Math.sqrt(velSq) > 0.0002) return true
  lean.x = lean.z = lean.vx = lean.vz = 0
  return false
}

export function contact(part: SceneryPart, scale: number, dx: number, dz: number, reach: number,
  vx: number, vz: number, dt: number) {
  const distSq = dx * dx + dz * dz
  if (!(reach > 0 && distSq < reach * reach && scale > 0 && dt > 0) || !Number.isFinite(vx + vz + scale + reach + dt)) return
  const distance = Math.sqrt(distSq)
  const speed = Math.sqrt(vx * vx + vz * vz)
  const nx = distance > 0.0001 ? dx / distance : speed ? -vx / speed : 1
  const nz = distance > 0.0001 ? dz / distance : speed ? -vz / speed : 0
  const depth = reach - distance
  const approach = Math.max(0, -(vx * nx + vz * nz))
  if (part.tier === 'springy') {
    const rigidity = scale ** part.restoreScaleExponent
    const push = Math.min(80, sceneryStemStrength.value * rigidity * (part.stiffness * depth + part.damping * approach)) * dt
    const bend = Math.min(12, (approach + depth) * part.stiffness / (1 + scale ** part.massScaleExponent)) * dt
    return { x: nx * push, y: 0, z: nz * push, bendX: -nx * bend, bendZ: -nz * bend }
  }
  if (part.tier !== 'resistant' || !speed) return
  const share = Math.min(1, depth / reach) * sceneryBrushStrength.value
  const drag = Math.min(0.15, part.drag * share * dt)
  const push = part.lateralPush * Math.min(speed, 10) * dt * share
  return { x: nx * push - vx * drag, y: part.verticalPush * Math.min(speed, 10) * dt * share,
    z: nz * push - vz * drag, bendX: vx * drag - nx * push, bendZ: vz * drag - nz * push }
}

const _probe = { x: 0, y: 0, z: 0 }
const _impulse = { x: 0, y: 0, z: 0 }

/** Use the actual chassis at its current orientation, including a nose-first approach. */
export function vehicleContact(body: RigidBody, part: SceneryPart, scale: number, dx: number, dz: number,
  radius: number, vx: number, vz: number, dt: number) {
  const maxR = radius + 8
  const d2 = dx * dx + dz * dz
  if (d2 > maxR * maxR || !body.isDynamic()) return
  const distance = Math.sqrt(d2)
  const p = body.translation()
  _probe.x = p.x - dx; _probe.y = p.y; _probe.z = p.z - dz
  let gap = Infinity
  for (let i = 0; i < body.numColliders(); i++) {
    const collider = body.collider(i)
    if (collider.isSensor()) continue
    const hit = collider.projectPoint(_probe, false)
    if (!hit) continue
    const hx = hit.point.x - _probe.x, hy = hit.point.y - _probe.y, hz = hit.point.z - _probe.z
    const separation = Math.sqrt(hx * hx + hy * hy + hz * hz)
    gap = Math.min(gap, hit.isInside ? -separation : separation)
  }
  if (gap >= radius) return
  return contact(part, scale, dx, dz, distance + radius - gap, vx, vz, dt)
}

export function applyContact(body: RigidBody, force: NonNullable<ReturnType<typeof contact>>) {
  const m = body.mass()
  _impulse.x = force.x * m; _impulse.y = force.y * m; _impulse.z = force.z * m
  body.applyImpulse(_impulse, true)
}
