import { Vector3 } from 'three/webgpu'
import { worldGravity } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import type { Vehicle } from '../../vehicles/Vehicle'
import { RAMP_LANDING_LIMIT, type ArchitecturePlacement } from '../../world/terrain/architectureLayout'
import { launchRampProfile } from '../../world/terrain/launchRampProfile'
import { rng } from '../../world/terrain/noise'
import type { BotTerrain } from '../BotBrain'
import * as tuning from '../params'
import { GROUND_PROFILE } from '../pilot/ground'

const _normal = new Vector3()

/** Leave an unstable buggy to its usual driver if the stage lies up an impassable grade. */
export function canStageMarkedRamp(terrain: BotTerrain, vehicle: Vehicle, stage: { x: number; z: number }): boolean {
  if (vehicle.wheelsGrounded > 2) return true
  const p = vehicle.body.translation(), size = terrain.wrapSize
  const dx = size ? wrapDelta(p.x, stage.x, size) : stage.x - p.x
  const dz = size ? wrapDelta(p.z, stage.z, size) : stage.z - p.z
  const normal = terrain.normalAt(p.x, p.z, _normal)
  const rise = -(normal.x * dx + normal.z * dz)
  if (rise <= 0 && normal.y >= 0) return true
  return rise <= GROUND_PROFILE.maxGrade * normal.y * Math.sqrt(dx * dx + dz * dz)
}

/** The strip is the ramp road straight ahead on the ramp's centreline. */
export function markedRampPace(terrain: BotTerrain, site: ArchitecturePlacement): number | undefined {
  const paths = terrain.roadPaths?.()
  if (!paths) return
  const wrapSize = terrain.wrapSize
  let firstAlong = 0, lastAlong = 0, found = false
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]
    if (path.kind !== 'ramp' || path.points.length < 2) continue
    const p0 = path.points[0], p1 = path.points[path.points.length - 1]
    const dx0 = wrapSize ? wrapDelta(site.x, p0.x, wrapSize) : p0.x - site.x
    const dz0 = wrapSize ? wrapDelta(site.z, p0.z, wrapSize) : p0.z - site.z
    const a0 = dx0 * site.dirX + dz0 * site.dirZ
    if (a0 <= 0) continue
    const s0 = dx0 * site.dirZ - dz0 * site.dirX
    if (Math.abs(s0) >= 0.1) continue
    const dx1 = wrapSize ? wrapDelta(site.x, p1.x, wrapSize) : p1.x - site.x
    const dz1 = wrapSize ? wrapDelta(site.z, p1.z, wrapSize) : p1.z - site.z
    const a1 = dx1 * site.dirX + dz1 * site.dirZ
    if (a1 <= a0 || a1 > RAMP_LANDING_LIMIT + 0.1) continue
    const s1 = dx1 * site.dirZ - dz1 * site.dirX
    if (Math.abs(s1) >= 0.1) continue
    firstAlong = a0; lastAlong = a1; found = true
    break
  }
  if (!found) return

  const { samples } = launchRampProfile((side, along) => (terrain.heightAt(
    site.x + (side * site.dirZ + along * site.dirX) * site.scale,
    site.z + (along * site.dirZ - side * site.dirX) * site.scale,
  ) - site.y) / site.scale, rng(site.seed))
  const lip = samples[samples.length - 1], previous = samples[samples.length - 2]
  const releaseAlong = lip.z * site.scale + tuning.rampReleaseOffset.value
  const releaseY = site.y + lip.y * site.scale
  const slope = (lip.y - previous.y) / (lip.z - previous.z)
  const target = (firstAlong + lastAlong) * 0.5
  const targetY = terrain.heightAt(site.x + site.dirX * target, site.z + site.dirZ * target)
  const distance = target - releaseAlong
  const drop = releaseY - targetY
  if (!(distance > 0 && Number.isFinite(drop))) return

  // The rear wheels remain on the lip after the front wheels leave. Measured buggies
  // leave with less upward speed than the deck tangent and lose a little pace on the climb.
  const maxPace = tuning.rampPace.value
  const liftLoss = tuning.rampLiftLoss.value
  const halfG = 0.5 * worldGravity.value
  let low = 0, high = maxPace
  for (let step = 0; step < 16; step++) {
    const speed = (low + high) * 0.5
    const time = distance / speed
    const rise = Math.max(0, speed * slope - liftLoss)
    if (drop + rise * time - halfG * time * time >= 0) high = speed
    else low = speed
  }
  const speed = (low + high) * 0.5
  // The ground pilot trails its target even on a slow ascent. The faster runs
  // also carry a speed-dependent loss over the last, steepest deck segment.
  const scaled = speed * 0.05
  const climbLoss = tuning.rampClimbLoss.value * (1 + scaled * scaled)
  return Math.min(maxPace, speed + climbLoss)
}
