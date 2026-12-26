/**
 * Headless scenarios for the Mira buggy, shared by its invariant tests (tests/vehicles/mira.test.ts)
 * and the handling report (tools/handling-report.ts). The tests assert what must stay true; the
 * report prints the numbers the owner tunes by feel. Forward is local -Z.
 */
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../src/core/physics'
import { type Bed, makeBed } from './harness'
import type { SurfaceKind } from '../../src/world/terrain/surface'

export const G = 9.81

/** Put every parameter back to its default. */
export const resetParams = () => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
}

export const speed = (b: MiraBuggy) => {
  const v = b.body.linvel()
  return Math.hypot(v.x, v.y, v.z)
}
export const rot = (b: MiraBuggy) => {
  const r = b.body.rotation()
  return new THREE.Quaternion(r.x, r.y, r.z, r.w)
}
export const axis = (b: MiraBuggy, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(rot(b))
export const pos = (b: MiraBuggy) => {
  const t = b.body.translation()
  return new THREE.Vector3(t.x, t.y, t.z)
}

/** The flat test bed can also stand in for the frozen sea or a level floating slab. */
export const ground: { surface?: SurfaceKind | 'iceSlab' | 'seaIce' } = {}

export async function spawn(heading = 0, y = 1.5): Promise<{ bed: Bed; b: MiraBuggy }> {
  const bed = await makeBed()
  const kind = ground.surface
  if (kind === 'iceSlab') bed.terrain.slabGripAt = () => 1
  else if (kind === 'seaIce') bed.terrain.isSeaIceAt = () => true
  else if (kind) bed.terrain.surfaceAt = () => kind
  const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, y, 0), heading))
  b.isLocal = false
  return { bed, b }
}

/** Put the buggy in the air at speed along its nose with wings already open. */
export async function flying(altitude = 60, v = 35): Promise<{ bed: Bed; b: MiraBuggy }> {
  const s = await spawn(0, altitude)
  s.b.input.special = true
  s.b.wingState = 1
  s.b.areWingsOpen = true
  s.b.body.setLinvel({ x: 0, y: 0, z: -v }, true)
  return s
}

/** Tilt gravity to stand the flat test bed in for a slope rising toward local -Z. */
export const slope = (bed: Bed, deg: number) => {
  const a = deg * THREE.MathUtils.DEG2RAD
  bed.game.world.gravity = { x: 0, y: -G * Math.cos(a), z: G * Math.sin(a) }
}

/** Cruise at v (m/s) long enough for the smart suspension to settle at its speed setting. */
export const cruise = async (v: number) => {
  const { bed, b } = await spawn()
  bed.run(1)
  b.input.y = 1
  b.motorSpeed = v
  bed.run(4, () => {
    const l = b.body.linvel()
    b.body.setLinvel({ x: 0, y: l.y, z: -v }, true)
  })
  return { bed, b }
}

/** Half sine ridge, `height` by `length` m, across x0..x1, starting 6 m ahead of the buggy. */
export const ridge = (bed: Bed, b: MiraBuggy, x0: number, x1: number, height: number, length: number) => {
  const z = pos(b).z - 6
  const pts: number[] = []
  for (let i = 0; i <= 16; i++) {
    for (const x of [x0, x1]) pts.push(x, height * Math.sin((Math.PI * i) / 16), z - (length * i) / 16, x, -0.5, z - (length * i) / 16)
  }
  bed.game.world.createCollider(
    RAPIER.ColliderDesc.convexHull(new Float32Array(pts))!.setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
}

/** Run and report the highest hop above the starting height, the worst roll and body strikes. */
export const ride = (bed: Bed, b: MiraBuggy, seconds: number) => {
  const y0 = pos(b).y
  const w = bed.game.world
  let hop = 0, roll = 0, strikes = 0, touching = false
  bed.run(seconds, () => {
    hop = Math.max(hop, pos(b).y - y0)
    roll = Math.max(roll, Math.abs(Math.asin(axis(b, 1, 0, 0).y)) * THREE.MathUtils.RAD2DEG)
    let c = false
    for (const col of [b.hull, b.roof, b.skid]) {
      w.contactPairsWith(col, (o) => w.contactPair(col, o, (m) => { if (m.numSolverContacts() > 0) c = true }))
    }
    if (c && !touching) strikes++
    touching = c
  })
  return { hop, roll, strikes, upright: axis(b, 0, 1, 0).y }
}

/** The planted suspension settings: firmer bump stop, more travel, slower rebound. */
export const planted = () => {
  params.set('buggy.rebound', 3); params.set('buggy.rideHeight', 0.25); params.set('buggy.bumpStop', 1.5)
}

/** A `height` m ridge (full width, or only the left half when `oneSided`) at 42 m/s. */
export const bump = async (oneSided = false, height = 0.4, seconds = 6) => {
  const { bed, b } = await cruise(42)
  ridge(bed, b, -50, oneSided ? 0 : 50, height, 6)
  return { ...ride(bed, b, seconds), wheels: b.wheelsGrounded }
}

/** Dropped 4 m while cruising at 30 m/s. */
export const drop = async () => {
  const { bed, b } = await cruise(30)
  const p = pos(b)
  b.body.setTranslation({ x: p.x, y: p.y + 4, z: p.z }, true)
  return { ...ride(bed, b, 4), wheels: b.wheelsGrounded }
}

/** Thrown sideways at 20 m/s from rest: how far it goes, when it stops and when it faces its travel. */
export const sideways = async () => {
  const { bed, b } = await spawn()
  bed.run(3)
  const x0 = pos(b).x
  b.body.setLinvel({ x: 20, y: 0, z: 0 }, true)
  let t = 0, stopped = Infinity, faced = Infinity
  bed.run(6, () => {
    t += 0.02
    const v = b.body.linvel(), sp = Math.hypot(v.x, v.z), f = axis(b, 0, 0, -1)
    if (stopped === Infinity && sp < 3) stopped = t
    if (faced === Infinity && sp > 3 && (f.x * v.x + f.z * v.z) / sp > 0.97) faced = t
  })
  return { distance: pos(b).x - x0, stopped, faced, upright: axis(b, 0, 1, 0).y }
}

/** Signed angle (degrees) from the nose to the velocity, positive when it is to the nose's right. */
export const slip = (b: MiraBuggy) => {
  const f = axis(b, 0, 0, -1), v = b.body.linvel()
  return Math.atan2(f.z * v.x - f.x * v.z, f.x * v.x + f.z * v.z) * 180 / Math.PI
}

/**
 * Yaw the buggy `angle` degrees off its travel at `speed` m/s, then hold full counter-steer or let
 * go. Seconds until the slide is over for good (Infinity if not within 5 s), and the worst upright.
 */
export const kick = async (speed: number, angle: number, counterSteer: boolean) => {
  const { bed, b } = await spawn()
  bed.run(2)
  b.body.setLinvel({ x: 0, y: 0, z: -speed }, true); b.motorSpeed = speed; b.input.y = 1
  bed.run(1.5, () => { const v = b.body.linvel(); b.body.setLinvel({ x: 0, y: v.y, z: -speed }, true) })
  b.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angle * Math.PI / 180).multiply(rot(b)), true)
  b.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  let t = 0, recovered = Infinity, upright = 1
  bed.run(5, () => {
    t += 0.02
    const s = slip(b)
    b.input.x = counterSteer && Math.abs(s) > 1 ? Math.sign(s) : 0
    if (recovered === Infinity && Math.abs(s) < 3 && Math.abs(b.body.angvel().y) < 0.3) recovered = t
    else if (Math.abs(s) > 6) recovered = Infinity
    upright = Math.min(upright, axis(b, 0, 1, 0).y)
  })
  return { recovered, upright }
}

/**
 * Open the wings in the air, nose toward -Z, moving 30 m/s toward +X (fully sideways), under
 * flight model `model`. Degrees between the motion and the nose after `seconds`, and the speed.
 */
export const deploy = async (model: number, seconds: number) => {
  params.set('buggy.flightModel', model)
  const { bed, b } = await spawn(0, 200)
  b.body.setLinvel({ x: 30, y: 0, z: 0 }, true)
  b.input.special = true
  bed.run(seconds)
  const v = b.body.linvel(), sp = Math.hypot(v.x, v.y, v.z), f = axis(b, 0, 0, -1)
  return { off: Math.acos(Math.min(1, (f.x * v.x + f.y * v.y + f.z * v.z) / sp)) * 180 / Math.PI, speed: sp }
}

/** Fly at 35 m/s pitched `pitch` radians under flight model `model` for half a second. */
export const pitchedGlide = async (model: number, pitch: number) => {
  params.set('buggy.flightModel', model)
  const { bed, b } = await flying(300, 35)
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch).multiply(rot(b))
  b.body.setRotation(q, true)
  const f = axis(b, 0, 0, -1)
  b.body.setLinvel({ x: f.x * 35, y: f.y * 35, z: f.z * 35 }, true)
  let climb = 0
  bed.run(0.5, () => { climb = b.body.linvel().y })
  return { speed: speed(b), climb }
}

/** Degrees the course has turned one second after full lock at cruise speed `v`, and the upright after two. */
export const courseChange = async (v: number) => {
  const { bed, b } = await cruise(v)
  const course = () => Math.atan2(b.body.linvel().x, -b.body.linvel().z)
  const c0 = course()
  b.input.x = 1
  bed.run(1)
  const after1 = Math.abs(course() - c0) * THREE.MathUtils.RAD2DEG
  bed.run(1)
  return { after1, upright: axis(b, 0, 1, 0).y }
}

/** From rest on a `deg` degree slope under full throttle for 4 s: metres climbed along it. */
export const climb = async (deg: number) => {
  const { bed, b } = await spawn()
  bed.run(1)
  slope(bed, deg)
  b.input.y = 1
  const z0 = pos(b).z
  let motorMin = Infinity
  bed.run(4, () => { motorMin = Math.min(motorMin, b.motorSpeed) })
  return { climbed: z0 - pos(b).z, motorMin }
}

/** A lava pool `depth` m deep over the flat bed for |z| < 30, dry beyond; settled for 4 s. */
export const lavaPool = async (depth: number) => {
  const bed = await makeBed()
  bed.terrain.liquidHeightAt = (_x, z) => (Math.abs(z) < 30 ? depth : -Infinity)
  bed.terrain.liquidKindAt = () => 'lava'
  const b = bed.add(new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, depth + 1.5, 0), 0))
  b.isLocal = false
  bed.run(4)
  return { bed, b }
}

/** Seconds under full throttle to leave a lava pool `depth` m deep (Infinity if not within 40 s). */
export const lavaEscape = async (depth: number) => {
  const { bed, b } = await lavaPool(depth)
  b.input.y = 1
  let t = 0
  while (pos(b).z > -31 && t < 40) {
    bed.run(0.5)
    t += 0.5
  }
  return { seconds: pos(b).z <= -31 ? t : Infinity, bed, b }
}

/**
 * Full lock at cruise speed `v` (throttle held) for `seconds`: the course change after one
 * second, and at the end the speed, the turn radius (speed over yaw rate), the lateral g; and
 * over the run the worst upright and the largest slide angle (nose to travel).
 */
export const fullLock = async (v: number, seconds = 2) => {
  const { bed, b } = await cruise(v)
  const course = () => Math.atan2(b.body.linvel().x, -b.body.linvel().z)
  const c0 = course()
  b.input.x = 1
  let t = 0, after1 = 0, upright = 1, worstSlip = 0
  bed.run(seconds, () => {
    t += FIXED_DT
    if (after1 === 0 && t >= 1 - 1e-6) after1 = Math.abs(course() - c0) * THREE.MathUtils.RAD2DEG
    upright = Math.min(upright, axis(b, 0, 1, 0).y)
    worstSlip = Math.max(worstSlip, Math.abs(slip(b)))
  })
  const l = b.body.linvel(), sp = Math.hypot(l.x, l.z), yaw = Math.abs(b.body.angvel().y)
  return { after1, speed: sp, radius: yaw > 1e-6 ? sp / yaw : Infinity, lateralG: (sp * yaw) / G, upright, worstSlip }
}

/**
 * A steering step at cruise speed `v`: `lock` (1 full) held for one second, then let go for
 * six. The largest slide angle (nose to travel) over the run, and the seconds after letting go
 * until the slide is over for good (Infinity if it never is).
 */
export const steerStep = async (v: number, lock: number) => {
  const { bed, b } = await cruise(v)
  let t = 0, worstSlip = 0, settled = Infinity
  bed.run(7, () => {
    t += FIXED_DT
    b.input.x = t <= 1 ? lock : 0
    const s = Math.abs(slip(b))
    worstSlip = Math.max(worstSlip, s)
    if (t <= 1) return
    const still = s < 3 && Math.abs(b.body.angvel().y) < 0.3
    if (still && settled === Infinity) settled = t - 1
    else if (s > 6) settled = Infinity
  })
  return { worstSlip, settled }
}

/**
 * Dropped upside down from 1.6 m while moving forward at `v` m/s (with a 2 m/s sink), hands
 * off, on flat ground, for `seconds`. Seconds spent on its roof (more than 60 degrees past level)
 * and metres slid there; the time from which it stays upright for good (Infinity if it never
 * does); whether every value stayed finite.
 */
export const roofLanding = async (v: number, seconds = 15) => {
  const { bed, b } = await spawn(0, 3)
  bed.run(2)
  b.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI), true)
  b.body.setTranslation({ x: 0, y: 1.6, z: 0 }, true)
  b.body.setLinvel({ x: 0, y: -2, z: -v }, true)
  b.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  let t = 0, onRoof = 0, roofSlide = 0, upright = Infinity, finite = true, last = pos(b)
  bed.run(seconds, () => {
    t += FIXED_DT
    const up = axis(b, 0, 1, 0).y, p = pos(b), w = b.body.angvel()
    if (![p.x, p.y, p.z, w.x, w.y, w.z].every(Number.isFinite)) finite = false
    if (up < -0.5) { onRoof += FIXED_DT; roofSlide += Math.hypot(p.x - last.x, p.z - last.z) }
    last = p
    if (up > 0.8) { if (upright === Infinity) upright = t } else upright = Infinity
  })
  return { onRoof, roofSlide, upright, finite }
}

/**
 * A quick flick at cruise speed `v`: full left for half a second, full right for half a
 * second, then let go for two. The largest slide angle and the worst upright over the run, and
 * the slide angle at the end (near 0: it settled on a line).
 */
export const flick = async (v = 45) => {
  const { bed, b } = await cruise(v)
  let t = 0, upright = 1, worstSlip = 0
  bed.run(3, () => {
    t += FIXED_DT
    b.input.x = t < 0.5 ? -1 : t < 1 ? 1 : 0
    upright = Math.min(upright, axis(b, 0, 1, 0).y)
    worstSlip = Math.max(worstSlip, Math.abs(slip(b)))
  })
  return { worstSlip, upright, endSlip: Math.abs(slip(b)) }
}

/**
 * Off the ground at 30 m/s with the nose yawed `yaw` degrees from its travel (as after a crash),
 * wings shut and hands off: how many degrees the nose turns toward its travel in one second.
 * Only the tail fin acting in the air turns it.
 */
export const airStraighten = async (yaw = 30) => {
  const { bed, b } = await spawn(0, 120)
  b.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
  b.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw * THREE.MathUtils.DEG2RAD), true)
  b.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  const off = () => { const f = axis(b, 0, 0, -1), v = b.body.linvel(); return Math.abs(Math.atan2(f.x * v.z - f.z * v.x, f.x * v.x + f.z * v.z)) * THREE.MathUtils.RAD2DEG }
  const before = off()
  bed.run(1)
  return before - off()
}

/**
 * Arrival at the current tyre size, the four ways a buggy arrives in the game: `spawn` (built at a
 * spawn point 2 m up), `respawn` (teleported there after settling), `switch` (the arrival cloud
 * holds it and lets go, as switching vehicle in place does) and `remote` (another player's buggy
 * built at its owner's resting position, the cloud shown without a hold). `hop` is the rebound:
 * after the lowest point of the landing (in the first 1.5 s from the first wheel contact once
 * free), the highest it rises above where it comes to rest. Also the readout and wheels at the end.
 */
export const arrive = async (how: 'spawn' | 'respawn' | 'switch' | 'remote') => {
  const { Materialize } = await import('../../src/vehicles/effects/Materialize')
  const bed = await makeBed()
  const at = new THREE.Vector3(0, 2, 0)
  if (how === 'remote') at.y = 0
  const b = bed.add(new MiraBuggy(bed.game, bed.terrain, at, 0))
  b.isLocal = false
  if (how === 'remote') b.teleport(at.setY(b.restHeight()), 0)
  const m = new Materialize(bed.game, bed.terrain)
  if (how === 'respawn' || how === 'switch') bed.run(3)
  if (how === 'respawn') b.teleport(new THREE.Vector3(0, 2, 0), 0)
  if (how === 'switch') void m.begin(b, { carry: { linvel: { x: 0, y: 0, z: 0 }, angvel: { x: 0, y: 0, z: 0 } } })
  if (how === 'remote') void m.begin(b, { hold: false })
  const ys: number[] = []
  let touched = false
  bed.run(8, () => {
    m.fixedUpdate?.(FIXED_DT)
    m.postPhysics()
    if (m.isHeld(b)) return
    if (!touched && b.wheelsGrounded > 0) touched = true
    if (!touched) return
    ys.push(pos(b).y)
  })
  const rest = ys[ys.length - 1]
  const window = ys.slice(0, Math.round(1.5 / FIXED_DT))
  const low = window.indexOf(Math.min(...window))
  m.dispose()
  return { hop: Math.max(...ys.slice(low)) - rest, readout: b.heightAboveSurface(), wheels: b.wheelsGrounded, rest }
}

/**
 * A handbrake turn from a cruise at `v`: Shift tapped for `hold` seconds with `steer` and
 * `throttle` held, steering kept for 0.5 s more, then let go for 3 s. Course change at the end
 * of the steering (degrees), the largest slide angle, the speed kept, and whether the slide is
 * over 3 s after letting go. `shift` false runs the same without Shift, for comparison.
 */
export const handbrakeTurn = async (v: number, steer: number, throttle: number, shift = true, hold = 0.6) => {
  const { bed, b } = await cruise(v)
  const l0 = b.body.linvel(), c0 = Math.atan2(l0.x, -l0.z)
  const steerEnd = hold + 0.5
  let t = 0, worstSlip = 0, course = 0, kept = 0, upright = 1, endSlip = 0
  bed.run(steerEnd + 3, () => {
    t += FIXED_DT
    b.input.x = t <= steerEnd ? steer : 0; b.input.y = throttle; b.input.brakes = shift && t <= hold
    const s = Math.abs(slip(b))
    worstSlip = Math.max(worstSlip, s); endSlip = s
    upright = Math.min(upright, axis(b, 0, 1, 0).y)
    if (Math.abs(t - steerEnd) < FIXED_DT / 2) {
      const l = b.body.linvel()
      let d = Math.atan2(l.x, -l.z) - c0
      d = Math.atan2(Math.sin(d), Math.cos(d))
      course = Math.abs(d) * THREE.MathUtils.RAD2DEG
      kept = Math.hypot(l.x, l.z) / v
    }
  })
  return { course, worstSlip, kept, upright, endSlip }
}
