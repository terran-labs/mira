import { wrapDelta } from '../../../shared/wrap'

/** The lip centre and horizontal unit heading, independent of how the ramp is built. */
export interface Launch {
  x: number
  z: number
  dirX: number
  dirZ: number
  width: number
}

export interface LaunchCorridor extends Launch {
  gap: number
  speed: number
  run: number
  /** Ground to grade for the minimum crossing, measured from the lip. */
  apron: number
  /** Full width through the last unboosted landing and its rollout. */
  fullEnd: number
  /** A narrower strip for a thruster-assisted crossing. */
  end: number
}

type LaunchBounds = Launch & Pick<LaunchCorridor, 'run' | 'fullEnd' | 'end'>

/** tan(5°). Steering room grows towards the standing start only. */
export function launchHalfWidth(c: LaunchBounds, along: number) {
  if (along > c.fullEnd) return 6
  return c.width * .5 + 6 + Math.max(0, -along) * .087489
}

/** Test a solid footprint, including its overhang at either end. */
export function touchesLaunch(c: LaunchBounds, x: number, z: number, radius: number, size: number) {
  const u = wrapDelta(c.x, x, size), v = wrapDelta(c.z, z, size)
  const d = u * c.dirX + v * c.dirZ
  return d >= -c.run - radius && d <= c.end + radius &&
    Math.abs(u * c.dirZ - v * c.dirX) <= launchHalfWidth(c, Math.max(-c.run, d - radius)) + radius
}

export function inLaunch(world: { size: number; fireShelves?: readonly { corridor?: LaunchCorridor }[] },
  x: number, z: number, radius = 0) {
  const shelves = world.fireShelves
  if (shelves) for (let i = 0; i < shelves.length; i++) {
    const c = shelves[i].corridor
    if (c && touchesLaunch(c, x, z, radius, world.size)) return true
  }
  return false
}

/** Upper envelope of v² = 2as for standing starts without thrusters.
 * Leviathan with launch control reached 36.43 m/s on the 24 Fire worlds. */
export function stockLaunchSpeedSquared(squared: number, run: number) {
  return Math.max(squared, Math.min(37 * 37, 26.5 * run))
}

/**
 * Distances from the lip, in metres. Grade is rise/run at takeoff. Height
 * samples include the deck. Aim a wheelbase beyond the facing edge, then
 * reserve through the maximum range onto the lower ground plus the rollout.
 */
export function launchCorridor(lip: Launch, gap: number, grade: number, gravity: number,
  heightAt: (along: number) => number): LaunchCorridor | undefined {
  const top = heightAt(0), span = gap + 3
  const room = span * grade + top - heightAt(gap)
  if (!(gravity > 0 && grade > 0 && room > 0 && gap > 0)) return
  // y = x * grade - g * x² * (1 + grade²) / (2 * speed²)
  const squared = gravity * span * span * (1 + grade * grade) / (2 * room)
  // The stock buggy from rest measured 7.56, 7.11 and 6.57 m/s² mean
  // acceleration at 20, 40 and 80 m. Budget the climb from each sample
  // and allow the driver the work done by gravity on a downhill run.
  let run = 0
  for (let d = 1; d <= 160; d++) {
    const work = d * Math.max(5.6, 7.75 - .015 * d)
    if (work >= squared * .5 + gravity * (top - heightAt(-d))) {
      run = d * 1.2
      break
    }
  }
  if (!run) return
  // At a given speed the lowest reachable landing height sets an
  // upper bound on range, even if suspension travel changes the angle.
  function flight(speedSquared: number, step: number) {
    const level = speedSquared / gravity
    let range = Math.max(span, level)
    for (let d = gap; d <= range && range <= 400; d += step) {
      const drop = Math.max(0, top - heightAt(d))
      range = Math.max(range, Math.sqrt(level * (level + 2 * drop)))
    }
    return range
  }
  const apron = flight(squared, 2) + 25
  if (apron > 425) return
  // Only reserve scenery beyond the apron. Never grade a second river.
  // The boosted Cyber reached 51.75 m/s on the same worlds.
  const stock = stockLaunchSpeedSquared(squared, run)
  const thrust = Math.max(stock, Math.min(52 * 52, 52 * run))
  const fullEnd = Math.max(apron + 5, flight(stock, 8) + 30)
  const end = Math.max(fullEnd, flight(thrust, 8) + 30)
  const { x, z, dirX, dirZ, width } = lip
  return { x, z, dirX, dirZ, width, gap, run, speed: Math.sqrt(squared), apron, fullEnd, end }
}
