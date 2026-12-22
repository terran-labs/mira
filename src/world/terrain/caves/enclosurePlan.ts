/**
 * Issue 724: where a point is inside an enclosed space, for every kind of cave the world has: the
 * cavern placements (hillside caverns, through tunnels, spring outlets, sea caves and tide grottos,
 * volcano chambers, lava tubes) and the welded spring hoods. One answer for everything that asks
 * what the ground under a wheel, a footstep, a bullet or a plant is: inside a cave it is rock.
 *
 * The owner (15 December 2026, #725 and #724): "The floor of the cave should be clean, hard rock."
 *
 * Deterministic and synchronous from the world's own placements (no grid built later, nothing that
 * fades in), so scatter placed at world build, physics and sound all agree from the first frame.
 * Plain numbers, no renderer.
 */
import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainData } from '../generate'
import type { SpringCavePlacement } from '../springCaveLayout'
import { nearCavern } from './cavernLayout'
import { springCaveVaultSdf } from './hoodVolume'

/** Metres round a spring hood's vault inside which nothing is scattered: its brow and collar. */
export const HOOD_SCATTER_MARGIN = 2

/** (x, z) in a spring hood's own frame: `lx` across the stream, `lz` downstream from the spring. */
function hoodLocal(c: SpringCavePlacement, x: number, z: number, size: number, out: { lx: number; lz: number }): { lx: number; lz: number } {
  const dx = size > 0 ? -wrapDelta(x, c.x, size) : x - c.x
  const dz = size > 0 ? -wrapDelta(z, c.z, size) : z - c.z
  out.lx = dx * c.dirZ - dz * c.dirX
  out.lz = dx * c.dirX + dz * c.dirZ
  return out
}
const local = { lx: 0, lz: 0 }

/**
 * True where (x, y, z) is under a spring hood's vault: in its cavity, upstream of its brow. `y` is
 * the point's height (a wheel's contact, a footstep); a point on the hill above the hood is outside.
 */
export function insideSpringHood(c: SpringCavePlacement, x: number, y: number, z: number, size: number): boolean {
  if (!Number.isFinite(x + y + z)) return false
  const r = c.clearRadius
  const dxw = size > 0 ? wrapDelta(x, c.x, size) : c.x - x
  const dzw = size > 0 ? wrapDelta(z, c.z, size) : c.z - z
  if (dxw * dxw + dzw * dzw > r * r) return false
  hoodLocal(c, x, z, size, local)
  // Downstream of the mouth the stream runs in the open.
  if (local.lz > 0) return false
  // A small allowance below 0: a wheel's contact sits on the floor, a hair under the vault's open air.
  return springCaveVaultSdf(c, local.lx, local.lz, Math.max(0, y - c.y)) < 0.25
}

/**
 * True where (x, y, z) is inside any enclosed space: under a cavern's roof between its portals, or
 * under a spring hood's vault. The question tyre marks, sound, grip, impacts and dust ask (#724, #725).
 */
export function insideEnclosureAt(data: TerrainData, x: number, y: number, z: number): boolean {
  if (!Number.isFinite(x + y + z)) return false
  if (data.caverns && data.caverns.length && nearCavern(data, x, z, 0, y)) return true
  const hoods = data.caves
  if (!hoods || hoods.length === 0) return false
  for (let i = 0; i < hoods.length; i++) if (insideSpringHood(hoods[i], x, y, z, data.size)) return true
  return false
}

/**
 * True where nothing should be scattered at (x, z) on ground of height `groundY`: within `margin` of
 * a cavern's plan, or within `hoodMargin` of a spring hood's vault (its cavity and brow, not the
 * hill it is welded into). Grass, flowers, ferns, succulents and trees use it at placement (#724),
 * so no plant grows on a cave floor or through a hood's mouth.
 */
export function nearEnclosurePlan(data: TerrainData, x: number, z: number, margin: number, groundY?: number, hoodMargin = HOOD_SCATTER_MARGIN): boolean {
  if (!Number.isFinite(x + z + margin + hoodMargin) || (groundY !== undefined && !Number.isFinite(groundY))) return false
  if (data.caverns && data.caverns.length && nearCavern(data, x, z, margin)) return true
  const hoods = data.caves
  if (!hoods || hoods.length === 0) return false
  for (let i = 0; i < hoods.length; i++) {
    const c = hoods[i]
    const dx = data.size > 0 ? wrapDelta(x, c.x, data.size) : c.x - x
    const dz = data.size > 0 ? wrapDelta(z, c.z, data.size) : c.z - z
    const r = c.clearRadius + hoodMargin
    if (dx * dx + dz * dz > r * r) continue
    // Without a height, the whole hood's plan is kept clear (as trees always were).
    if (groundY === undefined) return true
    hoodLocal(c, x, z, data.size, local)
    if (local.lz > hoodMargin) continue
    if (springCaveVaultSdf(c, local.lx, local.lz, Math.max(0, groundY - c.y)) < hoodMargin) return true
  }
  return false
}
