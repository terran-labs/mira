/**
 * The froxel volume's numbers (issue 403, stage 2a): no renderer, so tests and tools can use it.
 *
 * A froxel is a cell of the view frustum: a tile of the screen by a slab of depth. The volume
 * is `width` by `height` cells across the view and `slices` slabs deep, from FROXEL_NEAR to
 * FROXEL_FAR metres, the slabs growing with distance so the cells near the camera, where a
 * headlight's beam is a metre wide, are short and the far ones long.
 *
 * It is held as a 2D atlas of its slices, tile after tile, as the cloud noise is
 * (cloudAtlas.ts): one path on WebGPU and WebGL 2, drawn by ordinary full-screen passes. A
 * lookup keeps half a texel inside its tile, so one slice never bleeds into the next across a
 * tile's border.
 *
 * What is true and what is chosen:
 *  - The mapping from distance to slice and back is exact, and its two directions agree.
 *  - The grid sizes are chosen: 96 x 54 x 48 and 128 x 72 x 64 keep a 16:9 view's cells near
 *    square and fill their atlases with no spare tiles.
 *  - The blend of a frame into the last (FROXEL_BLEND and the rules that raise it) is chosen
 *    to hide the per-frame jitter of the sample point inside each cell without leaving a
 *    trail behind a light that moves.
 */

/** The volume's near and far ends, metres from the camera. */
export const FROXEL_NEAR = 0.6, FROXEL_FAR = 600
/** The volume fades out over this last share of its depth, into the fog drawn beyond it. */
export const FROXEL_HANDOFF = 0.2
/** The share of each new frame in the running blend when nothing has moved. */
export const FROXEL_BLEND = 0.12
/** The most lamps the volume lights: the nearest ones to the camera. */
export const FROXEL_LAMPS = 8

export interface FroxelGrid {
  /** Cells across and down the view, and slabs of depth. */
  width: number; height: number; slices: number
  /** Tiles across and down the atlas (tilesX * tilesY >= slices). */
  tilesX: number; tilesY: number
  atlasWidth: number; atlasHeight: number
}

/**
 * The grid for a slice count (post.froxelSlices in PRESET_TABLE): none at 0, else the count
 * rounded to a multiple of 8 between 16 and 64, with two cells across the view per slice.
 */
export function froxelGrid(slices: number): FroxelGrid | null {
  if (!(slices > 0) || !Number.isFinite(slices)) return null
  const n = Math.max(16, Math.min(64, Math.round(slices / 8) * 8))
  const width = n * 2, height = Math.round(width * 9 / 16 / 2) * 2
  const tilesX = 8, tilesY = Math.ceil(n / tilesX)
  return { width, height, slices: n, tilesX, tilesY, atlasWidth: width * tilesX, atlasHeight: height * tilesY }
}

const LOG_SPAN = Math.log(FROXEL_FAR / FROXEL_NEAR)

/** Metres from the camera at a depth coordinate `s` (0 at the near end, 1 at the far). */
export function froxelDistance(s: number): number {
  return FROXEL_NEAR * Math.exp(Math.min(1, Math.max(0, s)) * LOG_SPAN)
}

/** The depth coordinate (0 to 1) of a distance in metres: froxelDistance's inverse, clamped to the volume. */
export function froxelCoordinate(distance: number): number {
  if (!(distance > FROXEL_NEAR)) return 0
  return Math.min(1, Math.log(distance / FROXEL_NEAR) / LOG_SPAN)
}

/** The slab a slice index covers: its near and far ends in metres. */
export function sliceSpan(grid: FroxelGrid, slice: number, out = { near: 0, far: 0 }): { near: number; far: number } {
  out.near = froxelDistance(slice / grid.slices)
  out.far = froxelDistance((slice + 1) / grid.slices)
  return out
}

/**
 * Where in the atlas (0 to 1 both ways) a view position (u, v, 0 to 1) of a slice is read,
 * kept half a texel inside the slice's tile.
 */
export function atlasUv(grid: FroxelGrid, u: number, v: number, slice: number, out = { x: 0, y: 0 }): { x: number; y: number } {
  const k = Math.min(grid.slices - 1, Math.max(0, Math.floor(slice)))
  const tx = k % grid.tilesX, ty = Math.floor(k / grid.tilesX)
  const hu = 0.5 / grid.width, hv = 0.5 / grid.height
  out.x = (tx + Math.min(1 - hu, Math.max(hu, u))) / grid.tilesX
  out.y = (ty + Math.min(1 - hv, Math.max(hv, v))) / grid.tilesY
  return out
}

/** The slice and the view position an atlas position belongs to: atlasUv's inverse, for the passes that draw the atlas. */
export function atlasCell(grid: FroxelGrid, x: number, y: number, out = { u: 0, v: 0, slice: 0 }): { u: number; v: number; slice: number } {
  const fx = Math.min(grid.tilesX - 1e-6, Math.max(0, x * grid.tilesX)), fy = Math.min(grid.tilesY - 1e-6, Math.max(0, y * grid.tilesY))
  const tx = Math.floor(fx), ty = Math.floor(fy)
  out.u = fx - tx; out.v = fy - ty
  out.slice = ty * grid.tilesX + tx
  return out
}

/** How much of the volume shows at a distance: 1 through most of it, falling to 0 at its far end. */
export function froxelFade(distance: number): number {
  const t = Math.min(1, Math.max(0, (distance - FROXEL_FAR * (1 - FROXEL_HANDOFF)) / (FROXEL_FAR * FROXEL_HANDOFF)))
  return 1 - t * t * (3 - 2 * t)
}

/**
 * The share of the new frame in the blend with the last, for a cell whose place in the last
 * frame's volume is (u, v, s), each 0 to 1 when it was inside. A cell that was outside the last
 * volume has no history and takes the new frame whole. `change` is how far the cell's light
 * moved between the frames as a share of the brighter of the two (0 the same, 1 from or to
 * nothing): a lamp swinging across the mist. The history is let go in step with it, so a beam
 * leaves no trail and still air keeps its steady blend.
 */
export function froxelBlend(u: number, v: number, s: number, change: number): number {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1 && s >= 0 && s <= 1)) return 1
  const c = Math.min(1, Math.max(0, Number.isFinite(change) ? change : 1))
  return FROXEL_BLEND + (1 - FROXEL_BLEND) * c * c
}

/** Sentinel water ceiling for dry-air lamps (no water-surface clip). */
export const FROXEL_NO_WATER_CEIL = 1e6
/** A lamp, as the volume is lit by it: where it is, where it points, how far and how wide, its light, and optional water ceiling. */
export interface FroxelLamp { x: number; y: number; z: number; dx: number; dy: number; dz: number; reach: number; slope: number; r: number; g: number; b: number; waterY?: number }

/**
 * The share of a lamp's light at a place (px, py, pz): 1 on the beam's axis at the lamp,
 * falling along its length to 0 at its reach and across it to 0 at the cone's edge, and
 * nothing behind the lamp. Never negative, never more than 1, finite for any input.
 */
export function lampShare(lamp: FroxelLamp, px: number, py: number, pz: number): number {
  const rx = px - lamp.x, ry = py - lamp.y, rz = pz - lamp.z
  const along = rx * lamp.dx + ry * lamp.dy + rz * lamp.dz
  if (!(along > 0) || !(lamp.reach > 0) || !(along < lamp.reach)) return 0
  const offSq = Math.max(0, rx * rx + ry * ry + rz * rz - along * along)
  // The cone's radius here, with a little width at the lamp itself so the beam has a root.
  const radius = along * lamp.slope + LAMP_ROOT
  const across = 1 - Math.min(1, offSq / (radius * radius))
  const t = along / lamp.reach, down = (1 - t) * (1 - t)
  // The light spreads over the beam's widening disc: the square of the root over the radius.
  const spread = (LAMP_ROOT * LAMP_ROOT) / (radius * radius)
  let underCeil = 1
  if (lamp.waterY !== undefined && Number.isFinite(lamp.waterY) && lamp.waterY < FROXEL_NO_WATER_CEIL * 0.5) {
    const u = Math.min(1, Math.max(0, (lamp.waterY - py) / 0.35))
    underCeil = u * u * (3 - 2 * u)
    if (!(underCeil > 0)) return 0
  }
  const share = across * across * down * Math.min(1, spread * LAMP_SPREAD_KEEP + (1 - LAMP_SPREAD_KEEP)) * underCeil
  return Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0
}
/** Metres of width a beam has at its lamp. */
export const LAMP_ROOT = 0.25
/** How much of the beam's thinning with distance is kept: all of it and the far beam is invisible in thin mist. */
export const LAMP_SPREAD_KEEP = 0.65
/**
 * How far a lamp's light carries in the volume, as a multiple of its simulated cone's length: the
 * cone was kept short so its shell stayed near the vehicle; light in the air has no shell.
 */
export const LAMP_REACH_SCALE = 2.5
