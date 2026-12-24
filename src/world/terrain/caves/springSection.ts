/** Continuous cross sections of a stream-cut passage. Dimensions in metres.
 * Both the terrain cut and the rock mesher evaluate this same field. */
import { hash2, smoothstep } from '../noise'
import { noise3, smoothMax } from './field'
import type { CavernPlacement } from './cavernShape'

export interface SpringSurvey {
  /** The natural roof closes downstream of the surveyed portal. */
  openApproach?: boolean
  /** Regional bedding in the longitudinal and transverse directions. */
  along: number
  across: number
  /** Cross-slope and strength of the exposed shoulders every two metres. */
  tilt: number[]
  cover: number[]
  width: number
  /** Drift of the joints across the channel with distance upstream. */
  skew: number
  /**
   * How readily this rock parts along vertical joints instead of its beds, 0 to 1. Bedded rock
   * opens as a low wide slot under a dipping bed; jointed rock opens as a tall leaning cleft.
   */
  jointing: number
  /** The bedding slot: reach to the left and right bank, roof height at the stream, and the roof's cross dip. */
  slotLeft: number
  slotRight: number
  slotHeight: number
  slotDip: number
  /** The master joint: where it crosses the stream, its half width at the bed, its top and its lean (0 top: none). */
  jointAt: number
  jointHalf: number
  jointTop: number
  jointLean: number
  /** A second, shorter joint on the other side, leaning the other way (0 top: none). */
  twinAt: number
  twinTop: number
}

/** Lateral reach of the stream's own valley on one side: where the ground first stands `rise` over the bed. */
function bankReach(hill: (s: number, t: number) => number, bed: number, side: number, rise: number): number {
  let reach = 0
  // Three sections in front of the source, where the stream has already cut its valley.
  for (const s of [-6, -3, 0]) {
    let d = 3.5
    while (d < 11 && hill(s, side * d) < bed + rise) d += 0.5
    reach += d / 3
  }
  return reach
}

/**
 * Measure the site a spring leaves the hill at (#819). Every number that shapes the mouth is read from
 * the ground around it: the valley the stream has cut in front sets how far the bedding slot reaches
 * on each bank, the rock standing over the source sets how tall a joint can open, the cross-slope sets
 * which way it leans. Only the rock's own character (how jointed, where the master joint crosses) is
 * drawn from the seed, and over its whole range, so two springs in one world are not siblings.
 * `character` is in 0 to 1.
 */
export function measureSpring(
  c: CavernPlacement, hill: (s: number, t: number) => number, width: number, granite: boolean, character: number,
): SpringSurvey {
  // Project the Sierra dip from alpineCliffs/bands into the watercourse.
  // Other beds follow the measured local gradient.
  const along = granite ? 0.081 * c.dirX - 0.04 * c.dirZ : Math.atan((hill(12, 0) - hill(4, 0)) / 8) * 0.14
  const across = granite ? -0.081 * c.dirZ - 0.04 * c.dirX : Math.sin(c.strataAngle ?? 0)
  const joint = (salt: number) => hash2(Math.floor(c.x / 9), Math.floor(c.z / 9), c.seed + salt) / 4294967296
  const gradient = (hill(6, 0) - hill(0, 0)) / 6
  const crossfall = Math.tanh((hill(4, 5) - hill(4, -5)) / 10)
  // `character` is this outcrop's place between bedded (0) and jointed (1) rock. The caller spreads it
  // across the springs of one world, so neighbouring mouths are cut in different rock. Steep faces part
  // along joints more readily, and granite is the more jointed rock.
  const jointing = Math.min(1, Math.max(0, character + (granite ? 0.08 : -0.04) + 0.14 * smoothstep(0.5, 1.8, gradient)))
  const bankLeft = bankReach(hill, c.y, -1, 2.6), bankRight = bankReach(hill, c.y, 1, 2.6)
  // A jointed mouth keeps to its cleft; a bedded one undercuts as far as the stream's valley is wide.
  // The bed gives out at a different joint on each bank, so the two reaches are drawn apart.
  const slotLeft = Math.min(9.5, Math.max(3.9, bankLeft * (1.15 - 0.62 * jointing) * (0.62 + 0.5 * joint(6))))
  const slotRight = Math.min(9.5, Math.max(3.9, bankRight * (1.15 - 0.62 * jointing) * (0.62 + 0.5 * joint(7))))
  const slotHeight = 4.6 + 1.7 * (1 - jointing) * joint(8)
  const slotDip = Math.max(-0.26, Math.min(0.26, across * 0.9 + 0.3 * (joint(9) - 0.5) + 0.14 * crossfall))
  const jointAt = (joint(1) - 0.5) * 1.5 * Math.min(slotLeft, slotRight) - 1.4 * crossfall
  const jointLean = Math.max(-0.42, Math.min(0.42, 0.84 * (joint(3) - 0.5) + 0.45 * crossfall))
  // A joint opens as tall as the rock is jointed. Where the hill over it is thinner than that it comes
  // out to the sky, and the spring leaves by a cleft that climbs the slope and pinches shut.
  const reachUp = 5.5 + 8 * jointing
  const jointTop = jointing > 0.3 && reachUp > slotHeight + 2 ? reachUp : 0
  const jointHalf = 1.5 + 2.3 * joint(2)
  const twin = jointTop > 0 && jointing > 0.62 && joint(10) > 0.4
  const twinAt = twin ? jointAt - Math.sign(jointAt || 1) * (2.6 + 2.4 * joint(11)) : 0
  const twinTop = twin ? slotHeight + (jointTop - slotHeight) * (0.4 + 0.3 * joint(12)) : 0
  const skew = (joint(0) - 0.5) * 0.3 - crossfall * 0.1
  const tilt: number[] = [], cover: number[] = []
  const reach = Math.max(slotLeft, slotRight)
  for (let s = 0; s <= c.length + c.chamberLong + 2; s += 2) {
    const a = hill(s, -reach), b = hill(s, reach)
    tilt.push(Math.tanh((b - a) / (2 * reach)))
    cover.push(smoothstep(0, 12, Math.min(a, b) - c.y - slotHeight - 1.5))
  }
  return {
    along, across, tilt, cover, width, skew, jointing,
    slotLeft, slotRight, slotHeight, slotDip, jointAt, jointHalf, jointTop, jointLean, twinAt, twinTop,
  }
}

/**
 * Size the placement's own bounds to the surveyed mouth, so the survey's cover probe, the meshed volume
 * and the terrain cut all reach as far as this particular opening does.
 */
export function fitSpringEnvelope(c: CavernPlacement): void {
  const rock = c.springSurvey
  if (!rock) return
  c.tunnelHalf = Math.max(rock.slotLeft, rock.slotRight, 5.4)
  c.tunnelHeight = Math.max(rock.slotHeight + 1.4, rock.jointTop, 6)
  c.chamberWide = c.tunnelHalf + 2.6
  c.chamberHeight = Math.max(c.tunnelHeight + 1.8, 7.8)
}

function section(samples: number[], s: number): number {
  const x = Math.max(0, Math.min(samples.length - 1, s * 0.5))
  const i = Math.min(samples.length - 2, Math.floor(x)), f = x - i
  return samples[i] + (samples[i + 1] - samples[i]) * f
}

/** Deflect the stream toward the low bank between successive joints. */
export function channelOffset(c: CavernPlacement, s: number): number {
  const rock = c.springSurvey
  if (!rock) return 0
  const fade = smoothstep(0, 5, s) * smoothstep(c.length, c.length - 6, s)
  return fade * (1.65 * noise3(c.x * 0.25, s * 0.14, c.z * 0.25, c.seed) - section(rock.tilt, s) * 0.82)
}

function wetHalf(c: CavernPlacement, s: number): number {
  const rock = c.springSurvey!
  const local = rock.width * (0.38 + 0.14 * noise3(s * 0.26, c.y, 0, c.seed + 67))
  return Math.min(2.4, Math.max(1.0, local)) + 2.7 * smoothstep(c.length - 6, c.length, s)
}

/** Low rock steps on the stream bed, rising to broken benches outside
 * the clear driving line. The fallen blocks are part of the solid field. */
export function springFloorRise(c: CavernPlacement, s: number, dt: number): number {
  const rock = c.springSurvey!
  const dist = Math.abs(dt)
  const dip = rock.along * s + rock.across * dt
  const parting = noise3(s * 0.26, dt * 0.34, dip, c.seed + 93)
  const step = 0.14 * smoothstep(-0.16, 0.19, parting + dip * 0.15)
  const edge = wetHalf(c, s) + parting * 0.4
  const side = Math.sign(dt)
  // Alternating scour pools cut back the outside bank while debris piles
  // up on the opposite bank. The driving line stays clear on either side.
  const flow = noise3(s * 0.17, rock.along, c.z * 0.1, c.seed + 153)
  const wash = noise3(s * 0.28, side * 2.4, dip, c.seed + 127)
  const scour = smoothstep(-0.56, 0.58, side * (flow + section(rock.tilt, s) * 0.35) + 0.65 * wash)
  // A tilted cell bridges toward the rising bank. Leave a full
  // sample beyond the tyres so the triangles stay out of the lane.
  const toe = Math.max(2.84, edge - 0.48) + 0.42 * scour
  const foot = smoothstep(toe, toe + 0.88 + parting * 0.26, dist)
  const bench = smoothstep(toe + 0.25, toe + 1.16 + 1.52 * scour + 0.4 * parting, dist)
  const broken = 1 - section(rock.cover, s)
  // Broad spalls rest against a low shelf. Keep their summits wider
  // than the mesh spacing so one high vertex cannot form a spike.
  const block = noise3(s * 0.43, dt * 0.60, dip, c.seed + 77)
  const rubble = smoothstep(-0.38, 0.6, block) * (0.48 + broken * 0.86)
  const shelf = Math.max(0, 0.54 - 0.92 * scour + parting * 0.65 + rubble * (1.12 - scour * 0.72))
  // Let the banks retreat to the edge of the source pool. Carrying
  // the shelves straight across the pool blocks the turn back out.
  const rim = Math.hypot((s - c.length) / c.chamberLong, dt / c.chamberWide)
  const margin = smoothstep(-4, 0, s) * smoothstep(0.72, 1.05, rim)
  return step + (foot * (1.64 + 0.26 * wash) + bench * shelf) * margin
}

/** Smooth minimum (a rounded union of two voids). */
function smoothMin(a: number, b: number, k: number): number {
  return -smoothMax(-a, -b, k)
}

/**
 * Everything about one vertical column of the mouth that does not change with height: the slot's two
 * banks and roof line, where each joint stands, and the bed. Compute once for a whole column.
 */
export function springSectionAt(c: CavernPlacement, s: number, t: number) {
  const rock = c.springSurvey!
  const lean = section(rock.tilt, s)
  const exposed = 1 - section(rock.cover, s)
  const parting = noise3(s * 0.19, t * 0.22, rock.across, c.seed + 89)
  const scallop = noise3(s * 0.54, t * 0.61, rock.along, c.seed + 51)
  // The bedding slot: the missing slab under one bed. Its banks are where the stream's valley ends,
  // and where the hill has weathered back it retreats a little further on the exposed side.
  const left = -t - rock.slotLeft - 0.8 * parting - exposed * (0.9 - lean)
  const right = t - rock.slotRight - 0.8 * parting - exposed * (0.9 + lean)
  const bank = smoothMax(left, right, 0.8)
  const dip = rock.across * t + rock.along * s
  // A frozen stream raises the driving surface to the water level.
  // The weathered vault must clear the tallest drive lane there too.
  const clearance = 4.36 + 0.84 * smoothstep(3.85, 2.35, Math.abs(t))
  const bed = rock.slotHeight + rock.slotDip * t + 0.4 * dip + 0.62 * parting + 0.28 * scallop
  // Each joint wanders a little along the stream and holds its lean.
  const at = rock.jointAt + rock.skew * s + 0.55 * parting
  const twin = rock.twinAt - rock.skew * s - 0.4 * scallop
  const end = Math.max(-s - c.apron, s - c.length)
  return { bank, bed, clearance, at, twin, parting, scallop, end, floor: springFloorRise(c, s, t) }
}

/**
 * How far the slot's roof is broken upward where the hill over it is only `cover` metres thick. A
 * roof that tapers to nothing where the hillside comes down to meet it leaves a paper lip, a hole
 * torn in a sheet. Rock that thin has fallen: the roof ends where it is still about a metre thick,
 * in a face with depth (#819).
 */
export function thinRoofLift(cover: number): number {
  return 3.2 * smoothstep(1.5, 0.45, cover)
}

/**
 * Distance to the air of the mouth at `height` over the bed: the union of the bedding slot, the master
 * joint and its twin where the rock has them, and the driving lane every spring keeps clear.
 */
export function springCut(
  c: CavernPlacement, section: ReturnType<typeof springSectionAt>, s: number, t: number, height: number, lift = 0,
): number {
  const rock = c.springSurvey!
  const rise = Math.max(0, height - 3.5)
  // The slot's banks lean in a little as they rise to the bed above.
  const slot = smoothMax(section.bank + rise * 0.12, height - section.bed - lift, 1.2)
  // Preserve a continuous driving line underneath whatever the rock does.
  const lane = smoothMax(Math.abs(t) - 3.34 + rise * 0.52, height - section.clearance - 0.18 * section.scallop, 0.9)
  let air = smoothMin(slot, lane, 0.8)
  if (rock.jointTop > 0) {
    // A joint is widest at the bed and pinches out at its top; it leans as it climbs.
    const top = rock.jointTop + 0.7 * section.parting
    const taper = 1 - 0.78 * smoothstep(rock.slotHeight - 1.5, top, height)
    const cleft = smoothMax(Math.abs(t - section.at - rock.jointLean * height) - rock.jointHalf * taper, height - top, 1)
    air = smoothMin(air, cleft, 0.9)
    if (rock.twinTop > 0) {
      const twinTop = rock.twinTop + 0.5 * section.scallop
      const pinch = 1 - 0.8 * smoothstep(rock.slotHeight - 1.5, twinTop, height)
      const second = smoothMax(Math.abs(t - section.twin + 0.7 * rock.jointLean * height) - 1.35 * pinch, height - twinTop, 0.9)
      air = smoothMin(air, second, 0.8)
    }
  }
  let distance = smoothMax(air, section.end, 1.6)
  if (Math.abs(distance) < 1.6) {
    const bed = height - s * rock.along - t * rock.across
    const rib = noise3(s * 0.39, t * 0.46, bed * 0.78, c.seed + 127)
    distance += 0.32 * rib * smoothstep(1.6, 0.5, Math.abs(distance))
  }
  // Continue the existing banks to daylight until the first deeply buried
  // section. Cut only above the bed and leave the survey and low banks alone.
  if (rock.openApproach && height > 3.5) {
    const trench = smoothMax(section.bank + rise * 0.12, Math.max(section.end, s - c.portal), 0.9)
    distance += Math.min(0, trench - distance) * smoothstep(3.5, 4.25, height)
  }
  return distance
}
