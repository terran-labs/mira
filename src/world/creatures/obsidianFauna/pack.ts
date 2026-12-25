/**
 * The Emberling pack (issue #863): what five small feathered bipeds do with their day.
 *
 * Everything here is a pure function of the world's plan and the room clock, so every player
 * and every late joiner sees the same animal doing the same thing. Nothing a player does is an
 * input except where an Emberling looks (`gaze`), and nothing in it is fear: the pack has no
 * fast reaction to anything.
 *
 * The round is the ground animals' own (plan.ts): the pack walks in file between seeded stops
 * and the smallest sets off late and runs to catch up. What it does at a stop:
 *
 *   look   stands tall like a row of periscopes; every few seconds all five tilt their heads
 *          the same way at the same moment, at a parked vehicle if there is one and otherwise
 *          at the same patch of nothing; one of them hops for a better view
 *   graze  a dust bath, which among ground birds is catching: one settles and shuffles, then
 *          the next, until the whole pack is at it, with a nose to the ground between bouts
 *   rest   the leader curls up and the others walk over and curl up round it, noses in, tails
 *          over noses; they walk back to their own places before the pack moves on
 *
 * Taken from real animals (researched for this issue): a walking bird holds its head still in
 * the world while its body moves under it and then thrusts it forward to the next hold, in time
 * with its steps, and at a run the bob stops and the neck stretches out; a running biped's tail
 * swings from side to side in step with its legs to balance them; dust bathing is a fixed
 * sequence that spreads through a group.
 */
import { planCreatures, type CreatureGroup, type CreaturePlan, type CreatureWorld } from '../plan'
import { creaturePose, pathSeat, type CreatureGround, type CreaturePose, type CreatureSeat } from '../pose'
import { planTrip, visitPose, type CreatureVisit } from '../visit'
import { hash2, subSeed } from '../../terrain/noise'
import type { EmberlingLook } from './models/types'
import { EMBERLING, EMBERLING_CURLED_HIP, EMBERLING_HIP, EMBERLING_LATE, emberlingPack } from './species'

export interface EmberlingNap {
  /** When on the group's own clock it sets off for the pile. */
  at: number
  /** The walk over, the nap and the walk back, with `start` 0. */
  trip: CreatureVisit
}

export interface EmberlingPackPlan {
  plan: CreaturePlan
  /** Per member, the naps it takes in the pile, one per rest stop it could reach. */
  naps: EmberlingNap[][]
  seed: number
}

/** How far from the leader the others curl up, metres at unit scale, and the seconds either side of sleep. */
export const PILE_RING = .46
const SETTLE = 2.4
const mod = (x: number, d: number) => ((x % d) + d) % d
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x
const ease = (t: number) => { const k = clamp01(t); return k * k * (3 - 2 * k) }
const unit = (a: number, b: number, seed: number) => hash2(a, b, seed) / 4294967296
const D = .7071067811865476
// Where each follower lies round the leader, in the leader's frame (forward, right).
const PILE = [[0, 0], [D, D], [D, -D], [-D, D], [-D, -D]]

export function planEmberlings(world: CreatureWorld, home: { x: number; z: number; radius?: number }): EmberlingPackPlan {
  const plan = planCreatures(world, [emberlingPack(home)])
  const group = plan.groups[0], seed = subSeed(world.seed, 0xe3be)
  const naps: EmberlingNap[][] = group.members.map(() => [])
  const leader = group.members[0]
  const seat: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0 }, centre: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0 }
  for (let i = 0; i < leader.legs.length; i++) {
    if (group.stops[leader.legs[i].to].activity !== 'rest') continue
    pathSeat(leader.legs[i].path, true, centre)
    for (let m = 1; m < group.members.length; m++) {
      const member = group.members[m], leg = member.legs[i], next = member.legs[(i + 1) % member.legs.length]
      const arrive = leg.start + leg.pre + leg.move + leg.post
      const leave = next.turn ? next.turn.start : next.start
      // The leader is asleep before anyone joins it, and everyone is back on their feet in
      // their own places well before the first of them has to step off.
      const at = arrive + 2.5 + .7 * m
      const spare = mod(leave - at, group.cycle) - 2
      pathSeat(leg.path, true, seat)
      const reach = PILE_RING * (leader.spec.scale + member.spec.scale) * .5
      const tx = centre.x + (PILE[m][0] * centre.hx - PILE[m][1] * centre.hz) * reach
      const tz = centre.z + (PILE[m][0] * centre.hz + PILE[m][1] * centre.hx) * reach
      const trip = planTrip(group, m, seat, 0, tx, tz, spare, 2 * SETTLE + 3, spare, false)
      if (trip) naps[m].push({ at: mod(at, group.cycle), trip })
    }
  }
  return { plan, naps, seed }
}

/** What the behaviour adds to an Emberling beyond its body and feet. */
export interface EmberlingFrame {
  look: EmberlingLook
  /** 0 to 1 asleep in the pile, dust bathing, or in the air on a hop. For tests and the field. */
  nap: number
  bath: number
  hop: number
}

export function newEmberlingFrame(): EmberlingFrame {
  return {
    look: {
      pace: 0, headYaw: 0, headPitch: 0, tilt: 0, neck: .45, thrust: 0, dip: 0, crest: 0, tailYaw: 0, tailPitch: 0,
      tailWrap: 0, curl: 0, fluff: 0, arms: 0, armFlap: 0, jaw: 0, sleep: 0,
    },
    nap: 0, bath: 0, hop: 0,
  }
}

/** Seconds between the pack's shared head tilts, and between one member's hops. */
const TILT_EVERY = 5.2, HOP_EVERY = 7.3
const TAU = Math.PI * 2

/**
 * Fill `pose` and `frame` for member `index` at room time `t`. `gaze`, when given, is a point
 * in the world worth looking at (a parked vehicle, a patient visitor): the pack turns its heads
 * to it. `visit` is a walk over to a patient visitor and back (visit.ts), on the room clock;
 * outside its span it is ignored. The trunk is lowered for a curl or a bath and lifted for a hop here; pass the pose
 * straight to the rig.
 */
export function emberlingPose(pack: EmberlingPackPlan, index: number, t: number, ground: CreatureGround,
  pose: CreaturePose, frame: EmberlingFrame, gaze?: { x: number; z: number }, visit?: CreatureVisit): void {
  const group: CreatureGroup = pack.plan.groups[0], member = group.members[index], scale = member.spec.scale
  const look = frame.look, safe = Number.isFinite(t) ? t : 0
  const clock = mod(safe + group.phase, group.cycle)

  // The pile nap: a walk off the round to the leader's side and back.
  let napping = 0, onTrip = false
  // A walk over to a patient visitor comes before everything else in the stop.
  const visiting = visit ? Math.max(0, visitPose(group, visit, safe, ground, pose)) : 0
  if (visit && safe >= visit.start && safe < visit.end) onTrip = true
  else for (const nap of pack.naps[index]) {
    const into = mod(clock - nap.at, group.cycle), trip = nap.trip
    if (into >= trip.end) continue
    visitPose(group, trip, into, ground, pose)
    pose.graze = 0
    onTrip = true
    const lying = into - (trip.out.pre + trip.out.move + trip.out.post)
    if (lying > 0 && lying < trip.hold) napping = ease(Math.min(lying, trip.hold - lying) / SETTLE)
    break
  }
  if (!onTrip) {
    creaturePose(pack.plan, 0, index, safe, ground, pose)
    // The leader, or anyone who could not reach the pile, sleeps where it stands.
    if (pose.rest > 0 && (index === 0 || !pack.naps[index].length)) napping = ease(Math.min(pose.since - 1, pose.until - 1.5) / SETTLE)
  }

  const standing = pose.moving ? 0 : 1
  const pace = clamp01(pose.speed / (EMBERLING.fast.speed * scale))
  const own = (member.seed >>> 0) % 628 / 100
  const lookout = onTrip ? 0 : pose.look, bathing = onTrip ? 0 : pose.graze

  // Walking: hold the head still in the world, then thrust it to the next hold, once a step.
  // At a run the bob goes and the neck reaches out.
  const step = mod(2 * pose.stride + .2, 1)
  const hold = step < .68 ? .5 - step / .68 : -.5 + ease((step - .68) / .32)
  const bobbing = (1 - standing) * (1 - ease((pace - .45) / .4))
  look.pace = pace
  look.thrust = .1 * scale * hold * bobbing
  look.neck = .45 + .3 * pace * (1 - standing)
  look.headPitch = .05 * pace
  look.headYaw = 0
  look.tilt = 0
  look.dip = 0
  look.jaw = 0
  // The tail swings against the legs, wider the faster it goes, and rides higher at a run.
  look.tailYaw = (1 - standing) * (.12 + .3 * pace) * Math.sin(TAU * pose.stride + Math.PI)
  look.tailPitch = .08 + .2 * pace + .05 * standing * Math.sin(safe * .9 + own)
  look.tailWrap = 0
  look.curl = 0
  look.fluff = 0
  look.arms = .25 * pace
  look.armFlap = 0
  look.sleep = 0
  // The late one runs with its crest up, pleased with itself.
  look.crest = index === EMBERLING_LATE ? ease((pace - .3) / .3) * .8 : .15 * pace

  // Standing idle between things: a slow look about, each on its own beat.
  const idle = standing * (1 - napping)
  look.headYaw += idle * .5 * Math.sin(safe * .43 + own)

  // Come to see a visitor: stood tall in the file, crest up, each head tilting on its own beat.
  if (visiting > 0) {
    look.neck += (.9 - look.neck) * visiting
    look.crest = Math.max(look.crest, .7 * visiting)
    if (gaze && Number.isFinite(gaze.x + gaze.z)) {
      const bx = gaze.x - pose.x, bz = gaze.z - pose.z
      const bearing = Math.atan2(bz * pose.hx - bx * pose.hz, bx * pose.hx + bz * pose.hz)
      look.headYaw = visiting * Math.max(-1.9, Math.min(1.9, bearing))
    }
    const beat = Math.sin(safe * .7 + own)
    look.tilt = standing * visiting * .5 * beat * beat * beat
    // A short chirp now and then while it stands looking, each on its own beat.
    const call = mod(safe + own * 1.9, 3.7)
    look.jaw = standing * visiting * ease(call / .08) * ease((.3 - call) / .12) * .6
  }

  // Lookout: periscopes, and the shared tilt.
  let hop = 0
  if (lookout > 0) {
    look.neck += (.95 - look.neck) * lookout
    look.crest = Math.max(look.crest, .35 * lookout)
    // Where the whole pack looks: the thing worth looking at, or the same seeded bearing.
    const scene = Math.floor(clock / (3 * TILT_EVERY))
    let bx: number, bz: number
    if (gaze && Number.isFinite(gaze.x + gaze.z)) { bx = gaze.x - pose.x; bz = gaze.z - pose.z }
    else {
      const a = TAU * unit(scene, 5, pack.seed)
      bx = group.stops[0].x + 30 * Math.cos(a) - pose.x; bz = group.stops[0].z + 30 * Math.sin(a) - pose.z
    }
    const bearing = Math.atan2(bz * pose.hx - bx * pose.hz, bx * pose.hx + bz * pose.hz)
    const facing = Math.max(-1.9, Math.min(1.9, bearing))
    const beat = Math.floor(clock / TILT_EVERY), into = clock - beat * TILT_EVERY
    const tilting = unit(beat, 9, pack.seed) < .72 ? ease(Math.min(into - .2, 2.6 - into) / .22) : 0
    const side = unit(beat, 13, pack.seed) < .5 ? -1 : 1
    // Between tilts each scans a little on its own; for a tilt all five face the same way.
    look.headYaw = lookout * (facing * (.55 + .45 * tilting) + (1 - tilting) * .45 * Math.sin(safe * .6 + own))
    // All five hold the question for a beat, then try the other ear.
    const reverse = ease((into - 1.16) / .24)
    look.tilt = lookout * tilting * side * .61 * (1 - 2 * reverse)
    look.crest = Math.max(look.crest, lookout * tilting * .9)
    // One of them hops for a better view: a crouch, a spring, arms out, a soft landing.
    const turn = Math.floor(clock / HOP_EVERY), air = clock - turn * HOP_EVERY - 1.2
    if (hash2(turn, 21, pack.seed) % group.members.length === index && pose.since > 2 && pose.until > 3) {
      if (air > -.3 && air < 0) pose.y -= .05 * scale * Math.sin(Math.PI * (air + .3) / .3) * lookout
      else if (air >= 0 && air < .5) hop = Math.sin(Math.PI * air / .5) * lookout
      look.arms = Math.max(look.arms, ease((air + .15) / .2) * ease((.6 - air) / .2) * lookout)
    }
  }

  // The dust bath spreads along the file: each settles a little after the one in front.
  let bath = 0
  if (bathing > 0 && !pose.moving) {
    const joined = ease((pose.since - 2 - 1.4 * index) / 1.5) * ease((pose.until - 1.5) / 1.5)
    const round = mod(safe + 1.7 * index, 6.4)
    // Each round: shuffle and flap in the dust, shake it through the feathers, then stand a
    // moment with a nose to the ground.
    const shuffle = ease(round / .5) * ease((3.6 - round) / .5)
    const peck = ease((round - 4.3) / .3) * ease((5.6 - round) / .3)
    bath = joined * shuffle
    look.fluff = joined * (.5 + .5 * shuffle)
    look.arms = Math.max(look.arms, bath * .62)
    // Flick one wing then the other, with one slow roll in the dust.
    const roll = Math.sin(Math.PI * clamp01((round - .64) / 2.24))
    look.armFlap = bath * Math.sin(TAU * (round - .5) / .94)
    look.tailYaw += bath * .32 * Math.sin(safe * 4.1 + own)
    look.neck += (.25 - look.neck) * bath
    look.dip = joined * peck * .95
    look.headPitch += joined * peck * .1 * Math.sin(safe * 9)
    pose.roll += bath * .46 * roll
  }

  // Asleep: a loaf with the tail over the nose.
  if (napping > 0) {
    look.curl = napping
    look.tailWrap = ease((napping - .35) / .65)
    look.sleep = ease((napping - .5) / .5)
    look.fluff = Math.max(look.fluff, .7 * napping)
    look.neck += (.1 - look.neck) * napping
    look.headYaw *= 1 - napping
    look.tilt *= 1 - napping
    look.crest *= 1 - napping
    look.tailYaw *= 1 - napping
    look.tailPitch *= 1 - napping
  }
  const curl = Math.max(napping, bath)
  pose.y -= (EMBERLING_HIP - EMBERLING_CURLED_HIP) * scale * curl
  if (hop > 0) {
    // A planned leap: body and both feet leave the ground together and come back to the same spot.
    const rise = .2 * scale * hop
    pose.y += rise
    for (const foot of pose.feet) { foot.y += rise; foot.lift = rise; foot.stance = 0; foot.swing = .5 }
  }
  frame.nap = napping; frame.bath = bath; frame.hop = hop
}
