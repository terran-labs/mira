/**
 * Which lake-bank trees draw as riparian broadleaves (issue 762, Track 1). Shared by the planting
 * (trees.ts) and the lake's reflection (canopyBed.ts), so a bright aspen on the bank is a
 * bright crown in the water too. No three.js.
 */
import { defineParam } from '../../../../shared/params'
import { freshwaterBankCover, isMultiLakeWorld, nearestFreshwaterLake, sierraBankCover, type MultiLakeWorld } from '../forestLayout'
import type { SierraBasinFrame } from '../glacialBasinFrame'
import type { ConiferKind } from './coniferVariants'

/** The share of the lake bank's trees drawn as riparian broadleaves (aspen, cottonwood, willow). Read when the forest is planted. */
export const riparianShare = defineParam({
  id: 'trees.riparianShare', label: 'Bank trees drawn as aspen, cottonwood or willow', group: 'Graphics', scope: 'client',
  default: 0.68, min: 0, max: 1, step: 0.05,
})

/**
 * Riparian broadleaves (issue 762, Track 1): on the lake's banks some conifers, and the larger islet
 * alders, draw as aspen, cottonwood or a willow leaning over the water. Drawing only: the tree keeps
 * its slot, position, scale and collider, so saves and physics are unchanged. `h` is the planting's
 * per-tree hash (plantConifers). Returns null where the tree keeps its own kind.
 */
export function riparianKindFor(kind: ConiferKind, scale: number, h: number, x: number, y: number, z: number,
  frame: SierraBasinFrame | undefined,
  ground: { heightAt(x: number, z: number): number; data?: MultiLakeWorld }): { kind: ConiferKind; yaw?: number } | null {
  if (kind === 'krum' || (kind === 'alder' && scale < 0.7)) return null
  const data = ground.data
  if (data && isMultiLakeWorld(data)) {
    // Multi-lake freshwater worlds (rev >= 2): evaluate shoreline height relative to the nearest
    // lake/tarn's actual `body.elevation` rather than `y = 0`.
    const hit = nearestFreshwaterLake(data, x, z, 36)
    if (!hit) return null
    const rise = y - hit.lake.elevation
    if (!(rise >= 0.32 && rise < 20)) return null
    const lowLip = rise >= 0.4 && rise < 3.8 && hit.edgeDist <= 24 ? 0.58 : 0
    const bank = Math.min(1, 1.85 * freshwaterBankCover(data, x, y, z) + lowLip)
    const roll = ((h >>> 4) & 1023) / 1024
    if (!(bank > 0 && roll < bank * riparianShare.value)) return null
    const pick = ((h >>> 14) & 255) / 255
    const downhill = rise < 6.5 && pick < 0.44 ? willowLean(ground, x, z) : null
    if (downhill) return { kind: 'willow', yaw: Math.atan2(-downhill.z, downhill.x) }
    return { kind: pick < 0.74 ? 'aspen' : 'cottonwood' }
  }
  const revised = !!frame && frame.revision >= 1
  const lowLip = revised && y >= 0.4 && y < 3.5 ? 0.55 : 0
  const bank = Math.min(1, (revised ? 1.85 : 1.4) * sierraBankCover(x, y, z, frame) + lowLip)
  const roll = ((h >>> 4) & 1023) / 1024
  if (!(bank > 0 && roll < bank * riparianShare.value)) return null
  const pick = ((h >>> 14) & 255) / 255
  // Willows at the water's lip, leaning downhill over it; luminous aspens and cottonwoods behind.
  const downhill = y < 6.5 && pick < 0.44 ? willowLean(ground, x, z) : null
  if (downhill) return { kind: 'willow', yaw: Math.atan2(-downhill.z, downhill.x) }
  return { kind: pick < 0.74 ? 'aspen' : 'cottonwood' }
}

/**
 * The ground's downhill direction under a bank tree, for a willow to lean along (Track 1), or null
 * where the bank is too flat to say which way the water lies.
 */
function willowLean(sampler: { heightAt(x: number, z: number): number }, x: number, z: number): { x: number; z: number } | null {
  const d = 3
  const gx = sampler.heightAt(x + d, z) - sampler.heightAt(x - d, z)
  const gz = sampler.heightAt(x, z + d) - sampler.heightAt(x, z - d)
  const g = Math.hypot(gx, gz)
  return g < 0.3 ? null : { x: -gx / g, z: -gz / g }
}

/** The way a planted willow leans, toward the water (#1044): the yaw riparianKindFor gives a drawn one, or undefined on flat ground. */
export function willowLeanYaw(ground: { heightAt(x: number, z: number): number }, x: number, z: number): number | undefined {
  const downhill = willowLean(ground, x, z)
  return downhill ? Math.atan2(-downhill.z, downhill.x) : undefined
}

/** The share of bank trees planted as broadleaves where the kind of forest plants them (#1044): riparianShare's default, fixed because planting is collision. */
const PLANTED_BANK_SHARE = 0.68

/**
 * Bank trees on the multi-lake Alpine landform (#1044): the same choice riparianKindFor makes
 * when a tree is drawn, made once when it is planted, so the tree's species says what it is and its
 * collider and drawn stem agree. Lake banks as before, and stream banks too: `streamEdge` is the
 * distance to the nearest stream's edge in metres (Infinity when none is near). Fixed numbers and
 * integer hashes only.
 */
export function plantedBankKind(data: MultiLakeWorld, ground: { heightAt(x: number, z: number): number },
  x: number, y: number, z: number, h: number, streamEdge: number): 'aspen' | 'cottonwood' | 'willow' | null {
  let bank = 0, low = false
  const hit = nearestFreshwaterLake(data, x, z, 36)
  if (hit) {
    const rise = y - hit.lake.elevation
    if (rise >= 0.32 && rise < 20) {
      const lowLip = rise >= 0.4 && rise < 3.8 && hit.edgeDist <= 24 ? 0.58 : 0
      bank = Math.min(1, 1.85 * freshwaterBankCover(data, x, y, z) + lowLip)
      low = rise < 6.5
    }
  }
  if (streamEdge < 24) {
    const t = Math.min(1, Math.max(0, (24 - streamEdge) / 16)), stream = 0.85 * t * t * (3 - 2 * t)
    if (stream > bank) bank = stream
    low ||= streamEdge < 12
  }
  const roll = ((h >>> 4) & 1023) / 1024
  if (!(bank > 0 && roll < bank * PLANTED_BANK_SHARE)) return null
  const pick = ((h >>> 14) & 255) / 255
  if (low && pick < 0.44 && willowLean(ground, x, z)) return 'willow'
  return pick < 0.74 ? 'aspen' : 'cottonwood'
}
