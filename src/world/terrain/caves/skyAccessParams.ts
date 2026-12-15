/**
 * Sky access (#715): the registry parameters, the falloff curve and the grid type, with no
 * imports beyond the registry, so the shaders (skyAccessNodes.ts) and the grid builder
 * (skyAccess.ts) share them without pulling the terrain generator into the lighting code.
 */
import { defineParam } from '../../../../shared/params'

/**
 * Metres of passage over which the sky's light falls to about a third (1 / e) of what it is at the
 * opening. Larger keeps caves brighter deeper in.
 */
export const caveFalloff = defineParam({
  id: 'light.caveFalloff', label: 'Cave darkness: metres in for the sky light to fall to a third', group: 'Light', scope: 'client',
  // The owner, 15 December 2026, choosing "Medium: dark by about 12 m in" (#715).
  default: 12, min: 1, max: 60, step: 0.5,
})
/** The share of the sky's light left at the very back of the deepest cave. 0 is black but for emissives and headlights. */
export const caveFloor = defineParam({
  id: 'light.caveFloor', label: 'Cave darkness: sky light left deepest in', group: 'Light', scope: 'client',
  default: 0.03, min: 0, max: 1, step: 0.005,
})
/**
 * Whether the daytime cave fill (#602, sunlight bounced in through the mouth) fades with sky access
 * too: 1 fades it like the rest of the sky's light, so deep caves darken at noon; 0 keeps #602's
 * fill at full depth, so the floor stays readable by day whatever the depth. Owner's decision.
 */
export const caveFillFollowsAccess = defineParam({
  id: 'light.caveFillFollowsAccess', label: 'Cave darkness: daytime bounce fades with depth too', group: 'Light', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})

/**
 * The least light a cave's rock ever shows (#715). The owner, 15 December 2026: "you also need to
 * ensure that the walls never go 100% black under any circumstances." A faint cool light on cave
 * rock that scales with neither the night level nor sky access, and not with the rock's own colour
 * either, so black obsidian and basalt keep it too: its displayed brightness is this value through
 * the tone map whatever the exposure, so the shape of a passage always reads, on a phone too. It is
 * strongest where the rock faces the eye, so it shows form rather than a flat glow. 0 turns it off.
 */
export const caveMinimum = defineParam({
  id: 'light.caveMinimum', label: 'Cave walls never go black: least light on cave rock', group: 'Light', scope: 'client',
  default: 0.012, min: 0, max: 0.08, step: 0.001,
})
/** Cool tint of the minimum (unit luminance): moonlit rather than warm, so it never reads as a lamp. */
export const CAVE_MIN_TINT: readonly [number, number, number] = [0.86, 0.98, 1.16]
/** Share of the minimum on rock seen edge-on; rock facing the eye gets all of it. */
export const CAVE_MIN_EDGE = 0.55

/**
 * The minimum's displayed radiance before the tone map (what the screen gets is this through the tone
 * map), as the shader computes it: `minimum * (CAVE_MIN_EDGE + (1 - CAVE_MIN_EDGE) * facing)`, where
 * facing is the cosine between the rock's normal and the view, 0 to 1. The shader adds it as emission
 * divided by the live exposure, so exposure cancels and this is what is shown. Independent of the
 * night level, of sky access and of the rock's albedo by construction.
 */
export function caveMinimumShown(minimum: number, facing: number): number {
  const f = facing < 0 ? 0 : facing > 1 ? 1 : facing
  return Math.max(0, minimum) * (CAVE_MIN_EDGE + (1 - CAVE_MIN_EDGE) * f)
}

/** Sky access at passage distance `d`: exactly 1 at or outside an opening, never rising with `d`. */
export function skyAccess(d: number, falloff: number, floor: number): number {
  const f = floor < 0 ? 0 : floor > 1 ? 1 : floor
  if (!(d > 0)) return 1
  const L = falloff > 1e-3 ? falloff : 1e-3
  return f + (1 - f) * Math.exp(-d / L)
}

/** Grid cell size in metres. Sky access changes over metres, and the texture is filtered. */
export const ACCESS_CELL = 1
/** Rock kept round the carved plan, so walls with relief past the plan still read the passage's value. */
export const ROCK_MARGIN = 6
/** Passage distance written where no opening can be reached (a sealed pocket): deep dark. */
export const ACCESS_SEALED = 250
/** Largest grid side in cells: a cave longer than this is clamped (none is today). */
export const MAX_SIDE = 512
/** A point this far below the hill's surface is under it. Hill skin lies on the surface itself. */
export const ROOF_SKIN = 0.75

/** One cavern's plan grid, in its own (s along, t across) frame. */
export interface AccessGrid {
  /** Placement origin (the entry mouth) and unit direction into the hill, canonical tile metres. */
  x: number
  z: number
  dirX: number
  dirZ: number
  /** Local coordinates of cell (0, 0)'s centre. */
  s0: number
  t0: number
  /** Cells along s and across t. */
  ns: number
  nt: number
  /** Height every roof value is relative to: the placement's mouth floor. */
  baseY: number
  /** Plan centre and radius that holds the whole grid, for picking the caves near the camera. */
  centreX: number
  centreZ: number
  radius: number
  /** Passage distance in metres, row-major (t rows of s). */
  d: Float32Array
  /** The hill's height over each cell, relative to `baseY`. */
  roof: Float32Array
}


/** Bilinear read of a grid layer at fractional cell (fi, fj), clamped to the grid. */
export function sampleGrid(g: AccessGrid, layer: Float32Array, fi: number, fj: number): number {
  fi = fi < 0 ? 0 : fi > g.ns - 1 ? g.ns - 1 : fi
  fj = fj < 0 ? 0 : fj > g.nt - 1 ? g.nt - 1 : fj
  const i0 = Math.min(Math.floor(fi), g.ns - 2 < 0 ? 0 : g.ns - 2), j0 = Math.min(Math.floor(fj), g.nt - 2 < 0 ? 0 : g.nt - 2)
  const i1 = Math.min(i0 + 1, g.ns - 1), j1 = Math.min(j0 + 1, g.nt - 1)
  const fx = fi - i0, fz = fj - j0
  const a = layer[j0 * g.ns + i0], b = layer[j0 * g.ns + i1], c = layer[j1 * g.ns + i0], e = layer[j1 * g.ns + i1]
  return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + e * fx) * fz
}

const _l = { s: 0, t: 0 }
/**
 * Passage distance at a point in tile metres, by one grid, as the shader reads it: 0 outside the
 * grid's plan or above the hill. Callers handle world wrap before this.
 */
export function gridDistanceAt(g: AccessGrid, x: number, y: number, z: number): number {
  const dx = x - g.x, dz = z - g.z
  _l.s = dx * g.dirX + dz * g.dirZ
  _l.t = -dx * g.dirZ + dz * g.dirX
  const fi = (_l.s - g.s0) / ACCESS_CELL, fj = (_l.t - g.t0) / ACCESS_CELL
  if (fi < 0 || fj < 0 || fi > g.ns - 1 || fj > g.nt - 1) return 0
  const roof = sampleGrid(g, g.roof, fi, fj) + g.baseY
  if (y > roof - ROOF_SKIN) return 0
  return sampleGrid(g, g.d, fi, fj)
}

