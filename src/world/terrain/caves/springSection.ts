/** Continuous cross sections of a stream-cut passage. Dimensions in metres.
 * Both the terrain cut and the rock mesher evaluate this same field. */
import { smoothstep } from '../noise'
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
  return { along, across, tilt, cover, width }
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
  // Keep the foot of the bank under the wetted width. The outer shelf
  // can retreat independently without exposing the edge of the ice.
  const toe = Math.max(2.27, edge - 0.48) + 0.42 * scour
  const foot = smoothstep(toe, toe + 0.88 + parting * 0.26, dist)
  const bench = smoothstep(toe + 0.25, toe + 1.16 + 1.52 * scour + 0.4 * parting, dist)
  const broken = 1 - section(rock.cover, s)
  // Broad spalls rest against a low shelf. Keep their summits wider
  // than the mesh spacing so one high vertex cannot form a spike.
  const block = noise3(s * 0.43, dt * 0.60, dip, c.seed + 77)
  const rubble = smoothstep(-0.38, 0.6, block) * (0.48 + broken * 0.86)
  const shelf = Math.max(0, 0.54 - 0.92 * scour + parting * 0.65 + rubble * (1.12 - scour * 0.72))
  return step + (foot * (1.64 + 0.26 * wash) + bench * shelf) * smoothstep(-4, 0, s)
}

/** Signed rock on the cavity side. Above the stream the thin outside
 * beds break away, while buried sections retain ribs and ledges. */
export function springCavity(
  c: CavernPlacement, s: number, dt: number, height: number, cavity: number, bedRise: number,
): number {
  if (cavity > 5 || height < -1 || height > c.chamberHeight + 4) return cavity
  const rock = c.springSurvey!
  const wall = smoothstep(2.15, 4.35, Math.abs(dt))
  const crown = smoothstep(3.75, 5.95, height)
  const lift = smoothstep(0.25, 1.35, height) * Math.max(wall, crown)
  if (lift > 0) {
    const lean = section(rock.tilt, s)
    const bed = height - rock.along * s - rock.across * dt
    const along = s * c.dirX - dt * c.dirZ, across = s * c.dirZ + dt * c.dirX
    const strike = along * 0.84 - across * 0.54 + bed * 0.18
    const cross = along * 0.54 + across * 0.84 - bed * 0.1
    const fault = noise3(strike * 0.27, cross * 0.24, bed * 0.15, c.seed + 89)
    const crack = Math.abs(noise3(cross * 0.54, strike * 0.36, bed * 0.22, c.seed + 57))
    const ledge = noise3(strike * 0.13, cross * 0.15, bed * 0.92, c.seed + 51)
    // The exposed rim weathers back to broad shoulders. Only sheltered
    // sections retain the thin, projecting edges between adjacent beds.
    const shelter = smoothstep(c.portal - 2, c.portal + 3, s)
    const step = smoothstep(-0.34, 0.32, ledge + 0.18 * fault)
    const pinch = 0.61 + 1.08 * fault + Math.tanh(dt) * lean * 0.56
    const intrusion = Math.max(0, pinch + shelter * (step * 0.82 - 0.76 * smoothstep(0, 0.32, crack)))
    cavity += lift * intrusion
    // Recess the bare hillside at the spring. Scour attacks the low
    // shoulder first, then the unsupported roof breaks back to a joint.
    // The cover survey applies from the portal upstream, so the alcove
    // must end before that section, including on very steep slopes.
    if (s < c.portal && s > -c.apron) {
      const weak = 1 - section(rock.cover, s)
      const reach = smoothstep(-c.apron, 0, s) * smoothstep(c.portal, c.portal * 0.29, s)
      const wallLoss = smoothstep(0.3, 2.1, height) * (1 - smoothstep(3, 6, height))
      const lowSide = -lean * dt / c.tunnelHalf
      const roofLoss = smoothstep(2.75, 5.6, height)
      const breakY = Math.abs(dt + 0.38 * c.tunnelHalf * lean + 1.7 * fault)
      const joint = smoothstep(c.tunnelHalf * 1.24, 0.6, breakY)
      const scour = wallLoss * (1.45 + 1.24 * lowSide + 1.1 * fault)
      const collapse = roofLoss * (0.78 + 2.75 * joint + 0.65 * lowSide + 0.85 * fault)
      cavity -= reach * (0.46 + 0.54 * weak) * Math.max(0, Math.min(4.2, scour + collapse))
    }
  }
  return smoothMax(cavity, bedRise - height, 0.24)
}
