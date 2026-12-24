/**
 * Issue 724: where a point is inside an enclosed space, for every kind of cave the world has: the
 * cavern placements (hillside caverns, through tunnels, spring outlets, sea caves and tide grottos,
 * volcano chambers, lava tubes). One answer for everything that asks what the ground under a wheel,
 * a footstep, a bullet or a plant is: inside a cave it is rock.
 *
 * The owner (15 December 2026, #725 and #724): "The floor of the cave should be clean, hard rock."
 *
 * A mountain spring's own hollow (`data.caves`) is not one of them. Where its hill holds a cave,
 * that cave is a cavern placement like the rest (#819); where it does not, the spring rises in the
 * open, and its pool and stream lane only stay clear of large plants.
 *
 * Deterministic and synchronous from the world's own placements (no grid built later, nothing that
 * fades in), so scatter placed at world build, physics and sound all agree from the first frame.
 * Plain numbers, no renderer.
 */
import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainData } from '../generate'
import type { SpringCavePlacement } from '../springCaveLayout'
import { nearCavern } from './cavernLayout'

/** Metres round a spring's hollow inside which no large plant is placed. */
export const SPRING_SCATTER_MARGIN = 2

/** True where (x, z) is in a spring's hollow or its stream lane, grown by `margin`. */
function inSpringHollow(c: SpringCavePlacement, x: number, z: number, size: number, margin: number): boolean {
  const dx = size > 0 ? -wrapDelta(x, c.x, size) : x - c.x
  const dz = size > 0 ? -wrapDelta(z, c.z, size) : z - c.z
  const across = dx * c.dirZ - dz * c.dirX, along = dx * c.dirX + dz * c.dirZ
  if (along > margin) return false
  return Math.hypot(across, along + c.poolCenterBack) < c.chamberRadius + margin
    || (along > -c.poolCenterBack && Math.abs(across) < c.halfWidth + margin)
}

/**
 * True where (x, y, z) is inside any enclosed space: under a cavern's roof between its portals.
 * The question tyre marks, sound, grip, impacts and dust ask (#724, #725).
 */
export function insideEnclosureAt(data: TerrainData, x: number, y: number, z: number): boolean {
  return Number.isFinite(x + y + z) && !!data.caverns?.length && nearCavern(data, x, z, 0, y)
}

/**
 * True where nothing large should be scattered at (x, z) on ground of height `groundY`: within
 * `margin` of a cavern's plan, or in a spring's hollow (#724).
 */
export function nearEnclosurePlan(data: TerrainData, x: number, z: number, margin: number, groundY?: number): boolean {
  if (!Number.isFinite(x + z + margin) || (groundY !== undefined && !Number.isFinite(groundY))) return false
  if (data.caverns?.length && nearCavern(data, x, z, margin)) return true
  for (const c of data.caves ?? []) if (inSpringHollow(c, x, z, data.size, SPRING_SCATTER_MARGIN)) return true
  return false
}
