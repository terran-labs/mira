/**
 * World arch (#993): the ground the arch keeps clear of trees, rocks and plants.
 *
 * The plinth's footprint, and the corridor a vehicle drives through it: the approach in front
 * and the run-out behind. One shape, used three ways: the scenery systems reserve it
 * (terrain/sceneryOccupancy.ts), the forest's plants inside it are left out at planting
 * (ProceduralTerrain), and the test checks nothing stands in it.
 *
 * Imports only the contract, so the terrain's layout modules can use it without a cycle.
 */
import { ARCH_OPENING_HEIGHT, type ArchSite } from './contract'

/**
 * Radius kept clear of every other built, carved or growing thing round the plinth, metres:
 * past the far corner of the widest deck (archShapes.ts `footing`: 16.5 m to the side, 15 m in front).
 */
export const ARCH_FOOTPRINT_RADIUS = 23
/**
 * The footing's terraces (archShapes.ts `footing`, ARCH_TERRACE_WALL and ARCH_TERRACE_TREAD,
 * mirrored here because that module cannot be imported by placement): where the deck stands
 * more than a lift above the ground it steps down in ceil(fall / lift) equal lifts, each lower
 * terrace a tread wider all round. Placement reads the fall as the sill minus `groundY`.
 */
export const ARCH_FOOTPRINT_LIFT = 4
export const ARCH_FOOTPRINT_TREAD = 4

/** The footprint radius for a deck standing `proud` metres above its lowest ground; a wet site never steps. */
export function archFootprintRadiusFor(proud: number, wet: boolean): number {
  const lifts = wet || !(proud > 0) ? 1 : Math.max(1, Math.ceil(proud / ARCH_FOOTPRINT_LIFT))
  return ARCH_FOOTPRINT_RADIUS + ARCH_FOOTPRINT_TREAD * (lifts - 1)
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

const DISC_STEP = 8
const DISC_RADIUS = 9

/** True when (dx, dz), an offset from the opening's centre, lies in the footprint or the corridor grown by `margin`. */
export function inArchClearing(site: ArchSite, dx: number, dz: number, margin = 0): boolean {
  const reach = archFootprintRadius(site) + margin
  if (dx * dx + dz * dz < reach * reach) return true
  const nx = site.pose.n[0], nz = site.pose.n[2]
  const along = dx * nx + dz * nz
  if (along < -ARCH_RUNOUT - margin || along > ARCH_APPROACH + margin) return false
  const across = dz * nx - dx * nz
  const half = corridorHalfWidthAt(along) + margin
  return across > -half && across < half
}

/** The same ground as discs (x, z, radius), for systems that reserve round places. They cover the corridor's full width. */
export function archClearingDiscs(site: ArchSite): { x: number; z: number; radius: number }[] {
  const [x, , z] = site.pose.p
  const nx = site.pose.n[0], nz = site.pose.n[2]
  const footprint = archFootprintRadius(site)
  const out = [{ x, z, radius: footprint }]
  for (let d = -ARCH_RUNOUT; d <= ARCH_APPROACH; d += DISC_STEP) {
    if (d > -footprint + DISC_RADIUS && d < footprint - DISC_RADIUS) continue
    out.push({ x: x + nx * d, z: z + nz * d, radius: Math.max(DISC_RADIUS, corridorHalfWidthAt(d) + 1) })
  }
  return out
}

/**
 * The forest without the plants that stand in the arch's clearing. `trees` is the terrain's flat
 * list (`stride` numbers a plant: x, y, z, ...), `slots` each plant's generated slot where the
 * terrain already tracks one. Returns null when nothing stands in the clearing, so the caller
 * keeps its arrays untouched. Each kept plant keeps its slot, which gives it its look (trees.ts).
 */
export function withoutArchPlants(
  site: ArchSite, trees: Float32Array, slots: Uint16Array | undefined, stride: number, size: number,
  wrap: (v: number, size: number) => number,
): { trees: Float32Array; slots: Uint16Array<ArrayBuffer> | undefined } | null {
  const count = Math.floor(trees.length / stride)
  const px = site.pose.p[0], pz = site.pose.p[2]
  const keep: number[] = []
  for (let i = 0; i < count; i++) {
    const dx = wrap(trees[i * stride] - px, size), dz = wrap(trees[i * stride + 2] - pz, size)
    // Three metres of margin for the plant's own spread.
    if (!inArchClearing(site, dx, dz, 3)) keep.push(i)
  }
  if (keep.length === count) return null
  const kept = new Float32Array(keep.length * stride)
  // A slot is 16 bits: a forest too large to number keeps the terrain's own ordering instead.
  const outSlots = slots || count <= 65536 ? new Uint16Array(keep.length) : undefined
  for (let k = 0; k < keep.length; k++) {
    const at = keep[k] * stride, to = k * stride
    for (let j = 0; j < stride; j++) kept[to + j] = trees[at + j]
    if (outSlots) outSlots[k] = slots ? slots[keep[k]] : keep[k]
  }
  return { trees: kept, slots: outSlots }
}
