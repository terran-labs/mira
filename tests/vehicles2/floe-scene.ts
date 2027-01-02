/**
 * A sea with ice floes in it and one vehicle, on the real physics engine, stepped as the game steps
 * them (#1019). Shared by floe-ride.test.ts and no-reset.test.ts.
 */
import * as THREE from 'three/webgpu'
import { FLOE_BYTES, decodeFloe, encodeFloe } from '../../shared/protocol'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { surfaceSeaIceFriction } from '../../shared/params'
import { seaFloeDamping, seaFloeGiant, seaFloeMassShare, seaFloePeriod, seaFloeRefMass, seaFloeMoored, seaFloeTipAtRim, seaFloeTipMoored, seaFloeTipSmall } from '../../shared/seaFloeParams'
import { FloeSync } from '../../src/net/floeSync'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Floes } from '../../src/world/terrain/floes/Floes'
import { FLOE_FREEBOARD, planFloes, type FloePlan } from '../../src/world/terrain/floes/plan'
import { TONGUE } from '../../src/world/terrain/floes/shape'
import { overFloe } from '../../src/world/terrain/floes/tilt'
import { shelfDrop } from '../../src/world/terrain/seaLeads'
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
    tuning: () => ({ tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, tipMoored: seaFloeTipMoored.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value,
      damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: 9.81, massShare: seaFloeMassShare.value }),
    revision: () => revision, roomTime: () => t, riders: () => riders, view: out => out.set(0, 30, 0),
  }, h.world)
  // As ProceduralTerrain does: a wheel on the floe is on ice, with the floe's grip.
  h.terrain.groundAt = (x: number, y: number, z: number) => floes.under(x, y, z) ? 'ice' : 'rock'
  h.terrain.slabGripAt = (x: number, y: number, z: number) => floes.gripOn(x, y, z)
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
/** A round basin in the frozen sea, metres across from its middle to where the firm ice is drawn to end, with its shelf as the lead planner grades it. */
export const BASIN = 64
const CELL = 4, SHELF = 10
/** The solid ice or the bed at (x, z), metres. */
export const shelfAt = (x: number, z: number): number => Math.max(0, SEA - shelfDrop(BASIN - Math.hypot(x, z) > 0 ? Math.hypot(x, z) - BASIN + CELL : 0, SHELF))

/** One moored slab and its tongue in that basin, where the planner puts them. */
export function mooredPlan(seed = 1): FloePlan {
  const edge = (x: number, z: number): number => Math.hypot(x, z) - BASIN
  return planFloes(seed, 4096, SEA, [{ caps: [0, 0, 0, 0, BASIN], kind: 'basin', count: 0, moor: true }], (x, z, depth) => -edge(x, z) - CELL - depth * SHELF / 2.6,
    { giant: seaFloeGiant.value, drift: 0, moored: seaFloeMoored.value, shore: { edge, free: () => Infinity } })
}

/** That basin with one vehicle on the firm ice, `back` metres from the tongue's hinge and facing out along it. Along the way out, x is 0 at the hinge. */
export function mooredScene(kind: VehicleKind, back = 20, plan = mooredPlan()) {
  const m = plan.moorings![0], hinge = { x: plan.homeX[m.tongue] + TONGUE.hinge * m.x, z: plan.homeZ[m.tongue] + TONGUE.hinge * m.z }
  const s = scene(kind, new THREE.Vector3(0, 60, 0), RADIUS, plan)
  const { h } = s
  h.terrain.heightAt = shelfAt
  h.terrain.groundAt = (x, y, z) => s.floes.under(x, y, z) || shelfAt(x, z) > 0 ? 'ice' : 'rock'
  h.terrain.isSeaIceAt = (x, z) => shelfAt(x, z) > SEA - 0.5
  const n = 2 * Math.ceil((BASIN + 44) / CELL) + 1, at = (i: number): number => (i - (n - 1) / 2) * CELL
  const p = new Float32Array(n * n * 3), t = new Uint32Array((n - 1) * (n - 1) * 6)
  for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++) {
    p.set([at(i), shelfAt(at(i), at(j)), at(j)], (j * n + i) * 3)
    if (i + 1 < n && j + 1 < n) { const a = j * n + i; t.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k); k += 6 }
  }
  h.world.createCollider(RAPIER.ColliderDesc.trimesh(p, t, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(surfaceSeaIceFriction.value).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  h.world.step()
  /** Metres out from the hinge, and to the side of the way out. */
  const along = (at: { x: number; z: number } = s.v.body.translation()) => ({ out: (at.x - hinge.x) * m.x + (at.z - hinge.z) * m.z, side: (at.x - hinge.x) * -m.z + (at.z - hinge.z) * m.x })
  /** The point `out` metres from the hinge and `side` metres off the middle. */
  const spot = (out: number, side = 0) => ({ x: hinge.x + m.x * out - m.z * side, z: hinge.z + m.z * out + m.x * side })
  const heading = Math.atan2(-m.x, -m.z)
  /** Set a vehicle down there, facing out. */
  const put = (v: Vehicle, out: number, side = 0): void => {
    const q = spot(out, side), top = Math.max(shelfAt(q.x, q.z), s.floes.topAt(q.x, q.z))
    v.teleport(new THREE.Vector3(q.x, top + v.restHeight() + 0.05, q.z), heading)
  }
  /** Hold the way out at `pace` m/s, steering back to the middle. The jet rolls on its gear. */
  const drive = (pace: number): void => {
    const v = s.v.body.linvel(), { side } = along(), nose = new THREE.Vector3(0, 0, -1).applyQuaternion(s.v.body.rotation() as unknown as THREE.Quaternion)
    const off = nose.x * -m.z + nose.z * m.x, now = v.x * m.x + v.z * m.z
    const turn = Math.max(-1, Math.min(1, -(off + side * 0.08) * 1.5))
    if (kind === 'jet') Object.assign(s.input.state, { special: true, z: Math.max(0, Math.min(0.35, (pace - now) * 0.2)), w: turn, brakes: now > pace * 1.5 })
    else Object.assign(s.input.state, { y: Math.max(-0.3, Math.min(1, (pace - now) * 0.5 + 0.1)), x: turn, brakes: false })
  }
  put(s.v, -back)
  return { ...s, m, along, spot, put, drive, heading }
}
/** What a vehicle went through in one pass over the joint of tongue and slab, and on the firm ice before it. */
export interface Pass { over: boolean; plain: number; jolt: number; where: number; fast: number; slow: number; tip: number; lift: number; sunk: number; lean: number }
/**
 * Drive over the joint at `pace` m/s along a line `side` metres off the middle, out to sea or back (`way` -1), with the
 * `parked` ones beside. Jolts in m/s² and only going out also on the firm ice; tip and lean in degrees; how far the body
 * rises over and sinks under where it rode before the joint, metres.
 */
export function crossJoint(s: ReturnType<typeof mooredScene>, pace: number, side: number, way: 1 | -1 = 1, parked: Vehicle[] = []): Pass {
  const { v, m } = s, middle = 28 + Math.hypot(m.jointX, m.jointZ), up = new THREE.Vector3(), nose = new THREE.Vector3()
  const step = (): void => { for (const p of parked) p.fixedUpdate(FIXED_DT); s.step(); for (const p of parked) p.postPhysics(FIXED_DT) }
  const top = (out: number, aside: number): number => { const p = s.spot(out, aside); return Math.max(shelfAt(p.x, p.z), s.floes.topAt(p.x, p.z)) }
  const start = way > 0 ? -36 : middle + 8, from = s.spot(start, side)
  v.teleport(new THREE.Vector3(from.x, top(start, side) + v.restHeight() + 0.05, from.z), s.heading + (way > 0 ? 0 : Math.PI))
  Object.assign(s.input.state, { x: 0, y: 0, z: 0, w: 0, brakes: true })
  for (let i = 0; i < 3 / FIXED_DT; i++) step()
  const pass: Pass = { over: false, plain: 0, jolt: 0, where: 0, fast: 0, slow: Infinity, tip: 0, lift: -Infinity, sunk: -Infinity, lean: 0 }
  const height = (): number => { const p = v.body.translation(); return p.y - Math.max(shelfAt(p.x, p.z), s.floes.topAt(p.x, p.z)) }
  let vy = 0, ride = 0, rode = 0
  for (let t = 0; t < 40 && !pass.over; t += FIXED_DT) {
    const l = v.body.linvel(), at = s.along(), now = (l.x * m.x + l.z * m.z) * way
    nose.set(0, 0, -1).applyQuaternion(v.body.rotation() as unknown as THREE.Quaternion)
    const turn = Math.max(-1, Math.min(1, -(nose.x * -m.z + nose.z * m.x + (at.side - side) * 0.08) * 1.5 * way))
    if (v.kind === 'jet') Object.assign(s.input.state, { special: true, z: Math.max(0, Math.min(0.35, (pace - now) * 0.2)), w: turn, brakes: now > pace * 1.5 })
    else Object.assign(s.input.state, { y: Math.max(-0.3, Math.min(1, (pace - now) * 0.5 + 0.1)), x: turn, brakes: false })
    step()
    const after = v.body.linvel(), jolt = Math.abs(after.y - vy) / FIXED_DT, near = (at.out - 28) * way
    vy = after.y
    if (way > 0 && at.out > -14 && at.out < -4) pass.plain = Math.max(pass.plain, jolt)
    if (near > -14 && near < -8) { ride += height(); rode++ }
    if (near > -6 && near < 8) {
      const over = height() - ride / Math.max(1, rode), speed = Math.hypot(after.x, after.z)
      if (jolt > pass.jolt) { pass.jolt = jolt; pass.where = at.out }
      pass.fast = Math.max(pass.fast, speed); pass.slow = Math.min(pass.slow, speed)
      pass.lift = Math.max(pass.lift, over); pass.sunk = Math.max(pass.sunk, -over)
      pass.tip = Math.max(pass.tip, up.set(0, 1, 0).applyQuaternion(v.body.rotation() as unknown as THREE.Quaternion).angleTo(UP) * 180 / Math.PI)
      for (const out of [24, 31]) pass.lean = Math.max(pass.lean, Math.atan(Math.hypot(top(out + 1, 0) - top(out, 0), top(out, 1) - top(out, 0))) * 180 / Math.PI)
    }
    pass.over = near > 10
  }
  return pass
}
const UP = new THREE.Vector3(0, 1, 0)
/** A Buggy and an Omega with their brakes on at the slab's side rim, abreast of its middle, and the slab settled under them. */
export function parkAtSide(s: ReturnType<typeof mooredScene>, way: 1 | -1): Vehicle[] {
  const middle = 28 + Math.hypot(s.m.jointX, s.m.jointZ)
  let rim = 0
  for (;;) { const p = s.spot(middle, way * (rim + 2.5)); if (s.floes.topAt(p.x, p.z) === -Infinity) break; rim += 0.25 }
  const parked = (['buggy', 'omega'] as const).map((kind, i) => {
    const v = createVehicle(s.h.game, s.h.terrain, kind, new THREE.Vector3(0, 90, 0))
    v.isLocal = false; (v as unknown as { input: { brakes: boolean } }).input.brakes = true
    s.riders.push({ vehicle: v, simulated: true }); s.put(v, middle - 3 + 6 * i, way * rim)
    return v
  })
  for (let i = 0; i < 10 / FIXED_DT; i++) { for (const p of parked) p.fixedUpdate(FIXED_DT); s.step(); for (const p of parked) p.postPhysics(FIXED_DT) }
  return parked
}
/** How far the floe's outline reaches along +x, metres. */
export function reach(plan: FloePlan): number { let x = 0; while (overFloe(plan, 0, { x: 0, z: 0, yaw: 0 }, x + 0.25, 0)) x += 0.25; return x }
export const leanDeg = (floes: Floes): number => Math.atan(Math.hypot(floes.state[1], floes.state[2])) * 180 / Math.PI

/** A floe that wanders and turns as the planner's do, at the planner's own limits. */
export function driftingFloe(radius: number): FloePlan {
  const f = (v: number) => Float32Array.of(v)
  return { ...oneFloe(radius), amp: f(12), rate: f(2 * Math.PI / 600), phaseA: f(1), phaseB: f(2), swing: f(0.5), swingRate: f(2 * Math.PI / 800), swingPhase: f(3) }
}
