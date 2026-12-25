/**
 * A sea with ice floes in it and one vehicle, on the real physics engine, stepped as the game steps
 * them (#1019). Shared by floe-ride.test.ts and no-reset.test.ts.
 */
import * as THREE from 'three/webgpu'
import { FLOE_BYTES, decodeFloe, encodeFloe } from '../../shared/protocol'
import { FIXED_DT } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { seaFloeDamping, seaFloeGiant, seaFloeMassShare, seaFloePeriod, seaFloeRefMass, seaFloeTipAtRim, seaFloeTipSmall } from '../../shared/seaFloeParams'
import { FloeSync } from '../../src/net/floeSync'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Floes } from '../../src/world/terrain/floes/Floes'
import { FLOE_FREEBOARD, type FloePlan } from '../../src/world/terrain/floes/plan'
import { overFloe } from '../../src/world/terrain/floes/tilt'
import { harness } from './harness'

/** The sea stands 12 m over a flat bed; the floe's top is half a metre above it. */
export const SEA = 12, TOP = SEA + FLOE_FREEBOARD
export const RADIUS = 30

/** One floe at the origin that does not wander or turn, so a test measures the tilt alone. */
export function oneFloe(radius = RADIUS): FloePlan {
  const f = (v: number) => Float32Array.of(v)
  return { count: 1, size: 4096, sea: SEA, homeX: Float64Array.of(0), homeZ: Float64Array.of(0), radius: f(radius), shape: Uint8Array.of(0),
    amp: f(0), rate: f(0), phaseA: f(0), phaseB: f(0), yaw: f(0), swing: f(0), swingRate: f(0), swingPhase: f(0) }
}

/** Every write of the vehicle's position that physics did not make. */
export function watchWrites(v: Vehicle): string[] {
  const writes: string[] = []
  const set = v.body.setTranslation.bind(v.body)
  v.body.setTranslation = (p, wake) => { writes.push(new Error().stack?.split('\n')[2]?.trim() ?? 'setTranslation'); set(p, wake) }
  const teleport = v.teleport.bind(v)
  v.teleport = (p, h) => { writes.push(`teleport ${new Error().stack?.split('\n')[2]?.trim()}`); teleport(p, h) }
  return writes
}

/** A sea with one floe in it and one vehicle, stepped as the game steps them: floes, then physics. */
export function scene(kind: VehicleKind, at: THREE.Vector3, radius = RADIUS, plan: FloePlan = oneFloe(radius), start = 0) {
  const h = harness()
  h.terrain.liquidHeightAt = () => SEA
  h.terrain.liquidKindAt = () => 'water'
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const v = createVehicle(h.game, h.terrain, kind, at)
  v.isLocal = true
  const riders = [{ vehicle: v, simulated: true }]
  let t = start, current = plan, revision = 1
  const floes = new Floes(h.game.scene, {
    plan: () => current,
    tuning: () => ({ tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value,
      damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: 9.81, massShare: seaFloeMassShare.value }),
    revision: () => revision, roomTime: () => t, riders: () => riders, view: out => out.set(0, 30, 0),
  }, h.world)
  // As ProceduralTerrain does: a wheel on the floe is on ice, with the floe's grip.
  h.terrain.groundAt = (x: number, y: number, z: number) => floes.under(x, y, z) ? 'ice' : 'rock'
  h.terrain.gripScaleAt = (x: number, y: number, z: number) => floes.gripOn(x, y, z) || 1
  h.terrain.floeTopAt = (x: number, z: number) => floes.topAt(x, z)
  const step = (n = 1): void => {
    for (let i = 0; i < n; i++) {
      v.fixedUpdate(FIXED_DT)
      floes.fixedUpdate(FIXED_DT)
      h.world.step()
      v.postPhysics(FIXED_DT)
      t += FIXED_DT
    }
  }
  /** The room's clock runs on with no step taken here: a paused game, a hidden tab, a room joined. */
  const wait = (seconds: number): void => { t += seconds }
  /** The world's slabs are planned afresh. */
  const replan = (next: FloePlan): void => { current = next; revision++ }
  /**
   * Where the vehicle, or a point given, is on the slab, metres in the slab's own frame, whichever way
   * that has drifted, turned and leaned. The lean is read from three heights of its top: left out, a
   * hull a metre up is 2 cm from its spot for every degree the slab leans.
   */
  const place = (at?: [number, number, number]): { x: number; z: number; heading: number } => {
    const f = floes.view(), i = plan.count - 1, cx = f.x[i], cz = f.z[i], top = floes.topAt(cx, cz)
    const normal = new THREE.Vector3(top - floes.topAt(cx + 1, cz), 1, top - floes.topAt(cx, cz + 1)).normalize()
    const level = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal).invert(), up = new THREE.Vector3(0, 1, 0)
    const b = v.body.translation(), p = at ? new THREE.Vector3(...at) : new THREE.Vector3(b.x, b.y, b.z)
    p.sub(new THREE.Vector3(cx, top, cz)).applyQuaternion(level).applyAxisAngle(up, f.heading[i])
    const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(v.body.rotation() as unknown as THREE.Quaternion).applyQuaternion(level).applyAxisAngle(up, f.heading[i])
    return { x: p.x, z: p.z, heading: Math.atan2(nose.z, nose.x) }
  }
  const onFloe = (): boolean => { const p = v.body.translation(); return overFloe(plan, plan.count - 1, { x: 0, z: 0, yaw: 0 }, p.x, p.z) && p.y > TOP - 1.5 }
  return { h, v, riders, input, floes, plan, step, wait, replan, place, time: () => t, onFloe }
}
/**
 * Two players' copies of one slab, tied as the room ties them while `leader` holds the claim on it:
 * its lean goes to the other, whose own records the room refuses. `open` false: nothing gets through.
 */
export function tie(leader: ReturnType<typeof scene>, other: ReturnType<typeof scene>): { open: boolean } {
  const link = { open: true }
  const end = (s: ReturnType<typeof scene>, id: number, send: (bytes: Uint8Array) => void): FloeSync => {
    const sync = new FloeSync({ now: s.time, me: () => id, relayed: () => true, send, delayOf: () => 0.1, ageOf: () => 0 })
    s.floes.authority = sync
    return sync
  }
  const follower = end(other, 2, () => {})
  end(leader, 1, bytes => { if (link.open) follower.receive(encodeFloe({ ...decodeFloe(bytes)!, id: 1 }, new Uint8Array(FLOE_BYTES))) })
  return link
}
/** How far the floe's outline reaches along +x, metres. */
export function reach(plan: FloePlan): number { let x = 0; while (overFloe(plan, 0, { x: 0, z: 0, yaw: 0 }, x + 0.25, 0)) x += 0.25; return x }
export const leanDeg = (floes: Floes): number => Math.atan(Math.hypot(floes.state[1], floes.state[2])) * 180 / Math.PI

/** A floe that wanders and turns as the planner's do, at the planner's own limits. */
export function driftingFloe(radius: number): FloePlan {
  const f = (v: number) => Float32Array.of(v)
  return { ...oneFloe(radius), amp: f(12), rate: f(2 * Math.PI / 600), phaseA: f(1), phaseB: f(2), swing: f(0.5), swingRate: f(2 * Math.PI / 800), swingPhase: f(3) }
}
