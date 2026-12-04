import type { ArchitecturePlacement } from './architectureLayout'
import { launchRampProfile } from './launchRampProfile'
import { rng, smoothstep } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'

const STEP = 4
const ENTRY_BLEND = 16
const EXIT_BLEND = 20
const BRAKING_RUN = 48
const RUNOUT_MARGIN = 20
const MAX_RUNOUT_GRADE = 0.45
const MAX_RUNOUT_SHOULDER_GRADE = 0.65
const MAX_CATCH_GRADE = 0.65

interface Flight {
  height(along: number): number
  descent(along: number): number
}

function buggyFlights(site: ArchitecturePlacement, runwayEnd: number, gravity: number,
  height: (along: number, cross: number) => number): Flight[] {
  const deck = launchRampProfile((x, z) =>
    (height(z * site.scale, x * site.scale) - site.y) / site.scale, rng(site.seed))
  const lip = deck.samples[deck.samples.length - 1]
  const before = deck.samples[deck.samples.length - 2]
  const start = lip.z * site.scale + 0.9
  const launchHeight = site.y + lip.y * site.scale + 0.6
  // Rest starts near the painted road end measured 22 m/s with a 52 m approach
  // and 28.5 m/s with an 80 m approach. The deck tangent brackets launch pitch.
  const speed = Math.sqrt(12 * (runwayEnd - 12))
  const pitch = Math.atan((lip.y - before.y) / (lip.z - before.z) + 0.04)
  return [0.96, 1, 1.04].map(factor => {
    const vx = speed * factor
    const vy = vx * Math.tan(pitch)
    // Horizontal drag shortens the measured flight by about 5–8 m.
    const drag = 0.02
    const time = (along: number) => -Math.log1p(-Math.min(0.95, (along - start) * drag / vx)) / drag
    return {
      height(along) {
        const t = time(along)
        return launchHeight + vy * t - gravity * t * t / 2
      },
      descent(along) { return gravity * time(along) - vy },
    }
  })
}

/** Fit a dry downhill catch and a braking run into the surrounding terrain. */
export function fitFastRampLanding(
  site: ArchitecturePlacement,
  runwayEnd: number,
  firstStart: number,
  height: (along: number, cross: number) => number,
  clear: (along: number, pastPaint?: boolean) => boolean,
  dry: boolean,
  gravity: number,
) {
  const flights = buggyFlights(site, runwayEnd, gravity, height)
  const nominal = flights[1]
  let best: { start: number; end: number; profile: (along: number) => number; score: number } | undefined
  const side = [-ROAD_FLAT_HALF, 0, ROAD_FLAT_HALF]
  for (let catchAt = Math.max(64, firstStart + 28); catchAt <= 184; catchAt += STEP) {
    const ground = height(catchAt, 0)
    if (Math.abs(nominal.height(catchAt) - ground) > 5 || nominal.descent(catchAt) < 0) continue

    const start = catchAt - 28
    const end = catchAt + BRAKING_RUN
    if (start < firstStart || !clear(catchAt) || !clear(end)) continue
    // A driver who brakes late can leave the paint at speed. Keep a natural
    // escape beyond the feather, including both sides of the flat roadbed.
    let clearExit = true
    for (let a = end; a <= end + RUNOUT_MARGIN; a += STEP) {
      const center = height(a, 0)
      if (!clear(a, a > end) || side.some(c => {
        const y = height(a, c)
        return (!dry && y < 1.5) ||
          Math.abs(y - center) > ROAD_FLAT_HALF * MAX_RUNOUT_GRADE ||
          Math.abs(y - height(a - STEP, c)) > STEP * (c === 0 ? MAX_RUNOUT_GRADE : MAX_RUNOUT_SHOULDER_GRADE)
      })) {
        clearExit = false
        break
      }
    }
    if (!clearExit) continue
    for (const grade of [0.24, 0.36, 0.48, 0.60]) {
      const landingY = nominal.height(catchAt)
      const steepStart = catchAt - 8
      const roundAt = catchAt + 8
      const transition = 20
      const profile = (along: number) => {
        if (along < steepStart) {
          const t = Math.min(12, steepStart - along)
          return landingY + grade * (8 + t - t * t / 24)
        }
        const t = Math.min(transition, Math.max(0, along - roundAt))
        return landingY - grade * (Math.min(along, roundAt) - catchAt + t - t * t / (2 * transition))
      }
      let cost = 0
      let canGrade = true
      let previous = height(start, 0)
      for (let a = start; a <= end; a += STEP) {
        const blend = smoothstep(start, start + ENTRY_BLEND, a) * (1 - smoothstep(end - EXIT_BLEND, end, a))
        const y = profile(a)
        if (!clear(a) || (!dry && y < 1.5)) { canGrade = false; break }
        for (const c of side) {
          const natural = height(a, c)
          const cut = Math.abs(y - natural) * blend
          if ((!dry && natural < 1.5) || cut > 7) { canGrade = false; break }
          cost += cut
        }
        const natural = height(a, 0)
        const surface = natural + (y - natural) * blend
        const gradeLimit = a >= steepStart && a <= roundAt + transition ? MAX_CATCH_GRADE : MAX_RUNOUT_GRADE
        if (!canGrade || (a > start && Math.abs(surface - previous) > STEP * gradeLimit)) { canGrade = false; break }
        previous = surface
      }
      if (!canGrade) continue

      let worstImpact = 0
      for (const flight of flights) {
        let hit = false
        for (let a = 28; a <= catchAt + 16; a += STEP) {
          const blend = smoothstep(start, start + ENTRY_BLEND, a)
          const obstacle = Math.max(...side.map(c => {
            const natural = height(a, c)
            return natural + (profile(a) - natural) * blend
          }))
          if (obstacle < flight.height(a)) continue
          // Contact must be in the fully graded zone, with braking distance left.
          const groundGrade = (profile(a - 2) - profile(a + 2)) / 4
          const impact = (flight.descent(a) - groundGrade * 25) / Math.hypot(1, groundGrade)
          hit = a >= start + ENTRY_BLEND && a <= catchAt + 12 && impact <= 24
          worstImpact = Math.max(worstImpact, impact)
          break
        }
        if (!hit) { canGrade = false; break }
      }
      if (!canGrade) continue
      const score = 30 - cost / 16 - worstImpact
      if (!best || score > best.score) best = { start, end, profile, score }
    }
  }
  return best
}

export const FAST_RAMP_ENTRY_BLEND = ENTRY_BLEND
export const FAST_RAMP_EXIT_BLEND = EXIT_BLEND
