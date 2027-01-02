/**
 * World arch (#993): the painted far view as three layers. Pure numbers.
 *
 * A single still shows a hill at the size it has from where the still was painted, 14 m from the
 * arch, and so at the wrong size from everywhere else. A painted layer keeps with every pixel how
 * far off it is, so the opening's shader can find what a driver's own sight line meets, and each
 * hill stands where and as large as it should. Three layers by distance, because what a near one
 * hides from the painter a driver elsewhere may see: the ground by the arch, the middle, and the
 * ridges.
 *
 * All three lie in one picture, under one another. Across, a pixel is an equal angle, 120 degrees in
 * all; down, an equal step of rise for a metre along, over just the span that layer's land takes up
 * on this world. The span is found where the ground is built, off the main thread.
 */
import { ARCH_OPENING_HEIGHT, archExitPose, type ArchSite } from './contract'
import type { FarDeck, FarMesh } from './farMesh'
import type { FarWorld } from './farWorld'

/**
 * Where the pictures are painted from: this high over the far sill and this far back from it, metres.
 * Higher than a driver's eye: from 2.4 m up the landing and each fold of the ground hid a strip behind them that
 * a chase camera near the ring looks down on. From much higher, a distant driver's line of sight is hard to follow in the picture.
 */
export const FAR_PICTURE_EYE = 5, FAR_PICTURE_BACK = 14
/** How high over the far sill the eye is that the far air and sky are worked out for: a driver's. */
export const FAR_DRIVER_EYE = 2.4

export interface FarLayer {
  /** What it holds, metres from the painter: from where to where. */
  readonly from: number
  readonly to: number
  /** Its rows of the picture, and the row it begins at. */
  readonly rows: number
  readonly top: number
}
/**
 * They overlap by a few metres, so no seam of sky shows between two. On these planets no land shows
 * from farther off than about 600 m: the last one's end is where a search along a sight line begins.
 */
export const FAR_LAYERS: readonly FarLayer[] = [
  { from: 1.5, to: 62, rows: 440, top: 0 },
  { from: 57, to: 186, rows: 512, top: 440 },
  { from: 170, to: 650, rows: 340, top: 952 },
]
/** The picture that holds them, pixels, and what it spans across, radians. */
export const FAR_LAYERS_WIDTH = 1024, FAR_LAYERS_HEIGHT = 1292, FAR_LAYERS_ARC = Math.PI * 2 / 3
/** Painted in this many upright slices, each by a camera turned to its middle. */
export const FAR_LAYERS_SLICES = 4

export const fullPainting = { width: FAR_LAYERS_WIDTH, height: FAR_LAYERS_HEIGHT, layers: FAR_LAYERS, light: false }
/** One layer of one slice is a piece, the most of a picture that a frame in play paints. */
export const FAR_PAINT_PIECES = FAR_LAYERS_SLICES * FAR_LAYERS.length
/** Bytes a pixel of them: packed light with coverage, and one over the distance. */
export const FAR_LAYERS_BYTES = 4 + 2
/** And of the second light, which the next hour's is painted into while the first is on show. */
export const FAR_SPARE_BYTES = 4

/**
 * Each layer's lowest and highest rise, metres up for a metre along, and the rise over which it holds no
 * land at all: [low, high, clear] by layer. A sight line that passes over `clear` finds nothing there.
 */
export type FarRows = readonly (readonly [number, number, number])[]
/** Before a world's ground is known: level sea and sky. */
export const FAR_ROWS_LEVEL: FarRows = [[-0.7, 0.3, 0.3], [-0.3, 0.3, 0.3], [-0.3, 0.3, 0.3]]

/** The steepest down the first layer goes: ground nearer than this shows is under the painter's own feet. */
const STEEPEST = -0.7
/** As high as any layer goes: 60 degrees. */
const HIGHEST = 1.73
/** Room past the land's own span, so the row a sight line over it reads is empty. */
const ROOM = 0.02
/** No layer is spread finer than this many rows for a unit of rise, about twice what it has across. */
const FINEST = 900
/** The coarse ground's samples are this far apart at most, metres: a layer's near edge is looked for this deep. */
const EDGE = 24

/**
 * The rows each layer needs for what stands on a world, seen by the painter on one side of its arch.
 * `shapes`: vertex positions, metres from the arch across the ground and true height. `sea`: the
 * level that hides what lies under it, or -Infinity.
 */
export function farRows(shapes: readonly Float32Array[], site: ArchSite, front: boolean, radius: number, sea: number): FarRows {
  const [nx, , nz] = archExitPose(site.pose, front).n, flat = Math.hypot(nx, nz) || 1, ox = nx / flat, oz = nz / flat
  const px = -ox * FAR_PICTURE_BACK, pz = -oz * FAR_PICTURE_BACK, eye = site.pose.p[1] - ARCH_OPENING_HEIGHT / 2 + FAR_PICTURE_EYE
  const round = Number.isFinite(radius) && radius > 0, edge = Math.cos(FAR_LAYERS_ARC / 2 + 0.06)
  const low = FAR_LAYERS.map(() => Infinity), high = FAR_LAYERS.map(() => -Infinity)
  for (const at of shapes) for (let i = 0; i < at.length; i += 3) {
    const x = at[i] - px, z = at[i + 2] - pz, d = Math.hypot(x, z)
    if (d < FAR_LAYERS[0].from || x * ox + z * oz < d * edge) continue
    const y = Math.max(at[i + 1], sea), t = d / radius
    if (round && t > 1.5) continue
    // As drawn round the planet: a point d away is lowered and drawn in by the angle it stands at.
    const rise = round ? ((radius + y) * Math.cos(t) - radius - eye) / ((radius + y) * Math.sin(t)) : (y - eye) / d
    for (let k = 0; k < FAR_LAYERS.length; k++) {
      const { from, to } = FAR_LAYERS[k]
      if (d < from - EDGE || (d > to + EDGE && k < FAR_LAYERS.length - 1)) continue
      if (rise > high[k]) high[k] = rise
      // What lies lower than a layer's near edge is hidden by it.
      if (d < from + EDGE && rise < low[k]) low[k] = rise
    }
  }
  return FAR_LAYERS.map(({ rows }, k): readonly [number, number, number] => {
    if (!(high[k] > -Infinity)) return FAR_ROWS_LEVEL[k]
    const from = k === 0 ? STEEPEST : Math.max(STEEPEST, (low[k] < Infinity ? low[k] : high[k]) - ROOM)
    // Land that may stand higher than any layer goes fills it to the top: nowhere is clear.
    const clear = high[k] + ROOM
    return [from, Math.min(HIGHEST, Math.max(clear, from + rows / FINEST)), clear < HIGHEST ? clear : 1e9]
  })
}

/** The rows for a made world, seen from its arch's front and from its back. */
export function farWorldRows(world: FarWorld, mesh: FarMesh, fine: FarMesh, deck: FarDeck, radius: number): [FarRows, FarRows] {
  const shapes = [mesh.positions, fine.positions, deck.positions, world.standing.positions], sea = world.liquid.kind === 'none' ? -Infinity : world.liquid.level
  return [farRows(shapes, world.site, true, radius, sea), farRows(shapes, world.site, false, radius, sea)]
}
