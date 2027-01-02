/** Five Emberlings shuffle toward the lava lip, bask, then walk back to the dust. */
import { hash2 } from '../../terrain/noise'
import { legOn, turnOnSpot, type CreaturePlan, type LegSpec, type SpeciesSpec } from '../plan'
import { creaturePose, type CreatureGround, type CreaturePose } from '../pose'
import { onBank, type GlassBank } from './glassBank'
import type { EmberlingLook } from './models/types'

const leg = { hipX: -.02, hipY: .40, upper: .13, lower: .19, cannon: .14, ankle: .03, footX: 0, fore: false }
export const EMBERLING_LEGS: readonly LegSpec[] = [{ ...leg, hipZ: .055, footZ: .06 }, { ...leg, hipZ: -.055, footZ: -.06 }]

/** Hip height standing, and with the body settled onto folded legs (the part contract's curl). */
export const EMBERLING_HIP = .40
export const EMBERLING_CURLED_HIP = .115

export const EMBERLING: SpeciesSpec = {
  legs: EMBERLING_LEGS,
  radius: .2,
  // A strutting walk, one foot always down; the run is a ground bird's, long low strides.
  walk: { phases: [0, .5], duty: .62, stride: .36, speed: .72, lift: .075, bob: .007, bobRate: 2, rock: 0, ramp: .5 },
  fast: { phases: [0, .5], duty: .4, stride: .64, speed: 2.1, lift: .1, bob: .013, bobRate: 2, rock: 0, ramp: .4 },
  turnRadius: .35,
  hurryOver: 9,
  // It balances between its chest and the root of its tail.
  trunk: { fore: .15, aft: -.2 },
}

/** Who is who in the pack, leader first. The last is the smallest, and always a few steps late. */
export const EMBERLING_PACK = [
  { scale: 1, lag: 0, side: 0, warm: 3.55, turn: .22 },
  { scale: .94, lag: .9, side: .82, warm: 3.04, turn: -1.02 },
  // Far enough out that its tail clears the leader's breast as it turns on the spot (#1303).
  { scale: .9, lag: 1.8, side: -.74, warm: 3.49, turn: -.18 },
  { scale: .97, lag: 2.7, side: 2.02, warm: 3.58, turn: -.25 },
  // Looks at something else, notices everyone has gone, and runs to catch up. Late, never worried.
  { scale: .78, lag: 5.2, side: -2.09, warm: 2.98, turn: .42, hurry: 1.5 },
] as const
export const EMBERLING_LATE = EMBERLING_PACK.length - 1

/** Separate lanes allow the last bird to amble in after the others without passing through them. */
export function planEmberlings(bank: GlassBank, seed: number): CreaturePlan {
  const stops = (['graze','look','rest','look'] as const).map((activity,i) =>
    ({ ...onBank(bank,i%2 ? 3.55 : .85,0), activity }))
  const members = EMBERLING_PACK.map((bird,i) => {
    const spec = { ...bird, species: EMBERLING }, gait = EMBERLING.walk
    // Work back from the five basking spots. A bend in the final two
    // strides lets the second bird face the leader with both feet planted.
    const length = 2.7, n = 19, ds = length/(n-1)
    const arc = Array.from({length:n},(_,k) => {
      const a = bird.turn*Math.max(0,1-(n-1-k)*ds/.78)**2
      return { ...onBank(bank,bird.warm,bird.side), hx:bank.hx*Math.cos(a)-bank.hz*Math.sin(a),
        hz:bank.hz*Math.cos(a)+bank.hx*Math.sin(a) }
    })
    for (let k=n-2;k>=0;k--) {
      const p = arc[k], next = arc[k+1], dx = next.hx+p.hx, dz = next.hz+p.hz
      const step = ds/Math.hypot(dx,dz)
      p.x = next.x-dx*step
      p.z = next.z-dz*step
    }
    const legs = stops.map((_,j) => {
      const sign = j%2 ? -1 : 1, line = j%2 ? arc.slice().reverse() : arc
      const path = { n,ds,length,x:Float64Array.from(line,p=>p.x),z:Float64Array.from(line,p=>p.z),
        hx:Float64Array.from(line,p=>sign*p.hx),hz:Float64Array.from(line,p=>sign*p.hz),u:new Float64Array(n) }
      const step = legOn(path,gait,spec.scale,gait.speed,(j+1)%stops.length)
      const { x,z } = line[0], hx = path.hx[0], hz = path.hz[0]
      const turn = turnOnSpot(spec,x,z,-hx,-hz,hx,hz,j)!
      turn.start = 24*j+bird.lag
      step.turn = turn
      step.start = turn.start+turn.pre+turn.move+turn.post
      return step
    })
    return { x:arc[0].x, z:arc[0].z, spec, legs, hx:-bank.hx, hz:-bank.hz, seed:hash2(i,61,seed) }
  })
  return { groups:[{ id:0,members,stops,cycle:96,phase:bank.phase }] }
}

const mod = (x: number, d: number) => ((x % d) + d) % d
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x
const ease = (t: number) => { const k = clamp01(t); return k * k * (3 - 2 * k) }
const unit = (a: number, b: number, seed: number) => hash2(a, b, seed) / 4294967296

/** The swing at which a foot is `share` of the way to hanging free. The rig reads the droop of a toe from the swing. */
export const swingFor = (share: number) => Math.asin(clamp01(share)) / Math.PI

export interface EmberlingFrame {
  look: EmberlingLook
  /** 0 to 1 asleep, dust bathing, or in the air on a hop. For tests and the field. */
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

/** The pack's shared head tilts and its hops in one round. Whole numbers, or the last is cut short as the round starts over. */
const TILTS = 18, HOPS = 13
const TAU = Math.PI * 2


export function emberlingPose(plan: CreaturePlan, index: number, t: number, ground: CreatureGround,
  pose: CreaturePose, frame: EmberlingFrame): void {
  const group = plan.groups[0], member = group.members[index], scale = member.spec.scale
  const look = frame.look, safe = t, clock = mod(t+group.phase, group.cycle)
  creaturePose(plan,0,index,t,ground,pose)
  const napping = pose.rest > 0 ? ease(Math.min(pose.since-1,pose.until-1.5)/2.4) : 0
  const pace = clamp01(pose.speed / (EMBERLING.fast.speed * scale))
  // What it does standing fades in once it has stopped and is gone before it steps off. What goes with its steps
  // comes and goes with its speed: a round on the spot has footfalls but gets nowhere, so no bob belongs to it (#1148).
  const standing = pose.moving ? 0 : ease(Math.min(pose.since, pose.until) / .35)
  const going = ease(pace / .17)
  const own = (member.seed >>> 0) % 628 / 100
  const lookout = pose.look, bathing = pose.graze

  // Walking: hold the head still in the world, then thrust it to the next hold, once a step.
  // At a run the bob goes and the neck reaches out.
  const step = mod(2 * pose.stride + .2, 1)
  const hold = step < .68 ? .5 - step / .68 : -.5 + ease((step - .68) / .32)
  const bobbing = going * (1 - ease((pace - .45) / .4))
  look.pace = pace
  look.thrust = .1 * scale * hold * bobbing
  look.neck = .45 + .3 * pace
  look.headPitch = .05 * pace
  look.headYaw = 0
  look.tilt = 0
  look.dip = 0
  look.jaw = 0
  // The tail swings against the legs, wider the faster it goes, and rides higher at a run.
  look.tailYaw = going * (.12 + .3 * pace) * Math.sin(TAU * pose.stride + Math.PI)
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


  // Shared tilt and a hop for a better look. Fade through the change of bearing.
  let hop = 0
  if (lookout > 0) {
    look.neck += (.95 - look.neck) * lookout
    look.crest = Math.max(look.crest, .35 * lookout)
    const seed = group.members[0].seed
    const facing = .72*Math.sin(.58*safe)
    const every = group.cycle / TILTS, beat = Math.floor(clock / every), into = clock - beat * every
    const tilting = unit(beat, 9, seed) < .72 ? ease(Math.min(into - .2, 2.6 - into) / .22) : 0
    const side = unit(beat, 13, seed) < .5 ? -1 : 1
    // Between tilts each scans a little on its own; for a tilt all five face the same way.
    look.headYaw += (facing * (.55 + .45 * tilting) + (1 - tilting) * .45 * Math.sin(safe * .6 + own) - look.headYaw) * lookout
    // All five hold the question for a beat, then try the other ear.
    const reverse = ease((into - 1.16) / .24)
    look.tilt = lookout * tilting * side * .61 * (1 - 2 * reverse)
    look.crest = Math.max(look.crest, lookout * tilting * .9)
    // One of them hops for a better view: a crouch, a spring, arms out, a soft landing.
    const apart = group.cycle / HOPS, turn = Math.floor(clock / apart), air = clock - turn * apart - 1.2
    // Judged as it was when the crouch began, so that no hop is broken off in the air.
    if (hash2(turn, 21, seed) % group.members.length === index && pose.since - air > 2.3 && pose.until + air > 3.6) {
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
    // The toes droop as the feet leave the ground and are level again as they land.
    const swing = swingFor(hop)
    for (const foot of pose.feet) { foot.y += rise; foot.lift = rise; foot.stance = 0; foot.swing = swing }
  }
  frame.nap = napping; frame.bath = bath; frame.hop = hop
}
