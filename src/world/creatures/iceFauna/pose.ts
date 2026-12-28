/**
 * Glacial cast (issue #863): the plan and the room clock turned into each animal's body and pose.
 *
 * Pure functions of the plan, the world and `t` (the shown room clock), so two players see the same
 * penguin on the same step. Trigonometry lives here, never in the plan.
 */
import { SEAL_THROW, type FoxPose, type PenguinPose, type SealPose, type WhalePose } from './models/types'
import {
  PENGUIN_SLIDE, PENGUIN_WALK, routeAt, type FoxRound, type IceWorld, type PenguinFile, type SealMember,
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

/** Each station is a distance along the same closed track. Sight along a
 * short chord so a bend takes several steps, even at the end of a route. */
function track(file: PenguinFile, s: number, out: { x: number; z: number }): number {
  const { up, slide, back } = file
  const loop = up.length + slide.length + back.length
  function sample(d: number) {
    const u = d < 0 ? d + loop : d >= loop ? d - loop : d
    if (u < up.length) routeAt(up, u, at)
    else if (u < up.length + slide.length) routeAt(slide, u - up.length, at)
    else routeAt(back, u - up.length - slide.length, at)
  }
  sample(s)
  out.x = at.x; out.z = at.z
  sample(s - .42)
  const x = at.x, z = at.z
  sample(s + .42)
  return yawOf(at.x - x, at.z - z)
}

/** A little room to preen on alternate sides of the home queue. */
function millSpot(file: PenguinFile, m: number, amount: number, out: { x: number; z: number }): number {
  const yaw = track(file, -file.members[m].gap, out)
  out.x += Math.sin(yaw) * file.members[m].across * amount
  out.z += Math.cos(yaw) * file.members[m].across * amount
  return yaw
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
  const waddle = (dist: number, gait: number) => {
    body.yaw = track(file, dist, body)
    ground()
    pose.gait = gait
    pose.stride = dist / step
    pose.flipperSpread = .15 + (walkingSpread(pose.stride) - .15) * gait
    body.act = gait > 0 ? 'file' : 'wait'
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
  const top = file.up.length, bottom = top + file.slide.length
  const v = u - walkUp - dither
  if (go < 0) {
    // They arrive in order and wait on their own marks. Each takes the
    // remaining steps only when the bird in front has cleared the brow.
    const walk = Math.min(top, u * PENGUIN_WALK)
    const advance = Math.max(0, member.gap + go * PENGUIN_WALK)
    const gait = advance > 0 ? ease(Math.min(advance, member.gap - advance) / step)
      : ease(Math.min(walk, top - walk) / step)
    waddle(walk - member.gap + advance, gait)
    const look = ease((walk - top + .65) / .65)
    if (look > 0) {
      peer(look)
      pose.flipperSpread += (peeringSpread() - pose.flipperSpread) * look
      if (!gait) body.act = 'dither'
    }
    return
  }
  if (v < cascade) {
    // Keep the same order on the runout. Each bird rises as it reaches
    // its own stop, rather than sliding in place until the last one lands.
    const stopAt = file.slide.length - member.gap
    const duration = stopAt / (PENGUIN_SLIDE * .75)
    const q = Math.min(1, go / duration)
    const dist = stopAt * q * (4 - q) / 3
    const tip = ease(go / .6), pop = ease((go - duration) / 1.2)
    body.yaw = track(file, top + dist, body)
    ground()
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
    const walk = Math.min(file.back.length, w * PENGUIN_WALK)
    const gait = ease(Math.min(walk, file.back.length - walk) / step)
    waddle(bottom + walk - member.gap, gait)
    pose.flipperSpread += .2 * (1 - ease(w / .35))
    return
  }
  const x = w - walkBack
  const out = ease(x / 2), back = ease((x - (file.mill - 2)) / 2)
  const aside = out * (1 - back)
  const yaw = millSpot(file, m, aside, body)
  ground()
  body.yaw = yaw
  pose.gait = Math.sin(Math.PI * aside) * .5
  pose.stride = Math.abs(member.across) * aside / step
  const preen = Math.max(0, Math.sin(t * 0.21 + member.phase)) * aside
  pose.headPitch = 0.6 * preen * preen
  pose.headYaw = 0.9 * Math.sin(t * 0.33 + member.phase) * preen
  const call = wrap(t + member.phase * 3, 47)
  pose.display = call < 3 ? Math.sin(call / 3 * Math.PI) * aside : 0
  pose.bill = pose.display * (0.5 + 0.5 * Math.sin(t * 9))
  // Neighbours bow to each other on the existing call. Only the caller opens its bill.
  const mate = m ^ 1
  if (file.members[mate] && out > 0 && back < 1) {
    const reply = wrap(t + file.members[mate].phase * 3, 47)
    if (call < 3 || reply < 3) {
      // Overlapping calls are one greeting. Starting the second must
      // not send either bird back to its starting heading in one frame.
      const facing = (u: number) => ease(u/.6) * ease((3-u)/.6)
      const face = Math.max(facing(call), facing(reply)) * out * (1-back)
      // Use the same two spots through the turn. Crossing behind a partner cannot reverse it.
      millSpot(file,m,1,spotA)
      millSpot(file,mate,1,spotB)
      const towards = yawOf(spotB.x-spotA.x, spotB.z-spotA.z)
      body.yaw = turnTo(yaw, towards, face)
      pose.gait *= 1-face
      pose.headYaw *= 1-face
      const nod = (u: number) => Math.sin(Math.PI*clamp01((u-1.9)/1.1))**2
      const bow = Math.max(nod(call), nod(reply))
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
      // It takes the weight up with the first hump of four and lets it down with the last. Lower the
      // head before the pause and lift it again afterwards.
      const elapsed = local - (local < restAt ? HITCH_LEAD : again)
      const heaves = ease(Math.min(elapsed, batch - elapsed) / .24)
      // The second four are a little less convinced than the first.
      pose.hump = (done < HITCH_HUMPS / 2 ? 1 : 0.85) * heaves
      pose.humpPhase = turn * Math.PI * 2
      pose.bend = 0.1 * settle * Math.sin(turn * Math.PI * 2)
      pose.headPitch = -.15 * settle * heaves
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
    pose.bend += (0.3 - pose.bend) * on
    pose.headYaw = 0.5 * on
    body.act = 'scratch'
  } else if (f < 0.78) {
    // The banana: head and tail up at once, held, let down.
    const stretch = (f - 0.6) * span
    // The pause at full stretch lasts two and a half seconds even on a long lounging round.
    const rise = (0.18 * span - 2.5) / 2
    pose.arch += (0.9 - pose.arch) * ease(stretch / rise) * ease((0.18 * span - stretch) / rise)
    body.act = 'arch'
  } else if (f < 0.88) {
    const k = (f - 0.78) / 0.1
    pose.yawn = Math.sin(clamp01(k) * Math.PI)
    pose.headPitch = -0.35 * pose.yawn
    body.act = 'yawn'
  }
}

/** How far a fox stands on its own nose above the snow it has dived into, metres. */
const DUG = .05
/** How long it takes to push itself out again and onto its feet, seconds. */
export const FOX_OUT = .55
/** How far a fox leaps on along its way, metres. It goes on from where it comes down. */
export const LEAP = 2.2
export const FOX_SIDE = .95
/** At which stops the pair plays. At the others it hunts, but for the last. */
export const plays = (stop: number) => stop % 3 === 1
/** All its ways have the same time. On a short one it stays at its stop longer rather than go slower than this, metres a second. */
const FOX_SLOWEST = 1
/** The chase, one lap: seconds, how many of them it takes to get up to speed, metres from the middle, and over how much of the lap it gets out there. */
export const WIDE = 2.2
const CHASE = 5.5, QUICKEN = .9, OUT = 2
/** How far round a fox is after `q` seconds, radians, and how far from the middle it is there when it began at `own`. */
const lapAt = (q: number): number => {
  const run = (q: number) => { const u = clamp01(q / QUICKEN); return QUICKEN * u ** 3 * (1 - u / 2) + Math.max(0, q - QUICKEN) }
  return 2 * Math.PI * (q < CHASE / 2 ? run(q) / (CHASE - QUICKEN) : 1 - run(CHASE - q) / (CHASE - QUICKEN))
}
const wideAt = (lap: number, own: number): number => {
  const u = clamp01(Math.min(lap, 2 * Math.PI - lap) / OUT)
  return own + (WIDE - own) * u ** 3 * (10 - 15 * u + 6 * u * u) // no kink in its turning where it meets the circle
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
  const trailStart = file.walkUp + file.dither + file.cascade
  const v = wrap(t + file.offset - trailStart, file.period)
  pose.blink = blinkAt(t, which * 2.1)
  pose.gait = 0; pose.crouch = 0; pose.pounce = 0; pose.curl = 0; pose.snow = 0; pose.playBow = 0; pose.ears = 0.3; pose.stride = 0
  pose.headYaw = 0; pose.headPitch = 0; pose.headRoll = 0
  pose.tailLift = 0; pose.tailSway = 0.2 * Math.sin(t * 1.1 + which)
  body.roll = 0; body.pitch = 0
  const side = which ? FOX_SIDE : -FOX_SIDE
  // The two keep a fixed sideways spacing across the file's slide line, so neither ever jumps sideways
  // when the route turns a corner (an offset off the route's own heading snaps at every corner).
  const ox = -file.down[1] * side, oz = file.down[0] * side
  if (v < file.walkBack) {
    // Trailing the file home, at the last penguin's pace, ears forward.
    const raw = file.back.length - round.keep - (file.walkBack - v) * PENGUIN_WALK
    const dist = Math.max(-round.lookout, raw)
    const trail = round.trail
    const walk = trail ? trail.length * (dist + round.lookout) / (file.back.length - round.keep + round.lookout) : dist
    routeAt(trail ?? file.back, Math.max(0, walk), at)
    const turn = trail ? ease(v) : ease((dist + round.lookout) / round.lookout)
    body.x = at.x + ox - file.down[0] * (trail ? 0 : Math.min(0, dist))
    body.z = at.z + oz - file.down[1] * (trail ? 0 : Math.min(0, dist))
    body.y = world.ground(body.x, body.z)
    const along = !trail && dist > .42 ? track(file, file.up.length + file.slide.length + dist, spotA) : yawOf(at.hx, at.hz)
    body.yaw = turnTo(yawOf(-file.down[0], -file.down[1]), along, turn)
    if (v > file.walkBack - 1) {
      routeAt(round.route, 0, at)
      body.yaw = turnTo(body.yaw, yawOf(at.hx, at.hz), ease(v + 1 - file.walkBack))
    }
    body.pitch = 0.6 * slopePitch(world, body.x, body.z, Math.cos(body.yaw), -Math.sin(body.yaw))
    const moving = raw > -round.lookout ? 1 : 0
    pose.gait = 0.25 * moving
    pose.stride = walk / 0.4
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
  let i = Math.min(legs - 1, Math.floor(w / leg))
  let u = w - i * leg
  let sNext = i + 1 < legs ? round.stops[i + 1] : round.route.length
  // A hunt has brought it a leap on its way already.
  const from = round.stops[i] + (i && !plays(i - 1) ? LEAP : 0), way = sNext - from
  const late = i ? Math.max(0, round.trot - way / FOX_SLOWEST) : 0
  if (u < late) { i--; u += leg; sNext = round.stops[i + 1] }
  if (u < round.trot) {
    const dist = from + way * ((u - late) / (round.trot - late))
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
  routeAt(round.route, sNext - .01, at)
  const incoming = yawOf(at.hx, at.hz)
  routeAt(round.route, sNext, at)
  const hx = at.hx, hz = at.hz
  const s = u - round.trot
  body.yaw = turnTo(incoming, yawOf(hx, hz), ease(s))
  const lx = at.x + ox, lz = at.z + oz
  body.x = lx; body.z = lz
  if (i === legs - 1) {
    // By the end of the slide: sit and watch the slope, ears up, the tail curled round.
    // Facing up the slope, then turning to follow the file at the end of the stay.
    body.yaw = turnTo(body.yaw, yawOf(-file.down[0], -file.down[1]), ease(s / 1.5))
    pose.crouch = 0.55
    pose.ears = 1
    pose.headPitch = -0.15
    pose.headRoll = 0.2 * Math.sin(t * 0.5 + which)
    pose.tailLift = -0.4
    body.act = 'rest'
    body.y = world.ground(body.x, body.z)
    return
  }
  if (plays(i)) {
    // Play: a bow to the other fox, then a chase of one lap round the middle, out from its own side and back to it.
    // They start and finish on their own sides, half a lap apart throughout, and each looks where it runs.
    const own = Math.hypot(ox, oz), side = Math.atan2(oz, ox), across = yawOf(-oz, ox)
    if (s < 2) {
      // Turning to face each other, and out of the bow the way it will run.
      body.yaw = turnTo(incoming, yawOf(-ox, -oz), ease(s))
      body.yaw = turnTo(body.yaw, across, ease((s - 1.2) / 0.8))
      pose.playBow = Math.sin(clamp01(s / 2) * Math.PI)
      pose.tailLift = 0.8 * pose.playBow
      pose.tailSway = 0.6 * Math.sin(t * 8)
      body.act = 'play'
    } else if (s < 2 + CHASE) {
      const lap = lapAt(s - 2), wide = wideAt(lap, own)
      const slope = (lap: number) => (wideAt(lap + .01, own) - wideAt(lap - .01, own)) / .02
      body.x = at.x + Math.cos(side + lap) * wide; body.z = at.z + Math.sin(side + lap) * wide
      body.yaw = across - lap + Math.atan2(slope(lap), wide)
      pose.gait = Math.min(s - 2, 2 + CHASE - s) > QUICKEN / 2 ? 1 : 0.5
      // Its feet cover the way it has run, .587 m a stride (models/fox.ts).
      for (let k = .5; k < 12; k++) pose.stride += Math.hypot(wideAt(lap * k / 12, own), slope(lap * k / 12)) * lap / 12 / .587
      pose.tailLift = 0.4
      body.act = 'play'
    } else {
      body.yaw = turnTo(across, yawOf(hx, hz), ease(s - 2 - CHASE))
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
  if (s < listen) {
    pose.ears = 1
    pose.crouch = 0.25
    pose.headRoll = 0.35 * Math.sin(s * 2.2) // the side to side tilt
    pose.headPitch = 0.5
    pose.tailSway = 0
    body.act = 'listen'
  } else if (s < listen + leap) {
    const k = (s - listen) / leap
    body.x = lx + hx * LEAP * k; body.z = lz + hz * LEAP * k
    body.y = world.ground(body.x, body.z) + 2.4 * k * (1 - k) + DUG * k
    pose.pounce = Math.sin(k * Math.PI * 0.5 + 0.2)
    body.pitch = -1.4 * k * k // nose over into the dive
    pose.ears = 1
    pose.tailLift = 0.6
    body.act = 'leap'
    return
  } else if (s < listen + leap + buried) {
    body.x = lx + hx * LEAP; body.z = lz + hz * LEAP
    body.y = world.ground(body.x, body.z) + DUG // the head is in the snow, the body is not
    body.pitch = -1.2
    pose.pounce = 1
    pose.snow = 1
    pose.tailLift = 0.9
    pose.tailSway = 0.8 * Math.sin(t * 10) // tail waving above the snow
    body.act = 'dig'
    return
  } else {
    body.x = lx + hx * LEAP; body.z = lz + hz * LEAP
    const k = s - listen - leap - buried
    // The shake: a full-body shiver, then a look round, pleased with itself.
    pose.snow = 1-ease((k-.23)/.72)
    pose.headRoll = k < 1 ? 0.5 * Math.sin(k * 30) * (1 - k) : 0
    const calm = ease((k - .8) / .6)
    pose.headYaw = 0.6 * Math.sin(k * 0.8) * calm
    pose.tailSway = 0.9 * Math.sin(k * 26) * (1 - calm) + 0.3 * Math.sin(t) * calm
    body.y = world.ground(body.x, body.z) + DUG * (1 - ease(k / FOX_OUT))
    body.act = 'shake'
    return
  }
  body.y = world.ground(body.x, body.z)
}
