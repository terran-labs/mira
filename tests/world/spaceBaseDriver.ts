/**
 * The careful driver the space base drive tests share (#542): one vehicle, placed once at a route's
 * start and facing along it, then steered by its controls alone at a pace that suits the gravity.
 */
import * as THREE from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { harness } from '../vehicles2/harness'

export type P = readonly [number, number, number]

/** Every vehicle a player can drive, the Leviathan configuration included. The hidden tank is built as a Buggy, so naming it here would only drive the Buggy twice. */
export const VEHICLES: readonly [VehicleKind, number, string][] = [
  ['buggy', 0, 'Buggy'], ['cyber', 0, 'Cyber'], ['cyber', 3, 'Leviathan'], ['omega', 0, 'Omega'], ['rey', 0, 'Rey'],
  ['hovercraft', 0, 'Hovercraft'],
]
/**
 * A careful driver's pace at Earth gravity. Grip scales with gravity, so on the Moon the same bend
 * holds at about 40 % of the speed; the driver slows by the square root of the gravity ratio, as a
 * player does, and never below a walking 2.5 m/s.
 */
export const PACE = 6
export const paceAt = (g: number) => Math.max(2.5, PACE * Math.sqrt(g / 9.81))
export const ARRIVE = 3


/** A polyline resampled every `step` metres along its plan length. */
export function resample(points: readonly P[], step: number): P[] {
  const out: P[] = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const len = Math.hypot(b[0] - a[0], b[2] - a[2])
    const n = Math.max(1, Math.ceil(len / step))
    for (let k = 1; k <= n; k++) { const t = k / n; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]) }
  }
  return out
}

/**
 * Drives one vehicle along a route in a harness whose colliders are already in place; returns
 * null when it arrives, or what went wrong. The caller frees the world.
 */
export function followRoute(h: ReturnType<typeof harness>, points: readonly P[], label: string, kind: VehicleKind, config: number, gravity: number): string | null {
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const path = resample(points, 1)
  const p0 = path[0], p1 = path[Math.min(4, path.length - 1)]
  const finalIndex = path.length - 1
  const end = path[finalIndex]
  const jump = label.endsWith('(jump)')
  const closed = !jump && p0.every((coordinate, axis) => coordinate === points[points.length - 1][axis])
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(p0[0], p0[1] + 1.6, p0[2]), 0, config, false)
  v.isLocal = true
  const fwd = () => { const q = v.body.rotation(); return { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) } }
  const f0 = fwd()
  v.teleport(new THREE.Vector3(p0[0], p0[1] + 1.6, p0[2]), Math.atan2(p1[0] - p0[0], p1[2] - p0[2]) - Math.atan2(f0.x, f0.z))
  h.step(v, 50)
  let idx = 0, still = 0, result: string | null = 'ran out of time'
  // Time enough to cover the route three times over at the driver's pace, and never under a minute.
  const budget = Math.max(60, (3 * path.length) / paceAt(gravity)) * 50
  for (let i = 0; i < budget; i++) {
    const p = v.body.translation()
    while (idx < finalIndex && Math.hypot(path[idx][0] - p.x, path[idx][2] - p.z) < 5) idx++
    // A closed route starts at its finish. It can only arrive after advancing through the loop.
    if ((!closed || idx === finalIndex) && Math.hypot(end[0] - p.x, end[2] - p.z) < ARRIVE && Math.abs(p.y - end[1]) < 3) { result = null; break }
    if (jump && idx >= finalIndex - 1) { result = null; break }
    // Fell off: well below the route at the nearest point of it (not the point steered at ahead).
    let near = idx
    for (let k = Math.max(0, idx - 8); k <= idx; k++) {
      if (Math.hypot(path[k][0] - p.x, path[k][2] - p.z) < Math.hypot(path[near][0] - p.x, path[near][2] - p.z)) near = k
    }
    if (p.y < path[near][1] - 3) {
      result = `fell off near (${p.x.toFixed(0)}, ${p.y.toFixed(1)}, ${p.z.toFixed(0)}), route ${idx}/${path.length - 1}`
      if (process.env.BASE_TRACE) {
        const ground = (h.terrain as unknown as { heightAt(x: number, z: number): number }).heightAt
        result += `\n   ground under body ${ground(p.x, p.z).toFixed(2)}, route point ${near} (${path[near].map(n => n.toFixed(1))}) ground there ${ground(path[near][0], path[near][2]).toFixed(2)}, step ${i}`
        for (let k = 0; k <= Math.min(path.length - 1, 8); k++) result += `\n   ${k}: (${path[k].map(n => n.toFixed(1))}) ground ${ground(path[k][0], path[k][2]).toFixed(2)}`
      }
      break
    }
    const t = path[idx], f = fwd()
    const err = Math.atan2(Math.sin(Math.atan2(t[0] - p.x, t[2] - p.z) - Math.atan2(f.x, f.z)), Math.cos(Math.atan2(t[0] - p.x, t[2] - p.z) - Math.atan2(f.x, f.z)))
    const vel = v.body.linvel()
    const speed = Math.hypot(vel.x, vel.z), pace = paceAt(gravity)
    input.state.y = speed < pace ? 1 : speed > pace * 1.4 ? -1 : 0
    input.state.x = Math.max(-1, Math.min(1, -err * 2.5))
    still = Math.hypot(vel.x, vel.z) < 0.3 ? still + 1 : 0
    if (still > 150) {
      result = `stopped at (${p.x.toFixed(0)}, ${p.y.toFixed(1)}, ${p.z.toFixed(0)}), route ${idx}/${path.length - 1}`
      // BASE_TRACE: the route around the stop, its heights and the ground under it, and the body.
      if (process.env.BASE_TRACE) {
        const ground = (h.terrain as unknown as { heightAt(x: number, z: number): number }).heightAt
        const q = v.body.rotation()
        // What the vehicle's colliders touch: the other collider's handle and the contact points.
        for (let ci = 0; ci < v.body.numColliders(); ci++) {
          const col = v.body.collider(ci)
          h.world.contactPairsWith(col, other => {
            h.world.contactPair(col, other, (man) => {
              for (let k = 0; k < Math.min(2, man.numSolverContacts()); k++) {
                const c = man.solverContactPoint(k)
                if (!c) continue
                result += `\n   contact collider ${other.handle} (${other.shape.type}) at (${c.x.toFixed(1)}, ${c.y.toFixed(2)}, ${c.z.toFixed(1)}) normal (${man.normal().x.toFixed(2)}, ${man.normal().y.toFixed(2)}, ${man.normal().z.toFixed(2)})`
              }
            })
          })
        }
        const eff = (v as unknown as { getWheelEffects?(): { grounded: boolean; point: { x: number; y: number; z: number }; normal: { y: number }; slip: number }[] }).getWheelEffects?.() ?? []
        result += `\n   wheels ${eff.map(e => `${e.grounded ? 'G' : 'air'} (${e.point.x.toFixed(1)}, ${e.point.y.toFixed(2)}, ${e.point.z.toFixed(1)}) ny ${e.normal.y.toFixed(2)} slip ${e.slip.toFixed(2)}`).join(' | ')}`
        result += `\n   input y ${input.state.y} x ${input.state.x.toFixed(2)}`
        result += `\n   body y ${p.y.toFixed(2)} up ${(1 - 2 * (q.x * q.x + q.z * q.z)).toFixed(3)} fwd (${fwd().x.toFixed(2)}, ${fwd().z.toFixed(2)})`
        for (let k = Math.max(0, idx - 8); k <= Math.min(path.length - 1, idx + 3); k++) {
          const r = path[k]
          result += `\n   ${k}: (${r[0].toFixed(1)}, ${r[1].toFixed(2)}, ${r[2].toFixed(1)}) ground ${ground(r[0], r[2]).toFixed(2)} dist ${Math.hypot(r[0] - p.x, r[2] - p.z).toFixed(1)}`
        }
      }
      break
    }
    h.step(v)
    game.time += 0.02
  }
  return result
}
