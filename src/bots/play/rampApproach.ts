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

/** Leave an unstable buggy to its usual driver if the stage lies up an impassable grade. */
export function canStageMarkedRamp(terrain: BotTerrain, vehicle: Vehicle, stage: { x: number; z: number }): boolean {
  if (vehicle.wheelsGrounded > 2) return true
  const p = vehicle.body.translation(), size = terrain.wrapSize
  const dx = size ? wrapDelta(p.x, stage.x, size) : stage.x - p.x
  const dz = size ? wrapDelta(p.z, stage.z, size) : stage.z - p.z
  const normal = terrain.normalAt(p.x, p.z, new Vector3())
  const rise = -(normal.x * dx + normal.z * dz)
  return rise <= GROUND_PROFILE.maxGrade * normal.y * Math.hypot(dx, dz)
}

/** The strip is the ramp road straight ahead on the ramp's centreline. */
export function markedRampPace(terrain: BotTerrain, site: ArchitecturePlacement): number | undefined {
  const local = (point: { x: number; z: number }) => {
    const dx = terrain.wrapSize ? wrapDelta(site.x, point.x, terrain.wrapSize) : point.x - site.x
    const dz = terrain.wrapSize ? wrapDelta(site.z, point.z, terrain.wrapSize) : point.z - site.z
    return { along: dx * site.dirX + dz * site.dirZ, side: dx * site.dirZ - dz * site.dirX }
  }
  const road = terrain.roadPaths?.().find(path => {
    if (path.kind !== 'ramp' || path.points.length < 2) return false
    const first = local(path.points[0]), last = local(path.points[path.points.length - 1])
    return first.along > 0 && last.along > first.along && last.along <= RAMP_LANDING_LIMIT + 0.1 &&
      Math.abs(first.side) < 0.1 && Math.abs(last.side) < 0.1
  })
  if (!road) return

  const { samples } = launchRampProfile((side, along) => (terrain.heightAt(
    site.x + (side * site.dirZ + along * site.dirX) * site.scale,
    site.z + (along * site.dirZ - side * site.dirX) * site.scale,
  ) - site.y) / site.scale, rng(site.seed))
  const lip = samples[samples.length - 1], previous = samples[samples.length - 2]
  const releaseAlong = lip.z * site.scale + tuning.rampReleaseOffset.value
  const releaseY = site.y + lip.y * site.scale
  const slope = (lip.y - previous.y) / (lip.z - previous.z)
  const first = local(road.points[0]), last = local(road.points[road.points.length - 1])
  const target = (first.along + last.along) * 0.5
  const targetY = terrain.heightAt(site.x + site.dirX * target, site.z + site.dirZ * target)
  const distance = target - releaseAlong
  const drop = releaseY - targetY
  if (!(distance > 0 && Number.isFinite(drop))) return

  // The rear wheels remain on the lip after the front wheels leave. Measured buggies
  // leave with less upward speed than the deck tangent and lose a little pace on the climb.
  let low = 0, high = tuning.rampPace.value
  for (let step = 0; step < 16; step++) {
    const speed = (low + high) * 0.5
    const time = distance / speed
    const rise = Math.max(0, speed * slope - tuning.rampLiftLoss.value)
    if (drop + rise * time - 0.5 * worldGravity.value * time ** 2 >= 0) high = speed
    else low = speed
  }
  const speed = (low + high) * 0.5
  // The ground pilot trails its target even on a slow ascent. The faster runs
  // also carry a speed-dependent loss over the last, steepest deck segment.
  const climbLoss = tuning.rampClimbLoss.value * (1 + (speed / 20) ** 2)
  return Math.min(tuning.rampPace.value, speed + climbLoss)
}
