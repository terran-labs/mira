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
  return froxelGridSized(width, height, n)
}

/** A grid of any size in the same atlas layout: `slices` tiles, eight across. */
export function froxelGridSized(width: number, height: number, slices: number): FroxelGrid {
  const w = Math.max(1, Number.isFinite(width) ? Math.round(width) : 1)
  const h = Math.max(1, Number.isFinite(height) ? Math.round(height) : 1)
  const s = Math.max(1, Number.isFinite(slices) ? Math.round(slices) : 1)
  const tilesX = 8, tilesY = Math.ceil(s / tilesX)
  return { width: w, height: h, slices: s, tilesX, tilesY, atlasWidth: w * tilesX, atlasHeight: h * tilesY }
}

/**
 * The air volume's ends (world/weather/airVolume.ts, #771), metres from the camera, in the same
 * logarithmic spacing as the lamp volume. It reaches the far plane's useful range because a
 * vehicle or a smoke plume kilometres off still takes its air from it; nearer than a few metres
 * the air is too thin to see.
 */
export const AIR_VOLUME_NEAR = 4, AIR_VOLUME_FAR = 16000

const LOG_SPAN = Math.log(FROXEL_FAR / FROXEL_NEAR)

/** Metres from the camera at a depth coordinate `s` (0 at the near end, 1 at the far). */
export function froxelDistance(s: number): number {
  const clamped = Number.isFinite(s) ? Math.min(1, Math.max(0, s)) : 0
  return FROXEL_NEAR * Math.exp(clamped * LOG_SPAN)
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
  if (!Number.isFinite(distance)) return 0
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
export interface FroxelLamp { x: number; y: number; z: number; dx: number; dy: number; dz: number; reach: number; slope: number; r: number; g: number; b: number; waterY?: number; barX?: number; barY?: number; barZ?: number }

/**
 * The share of a lamp's light at a place (px, py, pz): 1 on the beam's axis at the lamp,
 * falling along its length to 0 at its reach and across it to 0 at the cone's edge, and
 * nothing behind the lamp. Never negative, never more than 1, finite for any input.
 */
export function lampShare(lamp: FroxelLamp, px: number, py: number, pz: number): number {
  const rx = px - lamp.x, ry = py - lamp.y, rz = pz - lamp.z
  const along = rx * lamp.dx + ry * lamp.dy + rz * lamp.dz
  if (!(along > 0) || !(lamp.reach > 0) || !(along < lamp.reach)) return 0
  const bx = lamp.barX ?? 0, by = lamp.barY ?? 0, bz = lamp.barZ ?? 0
  const tBar = Math.max(-1, Math.min(1, (rx * bx + ry * by + rz * bz) / Math.max(1e-8, bx * bx + by * by + bz * bz)))
  const offSq = Math.max(0, (rx - tBar * bx) ** 2 + (ry - tBar * by) ** 2 + (rz - tBar * bz) ** 2 - along * along)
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
export const LAMP_SPREAD_KEEP = 0.80
/**
 * How far a lamp's light carries in the volume, as a multiple of its simulated cone's length.
 * Kept close to the spot's own reach so an oncoming vehicle does not project an unoccluded
 * 125 m white-out corridor across the camera (#673).
 */
export const LAMP_REACH_SCALE = 1.25
/**
 * Mist-density saturation ceiling for froxel headlight scattering (extinction per metre, #673).
 * Light mist stays near-linear; dense coastal or valley fog banks saturate here instead of
 * spiking beam brightness 3x to 5x into a screen white-out (matching cones.ts density saturation).
 */
export const FROXEL_LAMP_DENSITY_CAP = 0.0024
/** Metres from the camera over which froxel lamp beams ease in from zero (shields the lens from oncoming beams, #673). */
export const FROXEL_LAMP_EYE_FADE_NEAR = 1.5
export const FROXEL_LAMP_EYE_FADE_FAR = 7.0
/** Per-metre linear radiance soft ceiling for summed froxel lamp emission before sun scattering (#673). */
export const FROXEL_LAMP_EMISSION_CAP = 0.032

/** Saturating mist density for froxel headlight scattering: 0 in clear air, bounded below FROXEL_LAMP_DENSITY_CAP. */
export function froxelLampMistDensity(sigma: number): number {
  if (!(sigma > 0) || !Number.isFinite(sigma)) return 0
  return FROXEL_LAMP_DENSITY_CAP * (1 - Math.exp(-sigma / FROXEL_LAMP_DENSITY_CAP))
}

/** Near-camera eye-relief fade for froxel headlight beams: 0 inside FROXEL_LAMP_EYE_FADE_NEAR, 1 at FROXEL_LAMP_EYE_FADE_FAR+. */
export function froxelLampEyeFade(distance: number): number {
  if (!(distance > FROXEL_LAMP_EYE_FADE_NEAR) || !Number.isFinite(distance)) return 0
  const t = Math.min(1, (distance - FROXEL_LAMP_EYE_FADE_NEAR) / (FROXEL_LAMP_EYE_FADE_FAR - FROXEL_LAMP_EYE_FADE_NEAR))
  return t * t * (3 - 2 * t)
}

/** Hue-preserving per-cell Reinhard shoulder keeping lamp emission luminance strictly below FROXEL_LAMP_EMISSION_CAP. */
export function froxelLampSoftCap(r: number, g: number, b: number, out = { r: 0, g: 0, b: 0 }): { r: number; g: number; b: number } {
  const cr = Number.isFinite(r) && r > 0 ? r : 0
  const cg = Number.isFinite(g) && g > 0 ? g : 0
  const cb = Number.isFinite(b) && b > 0 ? b : 0
  const lum = cr * 0.2126 + cg * 0.7152 + cb * 0.0722
  const scale = 1 / (1 + lum / FROXEL_LAMP_EMISSION_CAP)
  out.r = cr * scale
  out.g = cg * scale
  out.b = cb * scale
  return out
}

/**
 * Pure CPU mirror of the froxel lamp injection equation in froxelFog.ts: per-metre linear
 * in-scattered emission at world point (px, py, pz) viewed from (camX, camY, camZ) through mist
 * density `sigma`. Used by invariant tests to hold headlight visibility and white-out bounds.
 */
export function froxelLampEmission(
  lamps: readonly FroxelLamp[],
  px: number, py: number, pz: number,
  camX: number, camY: number, camZ: number,
  sigma: number, gain: number, forward: number,
  out = { r: 0, g: 0, b: 0 },
): { r: number; g: number; b: number } {
  const dxCam = camX - px, dyCam = camY - py, dzCam = camZ - pz
  const centre = Math.hypot(dxCam, dyCam, dzCam)
  const eyeFade = froxelLampEyeFade(centre)
  const effectiveDensity = froxelLampMistDensity(sigma)
  const gVal = Number.isFinite(gain) && gain > 0 ? gain : 0
  if (!(eyeFade > 0) || !(effectiveDensity > 0) || !(gVal > 0) || lamps.length === 0) {
    out.r = 0; out.g = 0; out.b = 0
    return out
  }
  const invCentre = 1 / centre
  const toEyeX = dxCam * invCentre, toEyeY = dyCam * invCentre, toEyeZ = dzCam * invCentre
  const fVal = Math.min(0.95, Math.max(0, Number.isFinite(forward) ? forward : 0))
  let lr = 0, lg = 0, lb = 0
  for (let i = 0; i < lamps.length; i++) {
    const lamp = lamps[i]
    const share = lampShare(lamp, px, py, pz)
    if (!(share > 0)) continue
    const rx = px - lamp.x, ry = py - lamp.y, rz = pz - lamp.z
    const relLen = Math.hypot(rx, ry, rz)
    const cosine = relLen > 1e-3 ? (rx * toEyeX + ry * toEyeY + rz * toEyeZ) / relLen : 0
    const phase = Math.max(0.05, 1 + fVal * cosine)
    const w = share * phase
    lr += lamp.r * w
    lg += lamp.g * w
    lb += lamp.b * w
  }
  const scale = effectiveDensity * gVal * eyeFade
  return froxelLampSoftCap(lr * scale, lg * scale, lb * scale, out)
}
