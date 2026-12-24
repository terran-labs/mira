/**
 * Glacial cast (issue #863): the plan and the room clock turned into each animal's body and pose.
 *
 * Pure functions of the plan, the world and `t` (the shown room clock), so two players see the same
 * penguin on the same step. Trigonometry lives here, never in the plan.
 */
import type { FoxPose, PenguinPose, SealPose } from './models/types'
import {
  FOX_TROT, PENGUIN_SLIDE, PENGUIN_WALK, routeAt, type FoxRound, type IceWorld, type PenguinFile, type SealMember,
} from './plan'

/** Where an animal's root is and how it is turned. Yaw 0 faces +X; pitch + lifts the nose; roll + lowers the right side. */
export interface IceBody {
  x: number; y: number; z: number
  yaw: number; pitch: number; roll: number
  /** What it is doing, for the family's small reactions (looks at visitors, seals watching penguins). */
  act: string
}

export const newBody = (): IceBody => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, act: '' })

export const newPenguinPose = (): PenguinPose => ({
  headYaw: 0, headPitch: 0, headRoll: 0, blink: 0, prone: 0, stride: 0, gait: 0, flap: 0, flipperSpread: 0,
  kickPhase: 0, kick: 0, bill: 0, display: 0,
})
export const newSealPose = (): SealPose => ({
  headYaw: 0, headPitch: 0, headRoll: 0, blink: 0, bend: 0, strokePhase: 0, stroke: 0, arch: 0, foreL: 0, foreR: 0,
  scratch: 0, yawn: 0,
})
export const newFoxPose = (): FoxPose => ({
  headYaw: 0, headPitch: 0, headRoll: 0, blink: 0, stride: 0, gait: 0, crouch: 0, pounce: 0, curl: 0,
  tailLift: 0, tailSway: 0, ears: 0, playBow: 0,
})

const at = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }
const clamp01 = (u: number): number => (u < 0 ? 0 : u > 1 ? 1 : u)
const ease = (u: number): number => { const c = clamp01(u); return c * c * (3 - 2 * c) }
const wrap = (t: number, p: number): number => ((t % p) + p) % p
const yawOf = (hx: number, hz: number): number => Math.atan2(-hz, hx)
/** Blink now and then: a short closure every few seconds, seeded by phase. */
const blinkAt = (t: number, phase: number): number => { const u = wrap(t + phase, 4.3); return u < 0.14 ? Math.sin(u / 0.14 * Math.PI) : 0 }

/** Slope pitch from the ground just ahead and behind (+ nose up). */
function slopePitch(world: IceWorld, x: number, z: number, hx: number, hz: number): number {
  const a = world.ground(x + hx * 0.4, z + hz * 0.4), b = world.ground(x - hx * 0.4, z - hz * 0.4)
  return Math.atan2(a - b, 0.8)
}

/**
 * One penguin of a file at time t.
 * The cycle: waddle up in file, huddle and dither at the brow, slide down in a cascade, waddle home,
 * mill about at home.
 */
export function penguinAt(file: PenguinFile, m: number, world: IceWorld, t: number, body: IceBody, pose: PenguinPose): void {
  const member = file.members[m]
  const s = member.scale
  const u = wrap(t + file.offset, file.period)
  const walkUp = file.walkUp, dither = file.dither, cascade = file.cascade, walkBack = file.walkBack
  pose.blink = blinkAt(t, member.phase)
  pose.prone = 0; pose.gait = 0; pose.flap = 0; pose.kick = 0; pose.flipperSpread = 0.15; pose.display = 0; pose.bill = 0
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  body.roll = 0
  const waddle = (route: typeof file.up, dist: number, act: string): void => {
    routeAt(route, dist, at)
    body.x = at.x; body.y = at.y; body.z = at.z; body.yaw = yawOf(at.hx, at.hz)
    body.pitch = 0.4 * slopePitch(world, at.x, at.z, at.hx, at.hz)
    pose.gait = 1
    pose.stride = dist / (0.16 * s) // about one short step every 16 cm
    pose.flipperSpread = 0.35 + 0.1 * Math.sin(pose.stride * 0.5)
    body.act = act
  }
  if (u < walkUp + dither) {
    // In file, the leader first; each stops at its own spot in the huddle behind the brow.
    const lead = u * PENGUIN_WALK - member.gap
    const routeEnd = file.up.length
    if (lead < routeEnd - member.back) {
      waddle(file.up, Math.max(0, lead), 'file')
      if (lead < 0) { pose.gait = 0; body.act = 'wait' }
      return
    }
    // The huddle: shuffling, peering over the edge, nudging forward and thinking better of it.
    routeAt(file.up, routeEnd - member.back, at)
    const ax = -at.hz, az = at.hx
    const shuffle = 0.12 * Math.sin(t * 0.9 + member.phase)
    body.x = at.x + ax * (member.across + shuffle); body.z = at.z + az * (member.across + shuffle)
    body.y = world.ground(body.x, body.z)
    body.yaw = yawOf(at.hx, at.hz) + 0.35 * Math.sin(t * 0.37 + member.phase)
    body.pitch = 0.3 * slopePitch(world, body.x, body.z, at.hx, at.hz)
    pose.headPitch = 0.35 + 0.15 * Math.sin(t * 0.6 + member.phase) // looking down the slope
    pose.headYaw = 0.5 * Math.sin(t * 0.23 + member.phase * 1.7) // and round at the others
    pose.flipperSpread = 0.4 + 0.25 * Math.max(0, Math.sin(t * 1.3 + member.phase))
    pose.gait = 0.25 * Math.max(0, Math.sin(t * 0.8 + member.phase))
    pose.stride = t * 3
    body.act = 'dither'
    return
  }
  const v = u - walkUp - dither
  if (v < cascade) {
    const go = v - member.follow
    if (go < 0) {
      // Still at the top, watching the ones already sliding; soon it leans, tips and goes.
      routeAt(file.up, file.up.length - member.back, at)
      const ax = -at.hz, az = at.hx
      body.x = at.x + ax * member.across; body.z = at.z + az * member.across
      body.y = world.ground(body.x, body.z)
      body.yaw = yawOf(at.hx, at.hz)
      body.pitch = 0
      pose.headPitch = 0.45; pose.flipperSpread = 0.55
      body.act = 'dither'
      return
    }
    // Belly down, flippers and feet pushing at first, then a glide that slows on the flat.
    const slideLen = file.slide.length
    const tip = Math.min(1, go / 0.6)
    const dist = Math.min(slideLen, PENGUIN_SLIDE * go * (1 - 0.25 * Math.min(1, go * PENGUIN_SLIDE / Math.max(1, slideLen))))
    const pop = ease((go - slideLen / (PENGUIN_SLIDE * 0.75)) / 1.2)
    routeAt(file.slide, dist, at)
    const ax = -at.hz, az = at.hx
    const lane = member.across * 0.6 * (1 - pop)
    body.x = at.x + ax * lane; body.z = at.z + az * lane
    body.y = world.ground(body.x, body.z)
    body.yaw = yawOf(at.hx, at.hz)
    body.pitch = slopePitch(world, body.x, body.z, at.hx, at.hz) * (1 - pop)
    pose.prone = ease(tip) * (1 - pop)
    pose.kick = (file.slope ? 0.4 : 1) * pose.prone * (1 - Math.min(1, dist / Math.max(1, slideLen)))
    pose.kickPhase = t * 9 + member.phase
    pose.flap = pose.prone * 0.6 * Math.sin(t * 5 + member.phase)
    pose.flipperSpread = 0.3 + 0.5 * pose.prone
    pose.headPitch = -0.35 * pose.prone // head up while sliding
    body.act = pop > 0.5 ? 'file' : 'slide'
    return
  }
  const w = v - cascade
  if (w < walkBack) {
    waddle(file.back, Math.max(0, w * PENGUIN_WALK - member.gap), 'file')
    if (w * PENGUIN_WALK - member.gap < 0) {
      // Not yet gone: still standing at the runout, shaking off.
      routeAt(file.back, 0, at)
      pose.gait = 0
      pose.flipperSpread = 0.5 + 0.4 * Math.max(0, Math.sin(t * 7 + member.phase))
      body.act = 'wait'
    }
    return
  }
  // Milling at home: small wanders round the spot, preening, the odd head-up call.
  const x0 = file.home[0], z0 = file.home[1]
  const r = 0.6 + 0.5 * member.across
  const wa = t * 0.05 + member.phase
  body.x = x0 + Math.cos(wa) * r + member.across * 0.8
  body.z = z0 + Math.sin(wa) * r + member.back * 0.8
  body.y = world.ground(body.x, body.z)
  body.yaw = wa + Math.PI / 2
  body.pitch = 0
  pose.gait = 0.3
  pose.stride = t * 2
  const preen = Math.max(0, Math.sin(t * 0.21 + member.phase))
  pose.headPitch = 0.6 * preen * preen
  pose.headYaw = 0.9 * Math.sin(t * 0.33 + member.phase) * preen
  const call = wrap(t + member.phase * 3, 47)
  pose.display = call < 3 ? Math.sin(call / 3 * Math.PI) : 0
  pose.bill = pose.display * (0.5 + 0.5 * Math.sin(t * 9))
  body.act = 'mill'
}

/** A seal's lounging round at time t: lie, roll over, scratch, arch, yawn, doze; now and then hitch to its other spot. */
export function sealAt(seal: SealMember, index: number, world: IceWorld, t: number, body: IceBody, pose: SealPose): void {
  const u = wrap(t + seal.offset, seal.period * 2)
  const half = seal.period
  // Which spot: the first half of the double round at A, the second at B, with a slow hitch between.
  const hitch = 14
  const atB = u >= half
  const local = atB ? u - half : u
  const from = atB ? seal.a : seal.b, to = atB ? seal.b : seal.a
  const hf = atB ? seal.ha : seal.hb, ht = atB ? seal.hb : seal.ha
  pose.blink = blinkAt(t, index * 1.7)
  pose.stroke = 0; pose.strokePhase = 0; pose.bend = 0; pose.arch = 0; pose.foreL = 0; pose.foreR = 0; pose.scratch = 0; pose.yawn = 0
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  body.roll = 0
  if (local < hitch) {
    // A galumph: the body humps and the seal inches along, a few metres in a quarter minute.
    const k = ease(local / hitch)
    const dx = to[0] - from[0], dz = to[1] - from[1], d = Math.sqrt(dx * dx + dz * dz) || 1
    body.x = from[0] + dx * k; body.z = from[1] + dz * k
    body.y = world.ground(body.x, body.z)
    const settle = Math.min(1, local / 2, (hitch - local) / 2)
    const hx = dx / d * settle + (local < hitch / 2 ? hf[0] : ht[0]) * (1 - settle)
    const hz = dz / d * settle + (local < hitch / 2 ? hf[1] : ht[1]) * (1 - settle)
    body.yaw = yawOf(hx, hz)
    body.pitch = 0
    pose.arch = 0.35 * settle * Math.max(0, Math.sin(local * 2.4))
    pose.bend = 0.15 * settle * Math.sin(local * 1.2)
    pose.headPitch = -0.2 * settle
    body.act = 'hitch'
    return
  }
  body.x = to[0]; body.z = to[1]; body.y = world.ground(to[0], to[1])
  body.yaw = yawOf(ht[0], ht[1])
  body.pitch = 0
  // The lounging round, in fractions of what is left of the half round.
  const span = half - hitch, f = (local - hitch) / span
  const breathe = 0.04 * Math.sin(t * 0.8 + index)
  pose.arch = breathe
  pose.bend = 0.12 * Math.sin(t * 0.05 + index)
  body.act = 'lounge'
  if (f < 0.12) {
    pose.blink = Math.max(pose.blink, 0.85) // dozing
    body.act = 'doze'
  } else if (f < 0.45) {
    // Rolls onto its back, waves a fore flipper lazily, rolls back.
    const k = (f - 0.12) / 0.33
    const over = ease(k / 0.18) * ease((1 - k) / 0.18)
    body.roll = Math.PI * 0.92 * over * (index % 2 ? 1 : -1)
    pose.foreL = over * (0.4 + 0.3 * Math.max(0, Math.sin(t * 0.9)))
    pose.foreR = over * (0.4 + 0.3 * Math.max(0, Math.sin(t * 0.7 + 1)))
    pose.headPitch = -0.3 * over
    body.act = 'roll'
  } else if (f < 0.6) {
    // A scratch at the flank with a fore flipper.
    const k = (f - 0.45) / 0.15
    const on = ease(k / 0.2) * ease((1 - k) / 0.2)
    pose.foreR = 0.9 * on
    pose.scratch = t * 11
    pose.bend = 0.3 * on
    pose.headYaw = 0.5 * on
    body.act = 'scratch'
  } else if (f < 0.78) {
    // The banana: head and tail up at once, held, let down.
    const k = (f - 0.6) / 0.18
    pose.arch = 0.9 * ease(k / 0.25) * ease((1 - k) / 0.25)
    body.act = 'arch'
  } else if (f < 0.88) {
    const k = (f - 0.78) / 0.1
    pose.yawn = Math.sin(clamp01(k) * Math.PI)
    pose.headPitch = -0.35 * pose.yawn
    body.act = 'yawn'
  }
}

/**
 * A fox of the pair at time t. The round: trot to the next stop, then at the stop listen with the
 * head tilting side to side, and either leap nose first into the snow and come up shaking it off, or
 * play with the other fox (a play bow and a chase round in a loop). Nothing is ever under the snow.
 */
export function foxAt(round: FoxRound, which: 0 | 1, world: IceWorld, t: number, body: IceBody, pose: FoxPose): void {
  const lagT = which ? round.lag / FOX_TROT : 0
  const u = wrap(t + round.offset - lagT, round.period)
  const leg = round.trot + round.stay
  const i = Math.floor(u / leg)
  const v = u - i * leg
  const n = round.stops.length
  const sAt = round.stops[i % n]
  const sNext = i + 1 < n ? round.stops[i + 1] : round.route.length
  pose.blink = blinkAt(t, which * 2.1)
  pose.gait = 0; pose.crouch = 0; pose.pounce = 0; pose.curl = 0; pose.playBow = 0; pose.ears = 0.3
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  pose.tailLift = 0; pose.tailSway = 0.2 * Math.sin(t * 1.1 + which)
  body.roll = 0; body.pitch = 0
  const side = which ? 1.2 : -1.2
  if (v < round.trot) {
    const dist = sAt + (sNext - sAt) * (v / round.trot)
    routeAt(round.route, dist, at)
    body.x = at.x - at.hz * side * 0.5; body.z = at.z + at.hx * side * 0.5
    body.y = world.ground(body.x, body.z)
    body.yaw = yawOf(at.hx, at.hz)
    body.pitch = 0.6 * slopePitch(world, body.x, body.z, at.hx, at.hz)
    pose.gait = 0.5
    pose.stride = dist / 0.55
    pose.tailLift = 0.1
    body.act = 'trot'
    return
  }
  routeAt(round.route, sNext, at)
  const hx = at.hx, hz = at.hz
  const w = v - round.trot
  const play = i % 3 === 2
  body.yaw = yawOf(hx, hz)
  if (play) {
    // Play: a bow to the other fox, then a chase round a small loop, then a sit.
    const cx = at.x, cz = at.z
    if (w < 2) {
      body.x = cx + side * -hz; body.z = cz + side * hx
      body.yaw = yawOf(-side * -hz, -side * hx) // facing each other
      pose.playBow = Math.sin(clamp01(w / 2) * Math.PI)
      pose.tailLift = 0.8 * pose.playBow
      pose.tailSway = 0.6 * Math.sin(t * 8)
      body.act = 'play'
    } else if (w < 7) {
      const a = (w - 2) * 1.6 + (which ? Math.PI : 0)
      body.x = cx + Math.cos(a) * 2.2; body.z = cz + Math.sin(a) * 2.2
      body.yaw = -a - Math.PI / 2
      pose.gait = 1
      pose.stride = (w - 2) * 6
      pose.tailLift = 0.4
      body.act = 'play'
    } else {
      body.x = cx + side * -hz; body.z = cz + side * hx
      pose.crouch = 0.5
      pose.ears = 0.5
      body.act = 'rest'
    }
    body.y = world.ground(body.x, body.z)
    return
  }
  // Listen, then the leap: up and over in a high arc, nose first into the snow, a moment buried, out and shake.
  const lx = at.x - hz * side * 0.5, lz = at.z + hx * side * 0.5
  body.x = lx; body.z = lz
  const listen = 3.2, leap = 1.0, buried = 0.9
  if (w < listen) {
    pose.ears = 1
    pose.crouch = 0.25
    pose.headRoll = 0.35 * Math.sin(w * 2.2) // the side to side tilt
    pose.headPitch = 0.5
    pose.tailSway = 0
    body.act = 'listen'
  } else if (w < listen + leap) {
    const k = (w - listen) / leap
    const reach = 1.6 + 0.8 * (which ? 0.5 : 1)
    body.x = lx + hx * reach * k; body.z = lz + hz * reach * k
    body.y = world.ground(body.x, body.z) + 4 * 0.6 * k * (1 - k)
    pose.pounce = Math.sin(k * Math.PI * 0.5 + 0.2)
    body.pitch = -1.4 * k * k // nose over into the dive
    pose.ears = 1
    pose.tailLift = 0.6
    body.act = 'leap'
    return
  } else if (w < listen + leap + buried) {
    const reach = 1.6 + 0.8 * (which ? 0.5 : 1)
    body.x = lx + hx * reach; body.z = lz + hz * reach
    body.y = world.ground(body.x, body.z) + 0.05 // the head is in the snow, the body is not
    body.pitch = -1.2
    pose.pounce = 1
    pose.tailLift = 0.9
    pose.tailSway = 0.8 * Math.sin(t * 10) // tail waving above the snow
    body.act = 'leap'
    return
  } else {
    const reach = 1.6 + 0.8 * (which ? 0.5 : 1)
    body.x = lx + hx * reach; body.z = lz + hz * reach
    const k = w - listen - leap - buried
    // The shake: a full-body shiver, then a look round, pleased with itself.
    pose.headRoll = k < 1 ? 0.5 * Math.sin(k * 30) * (1 - k) : 0
    pose.headYaw = k >= 1 ? 0.6 * Math.sin(k * 0.8) : 0
    pose.tailSway = k < 1 ? 0.9 * Math.sin(k * 26) : 0.3 * Math.sin(t)
    body.act = 'shake'
  }
  body.y = world.ground(body.x, body.z)
}
