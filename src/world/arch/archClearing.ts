/**
 * World arch (#993): the ground the arch keeps clear of trees, rocks and plants.
 *
 * The plinth's footprint, and the corridor a vehicle drives through it: the approach in front
 * and the run-out behind. Where the arch stands in water each end includes its causeway. One
 * shape sets the scenery and forest clearances, holds the ground under a brush (heldGround.ts)
 * and keeps pieces people build out of the way (archPieces.ts).
 *
 * Imports only the contract, so the terrain's layout modules can use it without a cycle.
 */
import { ARCH_OPENING_HEIGHT, ARCH_TERRACE_TREAD, archTerraceLifts, type ArchSite } from './contract'

/**
 * Radius kept clear of every other built, carved or growing thing round the plinth, metres:
 * past the far corner of the widest deck (archShapes.ts `footing`: 16.5 m to the side, 15 m in front).
 */
export const ARCH_FOOTPRINT_RADIUS = 23
/**
 * The footprint radius for a deck standing `proud` metres (the sill minus `groundY`) above its lowest
 * ground: every terrace the footing steps down in (contract.ts) is a tread wider all round.
 */
export function archFootprintRadiusFor(proud: number, wet: boolean): number {
  return ARCH_FOOTPRINT_RADIUS + ARCH_TERRACE_TREAD * (archTerraceLifts(proud, wet) - 1)
}

/** The radius a site keeps clear round its plinth, terraces included, metres. */
export function archFootprintRadius(site: ArchSite): number {
  return archFootprintRadiusFor(site.pose.p[1] - ARCH_OPENING_HEIGHT * 0.5 - site.groundY, site.wet)
}
/** Clear approach in front of the arch, metres. */
export const ARCH_APPROACH = 60
/** Clear run-out behind the far face, metres: as long as the approach, since the door is used from both sides. */
export const ARCH_RUNOUT = 60
/** Half the width of the corridor kept clear through the arch, metres. */
export const ARCH_CORRIDOR_HALF_WIDTH = 8
/**
 * How much wider the cleared approach grows on each side per metre out from the arch. A landmark
 * has to be seen: with an even strip the first Alpine frames had a birch across the doorway.
 */
export const ARCH_APPROACH_FLARE = 0.25
/** Half the width kept clear at `along` metres from the opening, on either side of it. */
const corridorHalfWidthAt = (along: number): number => ARCH_CORRIDOR_HALF_WIDTH + ARCH_APPROACH_FLARE * Math.min(ARCH_APPROACH, Math.abs(along))

/** How far out a site's causeway has its foot on one side of the opening, metres; nought where it has none. */
const causewayFoot = (site: ArchSite, front: boolean): number => (front ? site.causeways?.front : site.causeways?.back) ?? 0

const DISC_STEP = 8
const DISC_RADIUS = 9

/** True when (dx, dz), an offset from the opening's centre, lies in the footprint or the corridor grown by `margin`. */
export function inArchClearing(site: ArchSite, dx: number, dz: number, margin = 0): boolean {
  const reach = archFootprintRadius(site) + margin
  if (dx * dx + dz * dz < reach * reach) return true
  const nx = site.pose.n[0], nz = site.pose.n[2]
  const along = dx * nx + dz * nz
  const across = dz * nx - dx * nz
  // Past the approach or the run-out, a wet site's causeway to its foot, and as far round that as the discs below reach.
  const out = Math.abs(along), foot = causewayFoot(site, along > 0)
  if (foot > ARCH_APPROACH && out > ARCH_APPROACH) {
    return Math.hypot(Math.max(0, out - foot), across) < corridorHalfWidthAt(ARCH_APPROACH) + margin
  }
  if (along < -ARCH_RUNOUT - margin || along > ARCH_APPROACH + margin) return false
  const half = corridorHalfWidthAt(along) + margin
  return across > -half && across < half
}

/** The same ground as discs (x, z, radius), for systems that reserve round places. They cover the corridor's full width. */
export function archClearingDiscs(site: ArchSite): { x: number; z: number; radius: number }[] {
  const [x, , z] = site.pose.p
  const nx = site.pose.n[0], nz = site.pose.n[2]
  const footprint = archFootprintRadius(site)
  const out = [{ x, z, radius: footprint }]
  const keep = (d: number): void => { out.push({ x: x + nx * d, z: z + nz * d, radius: Math.max(DISC_RADIUS, corridorHalfWidthAt(d) + 1) }) }
  for (let d = -ARCH_RUNOUT; d <= ARCH_APPROACH; d += DISC_STEP) {
    if (d > -footprint + DISC_RADIUS && d < footprint - DISC_RADIUS) continue
    keep(d)
  }
  // On along a wet site's causeways. The last stands on the foot, so as much is kept past that as past a dry site's approach.
  for (const side of [1, -1]) {
    const foot = causewayFoot(site, side > 0)
    for (let d = ARCH_APPROACH + DISC_STEP; d < foot + DISC_STEP; d += DISC_STEP) keep(side * Math.min(d, foot))
  }
  return out
}

/**
 * The forest without the plants that stand in the arch's clearing. `trees` is the terrain's flat
 * list (`stride` numbers a plant: x, y, z, ...), `slots` each plant's generated slot where the
 * terrain already tracks one. Returns null when nothing stands in the clearing, so the caller
 * keeps its arrays untouched. Each kept plant keeps its slot, which gives it its look (trees.ts).
 * `spread` is how far a plant of a species, the fifth number of each, reaches from its place (forest.ts).
 */
export function withoutArchPlants(
  site: ArchSite, trees: Float32Array, slots: Uint16Array | undefined, stride: number, size: number,
  wrap: (v: number, size: number) => number, spread: (species: number) => number,
  clearSight?: (keep: number[]) => void,
): { trees: Float32Array; slots: Uint16Array<ArrayBuffer> | undefined; keep: number[] } | null {
  const count = Math.floor(trees.length / stride)
  const px = site.pose.p[0], pz = site.pose.p[2]
  const keep: number[] = []
  for (let i = 0; i < count; i++) {
    const dx = wrap(trees[i * stride] - px, size), dz = wrap(trees[i * stride + 2] - pz, size)
    if (!inArchClearing(site, dx, dz, spread(trees[i * stride + 4]))) keep.push(i)
  }
  clearSight?.(keep)
  if (keep.length === count) return null
  const kept = new Float32Array(keep.length * stride)
  // A slot is 16 bits: a forest too large to number keeps the terrain's own ordering instead.
  const outSlots = slots || count <= 65536 ? new Uint16Array(keep.length) : undefined
  for (let k = 0; k < keep.length; k++) {
    const at = keep[k] * stride, to = k * stride
    for (let j = 0; j < stride; j++) kept[to + j] = trees[at + j]
    if (outSlots) outSlots[k] = slots ? slots[keep[k]] : keep[k]
  }
  return { trees: kept, slots: outSlots, keep }
}
