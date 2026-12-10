import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import type { RayCaster } from '../rayCast'

const GROUND_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)

/** Cast one suspension sample with the ordinary wheel filters. The caller supplies its footprint and reach. */
export function castWheelGround(
  rays: RayCaster, world: RAPIER.World, origin: RAPIER.Vector, down: RAPIER.Vector, reach: number,
  body: RAPIER.RigidBody, slot = 0,
): RAPIER.RayColliderIntersection | null {
  return rays.cast(world, origin, down, reach, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUND_GROUPS, body, slot)
}
