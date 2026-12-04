import { Quaternion, Vector3 } from 'three/webgpu'
import { worldGravity } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import type { ArchitecturePlacement } from '../../world/terrain/architectureLayout'
import { buildArchitectureShape } from '../../world/terrain/architectureShapes'
import type { BotTerrain } from '../BotBrain'
import * as tuning from '../params'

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
    return first.along > 0 && first.along < 105 && last.along > first.along &&
      Math.abs(first.side) < 0.1 && Math.abs(last.side) < 0.1
  })
  if (!road) return

  const shape = buildArchitectureShape(site, (side, along) => (terrain.heightAt(
    site.x + (side * site.dirZ + along * site.dirX) * site.scale,
    site.z + (along * site.dirZ - side * site.dirX) * site.scale,
  ) - site.y) / site.scale)
  // The broad, shallow cuboids on the centreline are the drivable deck segments.
  const lip = shape.colliders.filter(c => c.kind === 'box' && c.q && c.p[0] === 0 && c.h[0] > 5 && c.h[1] < 1)
    .reduce<(typeof shape.colliders)[number] | undefined>((last, c) => !last || c.p[2] > last.p[2] ? c : last, undefined)
  if (!lip?.q) return
  const rotation = new Quaternion(...lip.q)
  const forward = new Vector3(0, 0, 1).applyQuaternion(rotation)
  const tip = new Vector3(0, lip.h[1], lip.h[2]).applyQuaternion(rotation)
  if (forward.z <= 0) return
  const releaseAlong = (lip.p[2] + tip.z) * site.scale + tuning.rampReleaseOffset.value
  const releaseY = site.y + (lip.p[1] + tip.y) * site.scale
  const slope = forward.y / forward.z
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
  const climbLoss = tuning.rampClimbLoss.value * (speed / 20) ** 2
  return Math.min(tuning.rampPace.value, speed + climbLoss)
}
