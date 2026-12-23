/** Continuous cross sections of a stream-cut passage. Dimensions in metres.
 * Both the terrain cut and the rock mesher evaluate this same field. */
import { hash2, smoothstep } from '../noise'
import { noise3, smoothMax } from './field'
import type { CavernPlacement } from './cavernShape'

export interface SpringSurvey {
  /** Regional bedding in the longitudinal and transverse directions. */
  along: number
  across: number
  /** Cross-slope and strength of the exposed shoulders every two metres. */
  tilt: number[]
  cover: number[]
  width: number
  /** Offset and drift of the joint across the channel, and how readily
   * the rock parts vertically instead of along the beds. */
  strike: number
  skew: number
  fracture: number
  /** Half span of the broken slab, bed tilt and depth of the fracture. */
  slab: number
  rake: number
  depth: number
}

export function measureSpring(
  c: CavernPlacement, hill: (s: number, t: number) => number, width: number, granite: boolean,
): SpringSurvey {
  // Project the Sierra dip from alpineCliffs/bands into the watercourse.
  // Other beds follow the measured local gradient.
  const along = granite ? 0.081 * c.dirX - 0.04 * c.dirZ : Math.atan((hill(12, 0) - hill(4, 0)) / 8) * 0.14
  const across = granite ? -0.081 * c.dirZ - 0.04 * c.dirX : Math.sin(c.strataAngle ?? 0)
  const tilt: number[] = [], cover: number[] = []
  for (let s = 0; s <= c.length + c.chamberLong + 2; s += 2) {
    const a = hill(s, -c.tunnelHalf), b = hill(s, c.tunnelHalf)
    tilt.push(Math.tanh((b - a) / (2 * c.tunnelHalf)))
    cover.push(smoothstep(0, 12, Math.min(a, b) - c.y - c.tunnelHeight))
  }
  const gradient = (hill(6, 0) - hill(0, 0)) / 6
  const crossfall = (tilt[1] + tilt[3]) / 2
  // Keep the joint coherent along the stream. Using a second noise
  // sample at each section pulled all three granite crowns to the centre.
  const joint = (salt: number) => hash2(Math.floor(c.x / 9), Math.floor(c.z / 9), c.seed + salt) / 4294967296
  const strike = (joint(1) - 0.5) * c.tunnelHalf - 1.2 * crossfall
  const skew = (joint(0) - 0.5) * 0.38 - crossfall * 0.12
  const rake = (joint(3) - 0.5) * 1.08 + 0.32 * crossfall
  const slab = 0.85 + 2.6 * joint(2) + 0.45 * Math.abs(crossfall)
  const depth = 0.62 + 0.38 * joint(4)
  const fracture = Math.min(1, (granite ? 0.68 : 0.02) + 0.16 * Math.abs(crossfall)
    + 0.16 * smoothstep(0.4, 4, gradient))
  return { along, across, tilt, cover, width, strike, skew, fracture, slab, rake, depth }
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

/** Two wall planes and the broken underside of a bed at one sample
 * along the stream. Compute the survey once for a whole vertical column. */
export function springSectionAt(c: CavernPlacement, s: number, t: number) {
  const rock = c.springSurvey!
  const lean = section(rock.tilt, s)
  const exposed = 1 - section(rock.cover, s)
  const strike = rock.strike + s * rock.skew
  const parting = noise3(s * 0.19, t * 0.22, rock.across, c.seed + 89)
  const scallop = noise3(s * 0.54, t * 0.61, rock.along, c.seed + 51)
  const breakAt = strike + 0.78 * parting - 0.96 * lean
  // The bed spans the missing slab between two separate fracture
  // planes. Their dips need not match. The remaining shelf dips too,
  // so the highest point can be on either bank, away from the water.
  const split = rock.fracture * (0.72 + 0.28 * exposed)
  const offset = t - breakAt
  const slab = rock.slab + parting * 0.54 + lean * 0.3
  const left = (-offset - slab) * (1.85 + rock.rake - 0.35 * lean)
  const right = (offset - slab) * (1.65 - rock.rake + 0.42 * lean)
  const joint = smoothMax(0, smoothMax(left, right, 1), 1.45)
  const dip = rock.across * t + rock.along * s
  const bed = 5.13 + 0.57 * dip + 0.82 * parting + 0.32 * scallop
  const relief = rock.depth * (1.18 + 4.35 * split + exposed * 0.64)
  const notch = smoothMax(0, relief + rock.rake * offset - joint, 1.05)
  // A frozen stream raises the driving surface to the water level.
  // The weathered vault must clear the tallest drive lane there too.
  const clearance = 4.36 + 0.84 * smoothstep(3.85, 2.35, Math.abs(t))
  const roof = smoothMax(clearance + 0.18 * scallop, bed + notch, 0.89)
  const retreat = exposed * (1.78 - 1.92 * split) - split * 1.35
  const drift = 0.56 * breakAt - lean * (0.52 + exposed)
  const side = smoothMax(t - drift, drift - t, 0.6)
  const span = c.tunnelHalf + retreat + 0.81 * parting + 0.25 * scallop
  const wall = smoothMax(side - span, Math.abs(t) - 10, 0.65)
  const end = Math.max(-s - c.apron, s - c.length)
  return { roof, wall, end, split, floor: springFloorRise(c, s, t) }
}

/** Distance to the air cut between those planes. The opening narrows
 * toward the upper joint. Preserve a continuous driving line underneath. */
export function springCut(
  c: CavernPlacement, section: ReturnType<typeof springSectionAt>, s: number, t: number, height: number,
): number {
  const { roof, wall, end, split } = section
  const rise = Math.max(0, height - 3.5)
  // Follow the joint higher up. Converging both sides towards the
  // driving lane would erase the broken slab and leave a pointed roof.
  const face = wall + rise * (0.13 + split * 0.04)
  const flank = Math.min(face, Math.abs(t) - 3.34 + rise * 0.52)
  let distance = smoothMax(smoothMax(flank, height - roof, 1.34), end, 1.6)
  if (Math.abs(distance) < 1.6) {
    const bed = height - s * c.springSurvey!.along - t * c.springSurvey!.across
    const rib = noise3(s * 0.39, t * 0.46, bed * 0.78, c.seed + 127)
    distance += 0.32 * rib * smoothstep(1.6, 0.5, Math.abs(distance))
  }
  return distance
}
