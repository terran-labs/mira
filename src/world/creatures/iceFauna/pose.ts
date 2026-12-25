/**
 * Glacial cast (issue #863): the plan and the room clock turned into each animal's body and pose.
 *
 * Pure functions of the plan, the world and `t` (the shown room clock), so two players see the same
 * penguin on the same step. Trigonometry lives here, never in the plan.
 */
import { SEAL_THROW, type FoxPose, type PenguinPose, type SealPose, type WhalePose } from './models/types'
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
  headYaw: 0, headPitch: 0, headRoll: 0, blink: 0, bend: 0, strokePhase: 0, stroke: 0, arch: 0, hump: 0, humpPhase: 0,
  foreL: 0, foreR: 0, scratch: 0, yawn: 0,
})
export const newWhalePose = (): WhalePose => ({
  headYaw: 0, headPitch: 0, headRoll: 0, blink: 0, strokePhase: 0, stroke: 0, bend: 0, arch: 0, flipperL: 0, flipperR: 0,
  melon: 0, purse: 0, blowhole: 0,
})
export const newFoxPose = (): FoxPose => ({
  headYaw: 0, headPitch: 0, headRoll: 0, blink: 0, stride: 0, gait: 0, crouch: 0, pounce: 0, curl: 0,
  tailLift: 0, tailSway: 0, ears: 0, playBow: 0, snow: 0,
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

const spotA = { x: 0, z: 0 }, spotB = { x: 0, z: 0 }

/** Its spot in the huddle behind the brow at time t (a small shuffle about it). */
function huddleSpot(file: PenguinFile, m: number, t: number, out: { x: number; z: number }): number {
  const member = file.members[m]
  routeAt(file.up, file.up.length - member.back, at)
  const shuffle = 0.12 * Math.sin(t * 0.9 + member.phase)
  out.x = at.x - at.hz * (member.across + shuffle); out.z = at.z + at.hx * (member.across + shuffle)
  return yawOf(at.hx, at.hz)
}
/** Where it waits in line behind home before the file sets off (`behind` metres back along the way up). */
function queueSpot(file: PenguinFile, behind: number, out: { x: number; z: number }): number {
  routeAt(file.up, 0, at)
  out.x = at.x - at.hx * behind; out.z = at.z - at.hz * behind
  return yawOf(at.hx, at.hz)
}
/** Where it stops at the end of its slide: in its own lane, spaced back from the runout. */
function slideStop(file: PenguinFile, m: number, out: { x: number; z: number }): number {
  const member = file.members[m]
  routeAt(file.slide, Math.max(0, file.slide.length - member.gap * 0.6), at)
  out.x = at.x - at.hz * member.across * 0.6; out.z = at.z + at.hx * member.across * 0.6
  return yawOf(at.hx, at.hz)
}
/** Where it stands at home once the file is back, and where it potters while milling. */
function lineSpot(file: PenguinFile, m: number, out: { x: number; z: number }): number {
  routeAt(file.back, Math.max(0, file.back.length - file.members[m].gap), at)
  out.x = at.x; out.z = at.z
  return yawOf(at.hx, at.hz)
}
function millSpot(file: PenguinFile, m: number, t: number, out: { x: number; z: number }): void {
  const member = file.members[m]
  const r = 0.5 + 0.3 * Math.abs(member.across)
  const wa = t * 0.05 + member.phase
  out.x = file.home[0] + member.across * 0.9 + Math.cos(wa) * r
  out.z = file.home[1] + member.back * 1.2 + Math.sin(wa) * r
}
const turnTo = (a: number, b: number, k: number): number => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k

/** Fit the soles or bib to the bank in the bird's final heading. A sample
 * over open water must not tip the bird towards the bed of the lead. */
export function penguinBank(world: IceWorld, body: IceBody, pose: PenguinPose, weight = 1) {
  const { x, z, yaw } = body
  const floor = world.leads ? world.ice : -Infinity
  // Keep the four samples fixed as the bird turns on the spot.
  const dx = Math.max(floor, world.ground(x + .4, z)) - Math.max(floor, world.ground(x - .4, z))
  const dz = Math.max(floor, world.ground(x, z + .4)) - Math.max(floor, world.ground(x, z - .4))
  if (!dx && !dz) {
    pose.bankPitch = body.pitch = 0
    pose.bankRoll = body.roll = 0
    return
  }
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const along = c * dx - s * dz, across = s * dx + c * dz
  // The holder turns about Y, Z, X in that order.
  pose.bankPitch = body.pitch = weight * Math.atan2(along, .8)
  pose.bankRoll = body.roll = weight * Math.atan2(-across, Math.hypot(.8, along))
}

/**
 * One penguin of a file at time t.
 * The cycle: waddle up in file, huddle and dither at the brow, slide down in a cascade, waddle home,
 * mill about at home. Every change of phase starts where the last one left the bird.
 */
export function penguinAt(file: PenguinFile, m: number, world: IceWorld, t: number, body: IceBody, pose: PenguinPose): void {
  filePose(file, m, world, t, body, pose)
  penguinBank(world, body, pose)
}

function filePose(file: PenguinFile, m: number, world: IceWorld, t: number, body: IceBody, pose: PenguinPose): void {
  const member = file.members[m]
  const s = member.scale
  const u = wrap(t + file.offset, file.period)
  const walkUp = file.walkUp, dither = file.dither, cascade = file.cascade, walkBack = file.walkBack
  pose.blink = blinkAt(t, member.phase)
  pose.prone = 0; pose.gait = 0; pose.stride = 0; pose.flap = 0; pose.kick = 0; pose.kickPhase = 0
  pose.flipperSpread = 0.15; pose.display = 0; pose.bill = 0
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  const ground = (): void => { body.y = world.ground(body.x, body.z) }
  const step = .16 * s
  const walkingSpread = (stride: number) => .35 + .1 * Math.sin(stride * .5)
  const peeringSpread = () => .4 + .25 * Math.max(0, Math.sin(t * 1.3 + member.phase))
  const waddle = (route: typeof file.up, dist: number, act: string): void => {
    routeAt(route, dist, at)
    body.x = at.x; body.z = at.z; ground(); body.yaw = yawOf(at.hx, at.hz)
    pose.gait = 1
    pose.stride = dist / step
    pose.flipperSpread = walkingSpread(pose.stride)
    body.act = act
  }
  const go = u - walkUp - dither - member.follow
  const peer = (amount: number) => {
    // Bring first one eye, then the other, over the edge. Keep this
    // look until the bird itself tips, even if its neighbour has gone.
    const side = Math.sin(t * 1.17 + member.phase * 1.7) * amount
    pose.headYaw = .58 * side
    pose.headRoll = .47 * side
    pose.headPitch = (.35 + .15 * Math.sin(t * .6 + member.phase)) * amount
  }
  const dithering = (amount = 1): void => {
    body.yaw = huddleSpot(file, m, t, spotA) + 0.35 * Math.sin(t * 0.37 + member.phase)
    body.x = spotA.x; body.z = spotA.z; ground()
    peer(amount)
    // Keep the beat of the arriving step as it shortens to a shuffle.
    pose.stride = (u * PENGUIN_WALK - member.gap) / step
    pose.flipperSpread = (1 - amount) * walkingSpread(pose.stride) + amount * peeringSpread()
    pose.gait = 1 - amount + amount * .25 * Math.max(0, Math.sin(t * .8 + member.phase)) * ease(-go / .45)
    body.act = 'dither'
  }
  if (u < walkUp + dither) {
    // In file, the leader first; each stops at its own spot in the huddle behind the brow.
    const lead = u * PENGUIN_WALK - member.gap
    const huddleAt = file.up.length - member.back
    if (lead < huddleAt) {
      if (lead < 0) {
        // Still in line behind home, shuffling forward as the ones ahead set off.
        body.yaw = queueSpot(file, -lead, spotA)
        body.x = spotA.x; body.z = spotA.z; ground()
        pose.stride = lead / step
        pose.flipperSpread = walkingSpread(pose.stride)
        body.act = 'wait'
      } else waddle(file.up, lead, 'file')
      pose.gait = ease(u * PENGUIN_WALK / step)
      pose.flipperSpread = .15 + (pose.flipperSpread - .15) * pose.gait
      return
    }
    // The last step into the huddle: from the route onto its own spot.
    const k = ease((lead - huddleAt) / 1.2)
    routeAt(file.up, huddleAt, at)
    const ax = at.x, az = at.z, ay = yawOf(at.hx, at.hz)
    dithering(k)
    if (k < 1) {
      body.x = ax + (body.x - ax) * k; body.z = az + (body.z - az) * k; ground()
      body.yaw = turnTo(ay, body.yaw, k)
    }
    return
  }
  const v = u - walkUp - dither
  if (v < cascade) {
    if (go < 0) {
      // Still at the top, peering after the ones already sliding; soon it leans, tips and goes.
      dithering()
      return
    }
    // Belly down, flippers and feet pushing at first, then a glide that slows on the flat.
    const slideLen = file.slide.length
    const stopAt = Math.max(0, slideLen - member.gap * 0.6)
    const dist = Math.min(stopAt, PENGUIN_SLIDE * go * (1 - 0.25 * Math.min(1, go * PENGUIN_SLIDE / Math.max(1, slideLen))))
    const tip = ease(go / 0.6)
    const pop = ease((go - slideLen / (PENGUIN_SLIDE * 0.75)) / 1.2)
    routeAt(file.slide, dist, at)
    const lane = member.across * 0.6
    const sx = at.x - at.hz * lane, sz = at.z + at.hx * lane, sy = yawOf(at.hx, at.hz)
    // Over the first second it moves from its huddle spot into its lane.
    const into = ease(go / 1.0)
    // Choose the side of the turn once. Near a half turn a moving
    // starting heading could otherwise reverse it in a single frame.
    const hy = huddleSpot(file, m, t, spotA)
    body.x = spotA.x + (sx - spotA.x) * into; body.z = spotA.z + (sz - spotA.z) * into; ground()
    body.yaw = turnTo(hy + .35 * Math.sin((t - go) * .37 + member.phase), sy, into)
    pose.prone = tip * (1 - pop)
    const pushing = 1 - Math.min(1, dist / Math.max(1, stopAt))
    pose.kick = (file.slope ? 0.4 : 1) * pose.prone * pushing
    pose.kickPhase = t * 9 + member.phase
    pose.flap = pose.prone * 0.6 * pushing * Math.sin(t * 5 + member.phase)
    // Flippers held low along the flanks while sliding, out just enough to push.
    pose.flipperSpread = .45 * tip - .1 * pop + (1 - tip) * peeringSpread()
    peer(1 - tip)
    pose.headPitch -= .35 * pose.prone // head up while sliding
    body.act = pose.prone > 0.5 ? 'slide' : pop > 0.5 ? 'wait' : 'dither'
    return
  }
  const w = v - cascade
  if (w < walkBack) {
    // Each sets off from where its slide stopped, in file order, and they stop in line at home.
    // Until its turn it stands at its slide's end shaking off the snow; walking, it starts from that
    // spot and eases into the file over its first few metres, so nothing jumps.
    const lead = w * PENGUIN_WALK - member.gap
    const y0 = slideStop(file, m, spotA)
    routeAt(file.back, 0, at)
    const offX = spotA.x - at.x, offZ = spotA.z - at.z
    if (lead < 0) {
      body.x = spotA.x; body.z = spotA.z; ground()
      body.yaw = y0
      const shake = ease(Math.min(w, -lead / PENGUIN_WALK) / .25)
      pose.flipperSpread = .35 + shake * (.15 + .4 * Math.max(0, Math.sin(t * 7 + member.phase)))
      body.act = 'wait'
      return
    }
    const end = Math.max(0, file.back.length - member.gap)
    const dist = Math.min(lead, end)
    waddle(file.back, dist, 'file')
    const keep = 1 - ease(dist / 4)
    body.x += offX * keep; body.z += offZ * keep; ground()
    body.yaw = turnTo(body.yaw, y0, keep)
    const last = ease((end - dist) / step)
    pose.gait = ease(dist / step) * last
    pose.flipperSpread = .15 + (pose.flipperSpread - .15) * last
    if (lead >= end) body.act = 'wait'
    return
  }
  // Milling at home: small wanders round the spot, preening, the odd head-up call. It walks out of
  // its place in the line at the start and into its place in the queue for the next trip at the end.
  const x = w - walkBack
  const mill = file.mill
  millSpot(file, m, t, spotA)
  const out = ease(x / 5), back = ease((x - (mill - 6)) / 6)
  const ly = lineSpot(file, m, spotB)
  body.x = spotB.x + (spotA.x - spotB.x) * out; body.z = spotB.z + (spotA.z - spotB.z) * out
  let yaw = turnTo(ly, t * 0.05 + member.phase + Math.PI / 2, out)
  if (back > 0) {
    const qy = queueSpot(file, member.gap, spotB)
    body.x += (spotB.x - body.x) * back; body.z += (spotB.z - body.z) * back
    yaw = turnTo(yaw, qy, back)
  }
  ground()
  body.yaw = yaw
  pose.gait = (out > 0 && out < 1) || (back > 0 && back < 1) ? 1 : 0.3
  pose.stride = t * 2
  const preen = Math.max(0, Math.sin(t * 0.21 + member.phase)) * (1 - back)
  pose.headPitch = 0.6 * preen * preen
  pose.headYaw = 0.9 * Math.sin(t * 0.33 + member.phase) * preen
  const call = wrap(t + member.phase * 3, 47)
  pose.display = call < 3 ? Math.sin(call / 3 * Math.PI) * (1 - back) : 0
  pose.bill = pose.display * (0.5 + 0.5 * Math.sin(t * 9))
  // Neighbours bow to each other on the existing call. Only the caller opens its bill.
  const mate = m ^ 1
  if (file.members[mate] && out > 0 && back < 1) {
    const reply = wrap(t + file.members[mate].phase * 3, 47)
    const meet = Math.min(call, reply)
    if (meet < 3) {
      const face = ease(meet/.6) * ease((3-meet)/.6) * out * (1-back)
      // Use the same two spots through the turn. Crossing behind a partner cannot reverse it.
      millSpot(file,m,t-meet,spotA)
      millSpot(file,mate,t-meet,spotB)
      const towards = yawOf(spotB.x-spotA.x, spotB.z-spotA.z)
      const begin = yaw - .05*meet
      body.yaw += (turnTo(begin,towards,1)-yaw)*face
      pose.gait *= 1-face
      pose.headYaw *= 1-face
      const bow = Math.sin(Math.PI*clamp01((meet-1.9)/1.1))
      pose.headPitch += (1.06*bow - pose.headPitch)*face
      pose.flipperSpread += .28*face
    }
  }
  body.act = 'mill'
}

// The hitch between a seal's two spots: a pause to turn, four humps, a rest lying flat as if
// reconsidering the whole idea, four more, and the rest of its quarter minute to settle.
const HITCH_HUMPS = 8, HUMP_SECONDS = 1.1, HITCH_LEAD = 1.2, HITCH_REST = 2.4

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
  pose.stroke = 0; pose.strokePhase = 0; pose.bend = 0; pose.arch = 0; pose.hump = 0; pose.humpPhase = 0; pose.foreL = 0; pose.foreR = 0; pose.scratch = 0; pose.yawn = 0
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  body.roll = 0
  if (local < hitch) {
    // A galumph, a few metres in a quarter minute. The seal moves only while a hump throws its
    // chest forward and stands still while its hips gather, so nothing slides. Where it is in
    // the hitch is a function of the time alone: so many humps done, and how far into this one.
    const batch = HITCH_HUMPS / 2 * HUMP_SECONDS, restAt = HITCH_LEAD + batch, again = restAt + HITCH_REST
    let done = 0, turn = 0, humping = false, rest = -1
    if (local < HITCH_LEAD) done = 0
    else if (local < restAt) { const q = (local - HITCH_LEAD) / HUMP_SECONDS; done = Math.floor(q); turn = q - done; humping = true }
    else if (local < again) { done = HITCH_HUMPS / 2; rest = (local - restAt) / HITCH_REST }
    else if (local < again + batch) {
      const q = (local - again) / HUMP_SECONDS, n = Math.floor(q)
      done = HITCH_HUMPS / 2 + n; turn = q - n; humping = true
    } else done = HITCH_HUMPS
    const thrown = humping ? ease((turn - SEAL_THROW[0]) / (SEAL_THROW[1] - SEAL_THROW[0])) : 0
    const k = (done + thrown) / HITCH_HUMPS
    const dx = to[0] - from[0], dz = to[1] - from[1]
    body.x = from[0] + dx * k; body.z = from[1] + dz * k
    body.y = world.ground(body.x, body.z)
    // Turn through an angle. Mixing two nearly opposite directions
    // used to spin the nose through half a turn in a single frame.
    const settle = ease(Math.min(local, hitch - local) / 2)
    const resting = local < hitch / 2 ? hf : ht
    body.yaw = turnTo(yawOf(resting[0], resting[1]), yawOf(dx, dz), settle)
    body.pitch = 0
    if (humping) {
      // The second four are a little less convinced than the first.
      pose.hump = done < HITCH_HUMPS / 2 ? 1 : 0.85
      pose.humpPhase = turn * Math.PI * 2
      pose.bend = 0.1 * settle * Math.sin(turn * Math.PI * 2)
      // Lower the head before the pause and lift it again afterwards.
      const elapsed = local - (local < restAt ? HITCH_LEAD : again)
      pose.headPitch = -.15 * settle * ease(Math.min(elapsed, batch - elapsed) / .24)
    } else if (rest >= 0) {
      // Flat out, chin on the ice, eyes shut, breathing. Then one look to the side, and on.
      const lie = Math.sin(rest * Math.PI)
      pose.headPitch = 0.12 * lie
      pose.arch = 0.05 * lie * Math.max(0, Math.sin(rest * Math.PI * 4))
      pose.blink = Math.max(pose.blink, ease(rest / 0.2) * (1 - ease((rest - 0.5) / 0.15)))
      pose.headYaw = 0.45 * ease((rest - 0.6) / 0.15) * (1 - ease((rest - 0.85) / 0.15)) * (index % 2 ? 1 : -1)
    }
    body.act = 'hitch'
    return
  }
  body.x = to[0]; body.z = to[1]; body.y = world.ground(to[0], to[1])
  body.yaw = yawOf(ht[0], ht[1])
  body.pitch = 0
  // The lounging round, in fractions of what is left of the half round.
  const span = half - hitch, f = (local - hitch) / span
  const lying = ease(Math.min(local - hitch, half - local) / .45)
  pose.arch = .04 * Math.sin(t * .8 + index) * lying
  pose.bend = .12 * Math.sin(t * .05 + index) * lying
  body.act = 'lounge'
  if (f < 0.12) {
    const doze = ease(Math.min(local - hitch, (.12 - f) * span) / .35)
    pose.blink = Math.max(pose.blink, .85 * doze)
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
    const stretch = (f - 0.6) * span
    // The pause at full stretch lasts two and a half seconds even on a long lounging round.
    const rise = (0.18 * span - 2.5) / 2
    pose.arch = 0.9 * ease(stretch / rise) * ease((0.18 * span - stretch) / rise)
    body.act = 'arch'
  } else if (f < 0.88) {
    const k = (f - 0.78) / 0.1
    pose.yawn = Math.sin(clamp01(k) * Math.PI)
    pose.headPitch = -0.35 * pose.yawn
    body.act = 'yawn'
  }
}

/**
 * A fox of the pair at time t. The pair's cycle is its penguin file's: while the file waddles home
 * from its slide the foxes follow it at a walk, a polite distance behind, curious. The rest of the
 * cycle they trot a ring of stops; at a stop they listen with the head tilting side to side and
 * leap nose first into the snow and come up shaking it off, or play with each other (a play bow and
 * a chase round a little loop). At the last stop, by the end of the slide, they sit and watch the
 * penguins come down. Nothing is ever under the snow, and nothing is ever followed to be caught.
 */
export function foxAt(round: FoxRound, file: PenguinFile, which: 0 | 1, world: IceWorld, t: number, body: IceBody, pose: FoxPose): void {
  const lagT = which ? round.lag / FOX_TROT : 0
  const trailStart = file.walkUp + file.dither + file.cascade
  const v = wrap(t + file.offset - trailStart - lagT, file.period)
  const lastGap = file.members[file.members.length - 1].gap
  pose.blink = blinkAt(t, which * 2.1)
  pose.gait = 0; pose.crouch = 0; pose.pounce = 0; pose.curl = 0; pose.snow = 0; pose.playBow = 0; pose.ears = 0.3; pose.stride = 0
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  pose.tailLift = 0; pose.tailSway = 0.2 * Math.sin(t * 1.1 + which)
  body.roll = 0; body.pitch = 0
  const side = which ? 1.2 : -1.2
  // The two keep a fixed sideways spacing across the file's slide line, so neither ever jumps sideways
  // when the route turns a corner (an offset off the route's own heading snaps at every corner).
  const ox = -file.down[1] * side * 0.5, oz = file.down[0] * side * 0.5
  if (v < file.walkBack) {
    // Trailing the file home, at the last penguin's pace, ears forward.
    const raw = v * PENGUIN_WALK - lastGap - round.keep
    const dist = Math.max(0, raw)
    routeAt(file.back, dist, at)
    body.x = at.x + ox; body.z = at.z + oz
    body.y = world.ground(body.x, body.z)
    body.yaw = yawOf(at.hx, at.hz)
    body.pitch = 0.6 * slopePitch(world, body.x, body.z, at.hx, at.hz)
    const moving = raw > 0 ? 1 : 0
    pose.gait = 0.25 * moving
    pose.stride = dist / 0.4
    pose.ears = 0.9
    pose.crouch = 0.15
    pose.headPitch = 0.1
    pose.tailLift = 0.15
    body.act = 'trail'
    return
  }
  const w = v - file.walkBack
  const leg = round.trot + round.stay
  const legs = round.stops.length
  const i = Math.min(legs - 1, Math.floor(w / leg))
  const u = w - i * leg
  const sAt = round.stops[i]
  const sNext = i + 1 < legs ? round.stops[i + 1] : round.route.length
  if (u < round.trot) {
    const dist = sAt + (sNext - sAt) * (u / round.trot)
    routeAt(round.route, dist, at)
    body.x = at.x + ox; body.z = at.z + oz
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
  const s = u - round.trot
  body.yaw = yawOf(hx, hz)
  const lx = at.x + ox, lz = at.z + oz
  body.x = lx; body.z = lz
  if (i === legs - 1) {
    // By the end of the slide: sit and watch the slope, ears up, the tail curled round.
    // Facing up the slope, then turning to follow the file at the end of the stay.
    body.yaw = turnTo(yawOf(-file.down[0], -file.down[1]), yawOf(file.back.pts[3] - file.back.pts[0], file.back.pts[5] - file.back.pts[2]), ease((s - (round.stay - 1.5)) / 1.5))
    pose.crouch = 0.55
    pose.ears = 1
    pose.headPitch = -0.15
    pose.headRoll = 0.2 * Math.sin(t * 0.5 + which)
    pose.tailLift = -0.4
    body.act = 'rest'
    body.y = world.ground(body.x, body.z)
    return
  }
  if (i % 3 === 1) {
    // Play: a bow to the other fox, then a chase round a small loop, then back to its spot.
    const cx = at.x, cz = at.z
    const loop = (q: number, out: { x: number; z: number }): number => {
      const a = q * 1.6 + (which ? Math.PI : 0)
      out.x = cx + Math.cos(a) * 2.2; out.z = cz + Math.sin(a) * 2.2
      return -a - Math.PI / 2
    }
    if (s < 2) {
      body.yaw = turnTo(yawOf(hx, hz), yawOf(side * hz, -side * hx), ease(s / 0.6)) // turning to face each other
      pose.playBow = Math.sin(clamp01(s / 2) * Math.PI)
      pose.tailLift = 0.8 * pose.playBow
      pose.tailSway = 0.6 * Math.sin(t * 8)
      body.act = 'play'
    } else if (s < 7.5) {
      const k = Math.min(ease((s - 2) / 0.8), ease((7.5 - s) / 0.8))
      const y = loop(s - 2, spotA)
      body.x = lx + (spotA.x - lx) * k; body.z = lz + (spotA.z - lz) * k
      body.yaw = turnTo(yawOf(hx, hz), y, k)
      pose.gait = k > 0.2 ? 1 : 0.4
      pose.stride = (s - 2) * 6
      pose.tailLift = 0.4
      body.act = 'play'
    } else {
      pose.crouch = 0.5 * ease((s - 7.5) / 1)
      pose.ears = 0.5
      pose.curl = ease((s-8)/1.4) * ease((round.stay-s)/1.4)
      body.act = 'rest'
    }
    body.y = world.ground(body.x, body.z)
    return
  }
  // Listen, then the leap: up and over in a high arc, nose first into the snow, a moment buried, out and shake.
  const listen = 3.2, leap = 1.0, buried = 0.9
  const reach = which ? 2.0 : 2.4
  // Back to its own spot beside the stop by the end of the stay, so the next leg starts where it stands.
  const home = ease((s - (round.stay - 1.5)) / 1.5)
  if (s < listen) {
    pose.ears = 1
    pose.crouch = 0.25
    pose.headRoll = 0.35 * Math.sin(s * 2.2) // the side to side tilt
    pose.headPitch = 0.5
    pose.tailSway = 0
    body.act = 'listen'
  } else if (s < listen + leap) {
    const k = (s - listen) / leap
    body.x = lx + hx * reach * k; body.z = lz + hz * reach * k
    body.y = world.ground(body.x, body.z) + 2.4 * k * (1 - k)
    pose.pounce = Math.sin(k * Math.PI * 0.5 + 0.2)
    body.pitch = -1.4 * k * k // nose over into the dive
    pose.ears = 1
    pose.tailLift = 0.6
    body.act = 'leap'
    return
  } else if (s < listen + leap + buried) {
    body.x = lx + hx * reach; body.z = lz + hz * reach
    body.y = world.ground(body.x, body.z) + 0.05 // the head is in the snow, the body is not
    body.pitch = -1.2
    pose.pounce = 1
    pose.snow = 1
    pose.tailLift = 0.9
    pose.tailSway = 0.8 * Math.sin(t * 10) // tail waving above the snow
    body.act = 'leap'
    return
  } else {
    const back = reach * (1 - home)
    body.x = lx + hx * back; body.z = lz + hz * back
    const k = s - listen - leap - buried
    // The shake: a full-body shiver, then a look round, pleased with itself.
    pose.snow = 1-ease((k-.23)/.72)
    pose.headRoll = k < 1 ? 0.5 * Math.sin(k * 30) * (1 - k) : 0
    pose.headYaw = k >= 1 ? 0.6 * Math.sin(k * 0.8) : 0
    pose.tailSway = k < 1 ? 0.9 * Math.sin(k * 26) : 0.3 * Math.sin(t)
    pose.gait = home > 0 && home < 1 ? 0.3 : 0
    pose.stride = back / 0.4
    body.act = 'shake'
  }
  body.y = world.ground(body.x, body.z)
}
