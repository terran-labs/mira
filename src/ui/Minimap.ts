import { wrapDelta } from '../../shared/wrap'
import { LANDMARK_DEFAULT_COLORS, landmarkTier, type LandmarkKind, type LandmarkTier } from '../../shared/mapParams'
import type { Terrain, TerrainLandmark } from '../world/Terrain'
import type { MapSurface } from '../world/terrain/mapColours'
import { params } from '../../shared/params'
import { activeWhaleSharks } from '../world/water/whaleSharks/active'
import { whaleSharkDrawn } from '../../shared/whaleSharkParams'
import {
  mapBots, mapCutaway, mapFlares, mapHill, mapNorth, mapPlayers, mapPole, mapRim, mapRing, mapSelf, mapUnderground,
  mapSurfBreaks, mapTag, mapWhaleSharks, mapZorb, showLandmark, surfaceIds, surfaceSelection,
} from './minimapLayers'
import { WhaleSharkMarks } from './whaleSharkMarks'
import { MapCutaways } from './mapCutaways'

export { LANDMARK_DEFAULT_COLORS, landmarkTier, type LandmarkKind, type LandmarkTier }

/** What a marker stands for. People and bots are vehicles; a zone is a place (the hill). */
/** A flare: where a Plasma Thunder burst went up, in its shooter's colour, fading. */
export type MapKind = 'person' | 'bot' | 'zone' | 'flare' | 'landmark' | 'surf'
export interface MapEntity {
  x: number; z: number; heading: number
  /** Only the driver's own mark needs an altitude for the roof check. */
  y?: number
  /** The vehicle's own tint, '#rrggbb'. Colour on the map means identity, never kind. */
  color: string
  /** The vehicle's secondary paint: the ridge of a person's mark, to tell similar paints apart. */
  accent?: string
  /** Absent means a person: the safe default is the more prominent mark. */
  kind?: MapKind
  /** Landmark subtype for 3-tier vector iconography and rim hierarchy (#557). */
  landmark?: LandmarkKind
  feature?: TerrainLandmark['feature']
  /** A flare's remaining life, 1 new to 0 gone. */
  fade?: number
  /** Whoever is "it" in Tag. */
  it?: boolean
  zorbed?: boolean
  self?: boolean
}
/** Only filters the marker list the room already permits. */
function markerVisible(kind: MapKind, landmark: LandmarkKind, feature?: TerrainLandmark['feature']): boolean {
  switch (kind) {
    case 'person': return mapPlayers.value
    case 'bot': return mapBots.value
    case 'zone': return mapHill.value
    case 'flare': return mapFlares.value
    case 'landmark': return showLandmark(landmark, feature)
    case 'surf': return mapSurfBreaks.value
  }
}

export function mapPoint(x: number, z: number, size: number, pixels: number): [number, number] {
  return [(x / size + .5) * pixels, (z / size + .5) * pixels]
}
/**
 * Luma (sRGB, 0 to 1) a world's map colours are fitted into, hue and saturation kept. Marks
 * are at least luma .5 with dark outlines, so on pale ice and bright lava alike they stand
 * out from a map no brighter than MAP_LUMA[1].
 */
export const MAP_LUMA = [.16, .55] as const
type MapTerrain = Pick<Terrain, 'size' | 'heightAt' | 'mapColourAt' | 'liquidKindAt'>
/**
 * The map's picture, sampled once per world (and again when its sea changes); drawing marks
 * never resamples. With Terrain.mapColourAt it is the world's own colours under a hillshade
 * (flat liquids shaded gently), fitted into MAP_LUMA. Without it, the brown relief map,
 * with water and lava where the terrain says they are.
 */
export function heightPixels(terrain: MapTerrain, pixels: number, layers?: MapSurface): Uint8ClampedArray {
  const total = pixels * pixels
  const heights = new Float32Array(total)
  const hasMapColour = typeof terrain.mapColourAt === 'function'
  const hasLiquidKind = typeof terrain.liquidKindAt === 'function'
  // Pre-sample liquid classification in pass 1 so pass 2 can limit 4x mapColourAt supersampling
  // strictly to shorelines, liquid boundaries, and steep land slopes instead of uniform interiors.
  const liquids = hasLiquidKind ? new Uint8Array(total) : null
  const invPixels = 1 / pixels, size = terrain.size
  let min = Infinity, max = -Infinity
  for (let z = 0; z < pixels; z++) {
    const wz = ((z + .5) * invPixels - .5) * size
    const row = z * pixels
    for (let x = 0; x < pixels; x++) {
      const wx = ((x + .5) * invPixels - .5) * size
      const value = terrain.heightAt(wx, wz)
      const height = Number.isFinite(value) ? value : 0
      heights[row + x] = height
      if (height < min) min = height
      if (height > max) max = height
      if (liquids) {
        const lk = terrain.liquidKindAt!(wx, wz)
        liquids[row + x] = lk === 'water' ? 1 : lk === 'lava' ? 2 : 0
      }
    }
  }
  const out = new Uint8ClampedArray(total * 4)
  const invSpan = 1 / Math.max(1, max - min), step = size * invPixels
  const invRelief = 1 / (step * 6), q = step * 0.25, inv255 = 1 / 255
  const top = MAP_LUMA[1] / 1.2, lumaLo = MAP_LUMA[0], lumaHi = MAP_LUMA[1]
  const maxIdx = pixels - 1
  const gradThresh = step * 0.75
  for (let z = 0; z < pixels; z++) {
    const wz = ((z + .5) * invPixels - .5) * size
    const row = z * pixels
    const prevRow = (z > 0 ? z - 1 : 0) * pixels
    const nextRow = (z < maxIdx ? z + 1 : maxIdx) * pixels
    const wrapPrevRow = (z > 0 ? z - 1 : maxIdx) * pixels
    const wrapNextRow = (z < maxIdx ? z + 1 : 0) * pixels
    for (let x = 0; x < pixels; x++) {
      const i = row + x, height = (heights[i] - min) * invSpan
      const dx = heights[row + (x < maxIdx ? x + 1 : maxIdx)] - heights[row + (x > 0 ? x - 1 : 0)]
      const dz = heights[nextRow + x] - heights[prevRow + x]
      const relief = layers?.terrain === false ? 0 : (dx + dz) * invRelief, wx = ((x + .5) * invPixels - .5) * size
      const liqCode = liquids ? liquids[i] : 0
      let r: number, g: number, b: number
      if (hasMapColour) {
        // Fit the world's colour into MAP_LUMA first (scaling keeps hue; an even grey lifts
        // black rock, which has none), then shade, so relief survives on dark worlds. Shadows
        // may fall below the band; nothing lit rises above it.
        // Supersample 4x on shorelines, inland liquid edges (wrapped across the seam), and steep
        // land slopes so coastlines stay anti-aliased while uniform land and deep sea take 1 tap.
        const wxm = x > 0 ? x - 1 : maxIdx, wxp = x < maxIdx ? x + 1 : 0
        const shoreline = liquids !== null && (
          liquids[row + wxm] !== liqCode || liquids[row + wxp] !== liqCode
          || liquids[wrapPrevRow + x] !== liqCode || liquids[wrapNextRow + x] !== liqCode
        )
        const steepLand = liqCode === 0 && ((dx < 0 ? -dx : dx) + (dz < 0 ? -dz : dz) > gradThresh)
        if (shoreline || steepLand) {
          const c0 = terrain.mapColourAt!(wx - q, wz - q, layers), c1 = terrain.mapColourAt!(wx + q, wz - q, layers)
          const c2 = terrain.mapColourAt!(wx - q, wz + q, layers), c3 = terrain.mapColourAt!(wx + q, wz + q, layers)
          r = (((c0 >> 16) & 255) + ((c1 >> 16) & 255) + ((c2 >> 16) & 255) + ((c3 >> 16) & 255)) * 0.25
          g = (((c0 >> 8) & 255) + ((c1 >> 8) & 255) + ((c2 >> 8) & 255) + ((c3 >> 8) & 255)) * 0.25
          b = ((c0 & 255) + (c1 & 255) + (c2 & 255) + (c3 & 255)) * 0.25
        } else {
          const c = terrain.mapColourAt!(wx, wz, layers)
          r = (c >> 16) & 255
          g = (c >> 8) & 255
          b = c & 255
        }
        let luma = (.2126 * r + .7152 * g + .0722 * b) * inv255
        // Headroom under the cap, so lit slopes still read brighter on pale worlds.
        if (luma > top) { const fit = top / luma; r *= fit; g *= fit; b *= fit }
        else if (luma < lumaLo) { const lift = (lumaLo - luma) * 255; r += lift; g += lift; b += lift }
        // Ground takes the full hillshade; a liquid surface is flat, so only a hint of the bed.
        const shade = liqCode ? Math.max(.9, Math.min(1.08, 1 + relief * .15)) : Math.max(.45, Math.min(1.3, 1 + relief))
        r *= shade; g *= shade; b *= shade
        luma = (.2126 * r + .7152 * g + .0722 * b) * inv255
        if (luma > lumaHi) { const fit = lumaHi / luma; r *= fit; g *= fit; b *= fit }
      } else {
        const shade = Math.max(.4, Math.min(1.3, .85 + relief))
        if (liqCode) { r = liqCode === 2 ? 190 : 40; g = liqCode === 2 ? 70 : 82; b = liqCode === 2 ? 24 : 112 }
        else { r = (65 + height * 125) * shade; g = (50 + height * 95) * shade; b = (44 + height * 75) * shade }
      }
      const o = i * 4
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255
    }
  }
  return out
}

// Geometry. Marks are laid out in a 320-unit square covering the whole minimap element, so
// every layout scales the same way. The terrain fills the element (the whole planet across
// it); the rim ring sits at RIM of the half width and the band outside it holds the dots.
/** The rim ring's radius as a fraction of the element's half width. CSS: inset 11.5%. */
export const RIM = .77
export const UNITS = 320
const RIM_UNITS = RIM * UNITS / 2
/** Width of the cross-fade either side of the rim, in units. */
const HANDOVER = 10
/** More rim glyphs than this within a quarter of the ring are laid out as an ordered crowd. */
const CROWD = 6
/**
 * How far (radians, about 3 degrees) the marks may be carried by a transform before they are
 * redrawn at the map's new angle. Within it, only their shading's light and the Tag tick lean
 * with the map, too little to see.
 */
const REDRAW_TURN = .05
/** Cap turning 2D canvas redraws to 20 Hz while CSS transforms keep tracking at 60/120 Hz. */
const TURN_REDRAW_MS = 50

/** CIE L* (0..100) to relative luminance (0..1). */
function luminance(lightness: number): number {
  if (lightness > 8) {
    const t = (lightness + 16) * (1 / 116)
    return t * t * t
  }
  return Math.max(0, lightness) * (1 / 903.3)
}
/**
 * How bright a dot beyond the rim is: 1 just past the rim, 0 at the far side of the planet.
 * The fade is linear in perceived lightness (CIE L*), so equal steps of distance read as
 * equal steps of brightness; `markLook` turns that into an opacity.
 */
export function rimFade(distance: number, rimDistance: number, farthest: number): number {
  const u = (distance - rimDistance) / Math.max(1e-6, farthest - rimDistance)
  return 1 - Math.min(1, Math.max(0, u))
}
/**
 * Maximum off-map distance (as a multiple of rimDistance) where Tier 3 minor features still
 * show a faint local rim tick. Past this distance they fade completely to 0 so minor POIs
 * never crowd Tier 1 bases or Tier 2 major landmarks across the planet.
 */
export const TIER3_RIM_RANGE = 1.32

/** Normalize an optional landmark subtype into its canonical kind, tier, and fallback colour. */
export function classifyLandmark(kind: LandmarkKind | undefined): { kind: LandmarkKind; tier: LandmarkTier; defaultColor: string } {
  const resolved: LandmarkKind = kind ?? 'monument'
  return { kind: resolved, tier: landmarkTier(resolved), defaultColor: LANDMARK_DEFAULT_COLORS[resolved] }
}

/**
 * Off-map rim visibility fade (0..1) for a landmark by tier:
 *   Tier 1 (Bases & Sanctuaries): 1.0 planet-wide.
 *   Tier 2 (Major Exploration Landmarks): 0.72..1.0 across the planet.
 *   Tier 3 (Minor Local Features): 0.75 at the rim, fading to 0 at TIER3_RIM_RANGE * rimDistance.
 */
export function landmarkRimFade(tier: LandmarkTier, distance: number, rimDistance: number, farthest: number): number {
  if (tier === 1) return 1
  if (tier === 2) return 0.72 + 0.28 * rimFade(distance, rimDistance, farthest)
  const maxDist = rimDistance * TIER3_RIM_RANGE
  if (distance >= maxDist) return 0
  const u = (distance - rimDistance) / Math.max(1e-6, maxDist - rimDistance)
  return (1 - Math.min(1, Math.max(0, u))) * 0.75
}
export interface MarkLook { radius: number; alpha: number }
/**
 * Size (units) and opacity of a vehicle's mark. Inside the map (`fade` 1) that is its arrow;
 * beyond the rim, its dot at `fade` from `rimFade`. People run from L* 100 down to 38 (still
 * faintly findable at the far side), bots from L* 96 down to 0 (they vanish there).
 */
export function markLook(kind: MapKind, fade: number, out: MarkLook = { radius: 0, alpha: 0 }): MarkLook {
  // A bot's lightness bends up (fade^.7) so the nearest third of the fade stays clearly visible.
  if (kind === 'bot') {
    const bent = fade === 1 ? 1 : fade <= 0 ? 0 : fade ** .7
    out.alpha = luminance(96 * bent); out.radius = 2.2 + .9 * fade
  } else if (kind === 'zone' || kind === 'flare') { out.alpha = 1; out.radius = 4 }
  else if (kind === 'landmark') { out.alpha = 1; out.radius = 6 }
  else if (kind === 'surf') { out.alpha = .85; out.radius = 6 }
  else { out.alpha = luminance(38 + 62 * fade); out.radius = 3.4 + 1.6 * fade }
  return out
}

export interface RimArrowMetrics {
  length: number
  width: number
  auraRadius: number
  auraAlpha: number
  arcAlpha: number
  arcWidth: number
  arcSpan: number
}

/** Alpha gradient stops for the soft glow behind rim arrows (kept subtle over night skies). */
export const RIM_AURA_STOPS = { center: '38', mid: '12', edge: '00' } as const

/**
 * Computes rim-arrow dimensions and glow from linear distance fade (1 at the rim, 0 at farthest)
 * without saturating near the rim, so distant targets visibly shrink as they move farther away.
 */
export function rimArrowMetrics(
  kind: MapKind,
  fade: number,
  m: number,
  px: number,
  crowd = false,
  out: RimArrowMetrics = { length: 0, width: 0, auraRadius: 0, auraAlpha: 0, arcAlpha: 0, arcWidth: 0, arcSpan: 0 },
): RimArrowMetrics {
  const person = kind === 'person'
  const f = Math.min(1, Math.max(0, fade))
  const distScale = 0.36 + 0.64 * f
  const length = (person ? 11.5 : crowd ? 5.8 : 8.5) * m * distScale
  const width = (person ? 3.1 : crowd ? 1.7 : 2.2) * m * distScale
  out.length = length
  out.width = width
  out.auraRadius = length * (person ? 0.85 : 0.7)
  out.auraAlpha = person ? 0.42 : 0.3
  out.arcAlpha = person ? 0.52 : 0.36
  out.arcWidth = (person ? 1.3 : 0.9) * px
  out.arcSpan = person ? 0.024 + 0.08 * f : 0.014 + 0.042 * f
  return out
}
/** Arrow sizes inside the map (units from the centre to the tip). */
export const ARROW = { self: 13.5, person: 11.5, bot: 7 } as const
/** 2D circle radii inside the map when Zorb mode is active (units). */
export const ZORB_DOT = { self: 6.5, person: 5.5, bot: 3.6 } as const

/**
 * Which way the camera looks across the ground, as a game heading (the same angle as a
 * vehicle's: 0 looks north, toward -z, and forward is (-sin h, -cos h)). `q` is the camera's
 * world rotation. Looking level, that is just the forward vector flattened. Pitched toward
 * straight down or up the flattened forward shrinks to nothing, so the camera's up vector
 * fills in: for any camera without roll, forward·cos(pitch) - up·sin(pitch) flattened is
 * exactly the level view direction, at every pitch, so the map neither spins nor flips as
 * the view passes through vertical. Only a heavily rolled camera pointing straight down can
 * leave nothing usable; then the last good heading stands.
 */
export function cameraHeading(q: { x: number; y: number; z: number; w: number }, last: number): number {
  const { x, y, z, w } = q
  const fx = -2 * (x * z + w * y), fy = -2 * (y * z - w * x), fz = -(1 - 2 * (x * x + y * y))
  const ux = 2 * (x * y - w * z), uz = 2 * (y * z + w * x)
  const level = Math.sqrt(Math.max(0, 1 - fy * fy))
  const hx = fx * level - ux * fy, hz = fz * level - uz * fy
  return hx * hx + hz * hz > .0025 && Number.isFinite(hx + hz) ? Math.atan2(-hx, -hz) : last
}
const TWO_PI = Math.PI * 2, INV_TWO_PI = 1 / TWO_PI, INV_FOLLOW_STEP = 1 / .0175
const INV_TWO_HANDOVER = 1 / (2 * HANDOVER)
/** An angle in (-π, π]. */
const wrapAngle = (a: number): number => a - TWO_PI * Math.round(a * INV_TWO_PI)
/**
 * The map's next turn toward the camera's heading. A change of a degree or more is taken at
 * once, so the map never trails the camera; below that the step eases in proportion, which
 * settles the spring camera's hairline wobble without a lag anyone could see.
 */
export function followTurn(current: number, target: number): number {
  const d = wrapAngle(target - current)
  return wrapAngle(current + d * Math.min(1, Math.max(.35, Math.abs(d) * INV_FOLLOW_STEP)))
}
/**
 * A world offset (east `dx`, south `dz`, metres) turned onto the map, where `turn` is the
 * heading at the top of the map: 0 is north up. With the camera facing `turn`, what lies
 * ahead of it is up the map and what lies to its right is to the right.
 */
export function turnOffset(dx: number, dz: number, turn: number, out: { x: number; y: number }): { x: number; y: number } {
  const c = Math.cos(turn), s = Math.sin(turn)
  out.x = dx * c - dz * s; out.y = dx * s + dz * c
  return out
}

export interface MarkPlace { x: number; y: number; distance: number; bearing: number; blend: number }
/**
 * Where a mark goes, relative to the map centre. `dx`, `dz` are the shortest offsets round
 * the planet (wrapDelta). Inside the rim, `blend` is 0 and the mark is an arrow at its true
 * place; past it, `blend` is 1 and the mark is a dot `lane` units outside the rim on the
 * bearing toward the vehicle. Across the rim it slides and cross-fades between the two.
 * `bearing` is screen radians: 0 right, π/2 down. The caller turns the offsets with
 * `turnOffset` first when the map is heading up.
 */
export function placeMark(dx: number, dz: number, unitsPerMetre: number, lane: number, out: MarkPlace): MarkPlace {
  const distance = Math.sqrt(dx * dx + dz * dz), r = distance * unitsPerMetre
  const bearing = Math.atan2(dz, dx)
  const s = Math.min(1, Math.max(0, (r - (RIM_UNITS - HANDOVER)) * INV_TWO_HANDOVER))
  const blend = s * s * (3 - 2 * s)
  const radius = r + blend * (RIM_UNITS + lane - r)
  if (distance > 0) {
    const scale = radius / distance
    out.x = dx * scale; out.y = dz * scale
  } else {
    out.x = radius; out.y = 0
  }
  out.distance = distance; out.bearing = bearing; out.blend = blend
  return out
}

/** The near pole uses the same wrapped projection as other landmarks. */
export function placePole(cx: number, cz: number, size: number, pole: { x: number; z: number } | null, out: MarkPlace): void {
  if (pole) placeMark(wrapDelta(cx, pole.x, size), wrapDelta(cz, pole.z, size), UNITS / size, 0, out)
  else out.blend = 1
}

const parsed = new Map<string, string>()
/**
 * The colour a mark is drawn in: the vehicle's own tint, lifted to at least a readable
 * lightness on the dark map with its hue and saturation kept. Cached per input string.
 */
export function markColor(hex: string | undefined): string {
  const key = hex ?? ''
  let out = parsed.get(key)
  if (out) return out
  const m = /^#?([0-9a-f]{6})$/i.exec(key)
  const v = m ? parseInt(m[1], 16) : 0xc8d0d8
  const r = (v >> 16 & 255) / 255, g = (v >> 8 & 255) / 255, b = (v & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min
  let h = 0, s = 0
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1))
    h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  }
  // Lift HSL lightness, keeping hue and saturation, until the colour reads on the dark map
  // (sRGB luma at least .5). Tints already that bright are kept exactly.
  const hsl = (lightness: number): [number, number, number] => {
    const c = (1 - Math.abs(2 * lightness - 1)) * s, x = c * (1 - Math.abs(h % 2 - 1)), o = lightness - c / 2
    const [rr, gg, bb] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]
    return [rr + o, gg + o, bb + o]
  }
  const luma = (rgb: readonly number[]): number => .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]
  let rgb: number[] = [r, g, b]
  for (let lightness = l; luma(rgb) < .5 && lightness < .95; lightness = Math.min(.95, lightness + .02)) rgb = hsl(Math.max(lightness, l))
  out = '#' + rgb.map(t => Math.round(Math.min(1, Math.max(0, t)) * 255).toString(16).padStart(2, '0')).join('')
  if (parsed.size > 256) parsed.clear()
  parsed.set(key, out)
  return out
}

/** Pooled per-entity state; filled at the network rate, read at the draw rate. */
interface Slot {
  x: number; z: number; heading: number; kind: MapKind; it: boolean; self: boolean; zorbed: boolean
  feature?: TerrainLandmark['feature']
  landmark: LandmarkKind; tier: LandmarkTier
  color: string; shades: readonly string[]; accent: string
  rawColor: string; rawAccent: string | undefined; rawKind: MapKind | undefined; rawLandmark: LandmarkKind | undefined
  place: MarkPlace; look: MarkLook; priority: number; shown: boolean
  /** Distance fade beyond the rim, 1 at the rim, 0 at the far side. */
  fade: number
  /** True when the glyph is part of a crowd on the rim, laid out as an ordered sector. */
  crowd: boolean
  /** A flare's remaining life, 1 new to 0 gone. */
  life: number
}
const newSlot = (): Slot => ({ x: 0, z: 0, heading: 0, kind: 'person', it: false, self: false, zorbed: false, landmark: 'monument', tier: 2, color: '', shades: [], accent: '', rawColor: '', rawAccent: undefined, rawKind: undefined, rawLandmark: undefined, place: { x: 0, y: 0, distance: 0, bearing: 0, blend: 0 }, look: { radius: 0, alpha: 0 }, priority: 0, shown: false, fade: 1, crowd: false, life: 1 })

const IT = '#9dff8a', HAIRLINE = 'rgba(4, 10, 18, .55)'
/** The marks' tight shadow's opacity (Minimap.shadow), and the rim tick's dark edge's, of HAIRLINE. */
const MARK_SHADOW = .3, RIM_EDGE = .8
/** Mix steps from the paint toward black (negative) or white (positive): the facet shades. */
const SHADE_STEPS = [-.42, -.28, -.14, 0, .14, .28, .42]
const shadeCache = new Map<string, readonly string[]>()
/** Seven shades of a '#rrggbb' paint, darkest first; cached so drawing never builds a string. */
export function markShades(hex: string): readonly string[] {
  let out = shadeCache.get(hex)
  if (out) return out
  const v = parseInt(hex.slice(1), 16), c = [v >> 16 & 255, v >> 8 & 255, v & 255]
  out = SHADE_STEPS.map(t => '#' + c.map(ch => Math.round(t < 0 ? ch * (1 + t) : ch + (255 - ch) * t).toString(16).padStart(2, '0')).join(''))
  if (shadeCache.size > 256) shadeCache.clear()
  shadeCache.set(hex, out)
  return out
}

/**
 * A mark's form: an outline and the facets that shade it, in units of its length (tip at
 * y = -1), each facet with the direction its face looks, for the light.
 */
interface Form { outline: readonly number[]; facets: readonly { points: readonly number[]; nx: number; ny: number }[]; ridge?: readonly number[] }
/** Light from the upper left of the screen, as the HUD's own shading reads. */
const LIGHT_X = -.6, LIGHT_Y = -.8
/** The two directions on the comparison sheet: a folded paper dart, and a cut four-facet kite. */
export const FORMS: Record<'dart' | 'kite' | 'bot', Form> = {
  dart: {
    outline: [0, -1, .6, .72, 0, .38, -.6, .72],
    facets: [{ points: [0, -1, 0, .38, -.6, .72], nx: -1, ny: -.25 }, { points: [0, -1, .6, .72, 0, .38], nx: 1, ny: -.25 }],
    ridge: [0, -1, 0, .38],
  },
  kite: {
    outline: [0, -1, .46, .12, 0, .78, -.46, .12],
    facets: [
      { points: [0, -1, 0, .12, -.46, .12], nx: -.7, ny: -.7 }, { points: [0, -1, .46, .12, 0, .12], nx: .7, ny: -.7 },
      { points: [-.46, .12, 0, .12, 0, .78], nx: -.7, ny: .7 }, { points: [0, .12, .46, .12, 0, .78], nx: .7, ny: .7 },
    ],
    ridge: [0, -1, 0, .78],
  },
  // Bots: one flat plate of the same family, smaller and plainer than any person's mark.
  bot: { outline: [0, -1, .62, .7, -.62, .7], facets: [{ points: [0, -1, .62, .7, -.62, .7], nx: 0, ny: 0 }] },
}

export class Minimap {
  private readonly sharkMarks = new WhaleSharkMarks()
  private readonly cutaways = new MapCutaways()
  private readonly sharkPlace: MarkPlace = { x: 0, y: 0, distance: 0, bearing: 0, blend: 0 }
  // Build the side profile once with the map, before play.
  private readonly shark = typeof Path2D === 'undefined' ? null : new Path2D(
    'M-7 0 Q-6 -2 -2 -2 L0 -4.8 L1 -2 Q3 -1.6 4 -.6 L7 -4 L6 0 L7 3.5 L4 .7 Q2 1.8 0 2 L-1 4 L-3 2 Q-7 2 -7 0Z')
  /** Which form people and you are drawn in. 'dart' ships; 'kite' is the alternative shown to the owner. */
  static markStyle: 'dart' | 'kite' = 'dart'
  readonly element = document.createElement('aside')
  private readonly canvas = document.createElement('canvas')
  private readonly marks = document.createElement('canvas')
  private readonly base = document.createElement('canvas')
  /** The rim ring and its east, south and west ticks, which turn with a heading-up map (hud-column.css). */
  private readonly ring = document.createElement('i')
  private readonly pixels = 160
  private readonly stopWatchingLayers: () => void
  private readonly unsubscribe?: () => void
  private readonly resize?: ResizeObserver
  private slots: Slot[] = []
  private count = 0
  private readonly order: number[] = []
  /** Rim glyphs by bearing, reused each draw. */
  private readonly rim: number[] = []
  private self?: MapEntity
  /** Your own mark: white, shaded in neutral greys so its facets read. */
  private readonly selfShades: readonly string[] = ['#8f8f8d', '#a8a8a6', '#bdbdbb', '#d4d4d2', '#e7e7e5', '#f5f5f4', '#ffffff']
  /** Marks grow on small maps so a phone's 96 px map stays legible. Updated on resize, not per draw. */
  private markScale = 1
  /** Units per device pixel on the marks canvas, so hairlines are one device pixel. */
  private px = .5
  private marksK = 2
  /** Cached sprites, cleared on resize: soft shadows by form and size, glows and rim auras by colour. Keys need no string building per draw. */
  private readonly shadows = new Map<number, HTMLCanvasElement>()
  private readonly glows = new Map<string, HTMLCanvasElement>()
  private readonly auras = new Map<string, HTMLCanvasElement>()
  private lastDraw = -Infinity
  private keyChecked = 0
  private baked = 0
  private bakedKey?: string
  private northX = 0
  private northY = 0
  private northR = 0
  private unwatchRatio?: () => void
  /** The heading at the top of the map: 0 when north is up, else the camera's, smoothed. */
  turn = 0
  /** The turn the marks and the N were last drawn at. */
  private drawnTurn = 0
  /** The transforms last written to the terrain and ring, and to the marks, so each is written only on a change. */
  private turned = ''
  private carried = ''
  private viewHeading = 0
  private hasView = false
  private northUp = false
  private readonly northLabel = document.createElement('span')
  private readonly poleLabel = document.createElement('span')
  private pole: { x: number; z: number } | null = null
  private readonly polePlace: MarkPlace = { x: 0, y: 0, distance: 0, bearing: 0, blend: 1 }
  /** The compass label's resting centre and rim radius, measured in CSS pixels. */
  private labelRadius = 0
  private labelX = 0
  private labelY = 0
  private width = 0
  private readonly offset = { x: 0, y: 0 }
  private canvasCtx: CanvasRenderingContext2D | null = null
  private marksCtx: CanvasRenderingContext2D | null = null
  constructor(private readonly terrain: Terrain, parent: HTMLElement) {
    this.element.className = 'shell-minimap'; this.canvas.width = this.canvas.height = this.base.width = this.base.height = this.pixels
    this.marks.className = 'shell-minimap-marks'; this.marks.width = this.marks.height = 2 * UNITS
    this.canvas.setAttribute('role', 'img'); this.describe()
    this.marks.setAttribute('aria-hidden', 'true')
    this.ring.className = 'shell-minimap-ring'; this.ring.setAttribute('aria-hidden', 'true')
    const north = this.northLabel, pole = this.poleLabel
    north.textContent = pole.textContent = 'N'
    north.setAttribute('aria-hidden', 'true'); pole.setAttribute('aria-hidden', 'true')
    pole.style.opacity = '0'
    pole.style.top = pole.style.left = '50%'
    // The vehicle dart stays above the geographic label when both are centred.
    this.element.append(this.canvas, pole, this.marks, north, this.ring); parent.append(this.element)
    // Layout is read only here: on resize, and when the screen's pixel ratio changes (a window
    // moved to another monitor, or zoom), never per draw.
    const fit = (): void => {
      const box = this.element.getBoundingClientRect(), width = box.width
      if (width <= 0) return
      this.markScale = Math.min(1.6, Math.max(1, 160 / width))
      // Draw at the device's own resolution so edges are crisp at 1x, 2x and 3x.
      const device = Math.max(64, Math.round(width * (window.devicePixelRatio || 1)))
      if (this.marks.width !== device) { this.marks.width = this.marks.height = device; this.shadows.clear(); this.glows.clear(); this.auras.clear(); this.marksStyled = false }
      this.px = UNITS / device
      this.marksK = device / UNITS
      // Where the N label rests (north up), measured without the turn, in mark units so
      // glyphs can keep off it; placeNorth turns it round the rim from there.
      const translated = north.style.translate; north.style.translate = ''
      const label = north.getBoundingClientRect(), k = UNITS / width
      north.style.translate = translated
      this.width = width
      if (!this.terrainDirty) this.cutaways.prepare(this.terrain, width)
      this.labelY = label.top + label.height / 2 - box.top - box.height / 2
      this.labelX = label.left + label.width / 2 - box.left - width / 2
      this.labelRadius = Math.hypot(this.labelX, this.labelY)
      this.northR = label.width > 0 ? Math.max(label.width, label.height) / 2 * k : 0
      // The N's offset depends on the size just measured: let the next draw place it again.
      this.turned = ''
      this.turnedQ = NaN
      this.draw()
    }
    if (typeof ResizeObserver !== 'undefined') { this.resize = new ResizeObserver(fit); this.resize.observe(this.element) }
    const watchRatio = (): void => {
      if (typeof matchMedia === 'undefined') return
      const query = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      const changed = (): void => { query.removeEventListener('change', changed); fit(); watchRatio() }
      query.addEventListener('change', changed); this.unwatchRatio = () => query.removeEventListener('change', changed)
    }
    watchRatio()
    // Defer the initial terrain bake until warmTerrain() (entry async pipeline wait) or the first
    // visible draw so cold lobby boot pays zero height/mapColour sampling while the map is hidden.
    this.terrainDirty = true
    this.element.dataset.ring = mapRing.value ? 'on' : 'off'
    this.stopWatchingLayers = params.onChange(id => {
      if (id === 'world.springCaves' && !this.terrainDirty) this.cutaways.prepare(this.terrain, this.width)
      if (!id.startsWith('hud.map')) return
      if (surfaceIds.has(id)) this.terrainDirty = true
      this.describe()
      if (id === mapRing.def.id) this.element.dataset.ring = mapRing.value ? 'on' : 'off'
      this.lastDraw = -Infinity
    })
    this.unsubscribe = terrain.onRegenerate?.(() => { this.terrainDirty = true; this.lastDraw = -Infinity })
  }
  private lastRx = NaN
  private lastRz = NaN
  private terrainDirty = true
  refreshMapAccess(): void {
    this.cutaways.refreshAccess(this.terrain)
    this.lastDraw = -Infinity
    if (this.visible && !this.terrainDirty) this.draw()
  }
  /** True when the offscreen terrain texture still needs baking for the current terrain state. */
  get needsTerrainBake(): boolean { return this.terrainDirty }
  /** Bake the offscreen terrain map ahead of first display (e.g. during async shader warm-up). */
  warmTerrain(): void {
    if (!this.terrainDirty) return
    this.bakeTerrain()
  }
  private bakeTerrain(): void {
    this.terrainDirty = false
    this.bakedKey = this.colourKey(); this.baked = performance.now()
    // The lobby globe projects this same generated summit centre onto its north pole.
    this.pole = this.terrain.summit?.() ?? null
    this.cutaways.prepare(this.terrain, this.width)
    this.lastRx = NaN; this.lastRz = NaN
    const ctx = this.base.getContext('2d')!, data = ctx.createImageData(this.pixels, this.pixels)
    data.data.set(heightPixels(this.terrain, this.pixels, surfaceSelection())); ctx.putImageData(data, 0, 0)
    this.element.dataset.revision = String(Number(this.element.dataset.revision || 0) + 1)
  }
  private regenerate(): void {
    this.bakeTerrain()
    this.draw()
  }
  /** Copied into pooled slots: the caller's list is free to change afterwards. */
  setEntities(entities: readonly MapEntity[]): void {
    let n = 0, changed = false
    for (let ei = 0; ei < entities.length; ei++) {
      const entity = entities[ei]!
      if (entity.self) { this.setSelf(entity); continue }
      if (!Number.isFinite(entity.x) || !Number.isFinite(entity.z) || !Number.isFinite(entity.heading)) continue
      const existed = n < this.count
      const slot = this.slots[n] ?? (this.slots[n] = newSlot()); n++
      const zorbed = Boolean(entity.zorbed)
      if (!existed || slot.zorbed !== zorbed) changed = true
      const kind = entity.kind ?? 'person'
      const landmark: LandmarkKind = entity.landmark ?? 'monument'
      slot.x = entity.x; slot.z = entity.z; slot.heading = entity.heading; slot.zorbed = zorbed
      slot.feature = entity.feature
      slot.kind = kind; slot.it = Boolean(entity.it); slot.self = false
      if (slot.rawKind !== kind || slot.rawColor !== entity.color || slot.rawAccent !== entity.accent || slot.rawLandmark !== entity.landmark) {
        slot.rawKind = kind; slot.rawColor = entity.color; slot.rawAccent = entity.accent; slot.rawLandmark = entity.landmark
        slot.landmark = landmark
        slot.tier = kind === 'landmark' ? landmarkTier(landmark) : 2
        slot.color = kind === 'zone' || kind === 'landmark' || kind === 'surf'
          ? (/^#[0-9a-f]{6}$/i.test(entity.color) ? entity.color : kind === 'landmark' ? LANDMARK_DEFAULT_COLORS[landmark] : kind === 'surf' ? '#4ef2e8' : '#ffb814')
          : markColor(entity.color)
        slot.shades = markShades(slot.color)
        slot.accent = entity.accent ? markColor(entity.accent) : slot.shades[6]
        slot.priority = kind === 'person' ? 0
          : kind === 'zone' || kind === 'flare' ? 1
          : kind === 'landmark' ? (slot.tier === 1 ? 1 : slot.tier === 2 ? 2 : 4)
          : kind === 'bot' ? 3
          : 5
        changed = true
      }
      slot.life = Math.min(1, Math.max(0, entity.fade ?? 1))
    }
    if (n !== this.count) changed = true
    this.count = n
    if (changed) this.lastDraw = -Infinity
  }
  private selfZorbed = false
  setSelf(entity: MapEntity): void {
    const z = Boolean(entity.zorbed)
    if (z !== this.selfZorbed) { this.selfZorbed = z; this.lastDraw = -Infinity }
    this.self = entity
  }
  /** The camera's heading (see cameraHeading), once a frame before update. */
  setView(heading: number): void { if (Number.isFinite(heading)) { this.viewHeading = heading; this.hasView = true } }
  private visible = true
  /** Show or hide the minimap element cleanly (e.g. per-world host setting). */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return
    this.visible = visible
    this.element.hidden = !visible
    if (visible) this.lastDraw = -Infinity
  }
  get isVisible(): boolean { return this.visible }
  /** North up (true) or heading up, the default. */
  setNorthUp(northUp: boolean): void {
    if (northUp === this.northUp) return
    this.northUp = northUp; this.describe()
    // Switching snaps; only the camera's own motion is followed.
    this.turn = northUp ? 0 : this.viewHeading
    this.lastDraw = -Infinity
  }
  private describe(): void {
    const labels = ['Minimap centred on your vehicle.', this.northUp ? 'North is up.' : 'The map turns with the camera.']
    if (mapSelf.value) labels.push('Your marker is white.')
    if (mapCutaway.value) labels.push('Dark channels trace underground passages.')
    if (mapZorb.value) labels.push('Circles mark vehicles in Zorb mode.')
    if (mapRim.value) labels.push('Indicators at the edge point to distant markers.')
    if (mapNorth.value) labels.push('N on the ring marks north.')
    if (mapPole.value) labels.push('N inside the map marks the North Pole.')
    this.canvas.setAttribute('aria-label', labels.join(' '))
  }
  update(knownNow?: number): void {
    const now = knownNow ?? performance.now()
    this.turn = this.northUp || !this.hasView ? 0 : followTurn(this.turn, this.viewHeading)
    if (this.terrainDirty) {
      this.lastDraw = now
      this.draw(now)
      return
    }
    // Every frame the terrain, ticks, N and marks turn by transforms; the marks are redrawn
    // at the new angle only once they have been carried REDRAW_TURN and at most once per
    // TURN_REDRAW_MS, so rapid steering turns keep 60/120 Hz CSS rotation without spamming 2D redraws.
    if (Math.abs(wrapAngle(this.turn - this.drawnTurn)) > REDRAW_TURN && now - this.lastDraw >= TURN_REDRAW_MS) { this.lastDraw = now; this.draw(now) }
    else this.placeNorth()
    // The map's colours follow the sea: a gliding sea level or a freezing sea changes the
    // hook's key. Checked twice a second, rebaked at most once a second while it moves.
    if (now - this.keyChecked > 500) {
      this.keyChecked = now
      const key = this.colourKey()
      if (key !== this.bakedKey && now - this.baked > 1000) this.regenerate()
    }
    if (now - this.lastDraw > 100) { this.lastDraw = now; this.draw(now) }
  }
  /** Changes whenever Terrain.mapColourAt would answer differently; cheap, never bakes. */
  private colourKey(): string | undefined { return this.terrain.mapColourKey?.() }
  /**
   * The world wraps, so the map does too: the player is always at the centre, north is up,
   * and the terrain scrolls under them, repeating at the edges. Everything else is drawn at
   * its nearest image, so a friend just across the seam shows beside you, not a world away.
   * Vehicles past the rim become glyphs on it, on the bearing toward them.
   */
  private draw(now = performance.now()): void {
    if (this.terrainDirty) this.bakeTerrain()
    this.drawnTurn = this.turn
    const ctx = this.canvasCtx ?? (this.canvasCtx = this.canvas.getContext('2d')!), n = this.pixels, size = this.terrain.size
    const me = this.self
    const cx = me && Number.isFinite(me.x) ? me.x : 0, cz = me && Number.isFinite(me.z) ? me.z : 0
    placePole(cx, cz, size, me && mapPole.value ? this.pole : null, this.polePlace)
    this.placeNorth(true)
    const k = this.width > 0 ? UNITS / this.width : 0
    turnOffset(0, -1, this.drawnTurn, this.offset)
    this.northX = this.offset.x * this.labelRadius * k; this.northY = this.offset.y * this.labelRadius * k
    // Where the tile's top left corner lands so that (cx, cz) is at the centre, wrapped into
    // (-n, 0], then the tile is tiled four times to fill the square.
    const invSize = 1 / size
    const px = (cx * invSize + .5) * n, pz = (cz * invSize + .5) * n
    const halfN = n * 0.5
    const rx = Math.round(-((((px - halfN) % n) + n) % n)), rz = Math.round(-((((pz - halfN) % n) + n) % n))
    // Skip all 4 base-map canvas blits when the scrolled tile offset is unchanged (e.g. rotating in place).
    if (rx !== this.lastRx || rz !== this.lastRz) {
      this.lastRx = rx; this.lastRz = rz
      ctx.drawImage(this.base, rx, rz)
      ctx.drawImage(this.base, rx + n, rz)
      ctx.drawImage(this.base, rx, rz + n)
      ctx.drawImage(this.base, rx + n, rz + n)
    }
    this.drawMarks(cx, cz, size, now)
  }
  /**
   * Turn the terrain and the ring's ticks by a CSS transform (the picture is never redrawn
   * to turn it), carry the marks from the angle they were drawn at to this one the same way,
   * and carry both compass and summit labels at the same angle as the terrain.
   *
   * Each transform is set on the element that turns, not as a custom property on the map: a
   * property there restyles the map and everything in it, and a heading-up map turns on almost
   * every frame while the camera moves.
   */
  private turnedQ = NaN
  private carriedQ = NaN
  private marksStyled = false
  private placeNorth(redraw = false): void {
    const turn = this.turn
    const north = this.offset
    const carryDelta = wrapAngle(turn - this.drawnTurn)
    const carryQ = Math.round(carryDelta * 10000)
    const turnQ = Math.round(turn * 10000)
    const turned = turnQ !== this.turnedQ
    if (!redraw && !turned && carryQ === this.carriedQ) return
    // Quantize before string formatting so steady frames allocate zero CSS transform strings.
    if (carryQ !== this.carriedQ) {
      this.carriedQ = carryQ
      const carry = `rotate(${carryDelta.toFixed(4)}rad)`
      if (carry !== this.carried) { this.carried = carry; this.marks.style.transform = carry }
    }
    if (turned) {
      this.turnedQ = turnQ
      const angle = `rotate(${turn.toFixed(4)}rad)`
      if (angle !== this.turned) {
        // CSS rotate() and turnOffset turn the same way: clockwise on screen for a positive angle.
        this.turned = angle
        this.canvas.style.transform = angle; this.ring.style.transform = angle
      }
    }
    const pole = this.polePlace
    if (redraw) {
      // Cross-fade at the rim. Interpolating positions could sweep through the centre
      // during the handoff when the summit is on the opposite bearing from compass north.
      this.northLabel.style.opacity = mapNorth.value ? pole.blend.toFixed(3) : '0'
      this.poleLabel.style.opacity = (1 - pole.blend).toFixed(3)
    }
    if (!redraw && !turned) return
    if (pole.blend > 0) {
      turnOffset(0, -1, turn, north)
      const r = this.labelRadius
      this.northLabel.style.translate = turn === 0 ? '' : `${(north.x * r - this.labelX).toFixed(2)}px ${(north.y * r - this.labelY).toFixed(2)}px`
    }
    if (pole.blend < 1) {
      turnOffset(pole.x, pole.y, turn, north)
      const k = this.width / UNITS
      this.poleLabel.style.translate = `${(north.x * k).toFixed(2)}px ${(north.y * k).toFixed(2)}px`
      // Leave enough of the N visible around the dart on arrival, including on small maps.
      if (redraw) {
        const scale = 1 + Math.max(0, 1 - Math.hypot(pole.x, pole.y) / (2 * ARROW.self * this.markScale))
        this.poleLabel.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`
      }
    }
  }
  private drawMarks(cx: number, cz: number, size: number, now: number): void {
    const ctx = this.marksCtx ?? (this.marksCtx = this.marks.getContext('2d')!), k = this.marksK, m = this.markScale
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.marks.width, this.marks.height)
    ctx.setTransform(k, 0, 0, k, UNITS * 0.5 * k, UNITS * 0.5 * k)
    if (!this.marksStyled) { ctx.lineJoin = 'miter'; ctx.lineCap = 'butt'; this.marksStyled = true }
    this.cutaways.draw(ctx, cx, cz, size, this.turn, UNITS, RIM)
    const unitsPerMetre = UNITS / size, rimDistance = RIM_UNITS * (size * (1 / UNITS)), farthest = size * Math.SQRT1_2
    const halfSize = size * 0.5
    // Lay out, then order by priority (people, the hill, bots; nearer first) without allocating.
    const order = this.order; order.length = 0
    const cosT = Math.cos(this.turn), sinT = Math.sin(this.turn)
    let anyRim = false
    for (let i = 0; i < this.count; i++) {
      const s = this.slots[i]
      if (!markerVisible(s.kind, s.landmark, s.feature)) { s.shown = false; continue }
      // Wrap first (the nearest image round the planet), then turn: turning keeps distances.
      let wdx = s.x - cx, wdz = s.z - cz
      if (wdx > halfSize || wdx < -halfSize) wdx = wrapDelta(cx, s.x, size)
      if (wdz > halfSize || wdz < -halfSize) wdz = wrapDelta(cz, s.z, size)
      placeMark(wdx * cosT - wdz * sinT, wdx * sinT + wdz * cosT, unitsPerMetre, 0, s.place)
      if (!mapRim.value) {
        if (s.place.distance > rimDistance) { s.shown = false; continue }
        s.place.blend = 0
      }
      s.fade = s.kind === 'landmark'
        ? landmarkRimFade(s.tier, s.place.distance, rimDistance, farthest)
        : s.kind === 'zone' || s.kind === 'flare' || s.kind === 'surf'
          ? 1
          : rimFade(s.place.distance, rimDistance, farthest)
      s.crowd = false
      markLook(s.kind, s.fade, s.look)
      if (s.kind === 'landmark') {
        s.look.alpha = s.fade
        s.look.radius = s.tier === 1 ? 8 : s.tier === 3 ? 4 : 6
      }
      s.look.radius *= m; s.shown = s.look.alpha * s.place.blend > .01 || s.place.blend < 1
      if (s.shown && s.place.blend > 0) anyRim = true
      let j = order.length; order.push(i)
      while (j > 0 && this.before(s, this.slots[order[j - 1]])) { order[j] = order[j - 1]; j-- }
      order[j] = i
    }
    if (anyRim) {
      if (this.count > CROWD) this.orderCrowds()
      // Glyphs that would touch slide along the rim, alternating sides, a few widths at most;
      // past that they stack, the higher priority drawn on top.
      for (let a = 0; a < order.length; a++) {
        const s = this.slots[order[a]]
        if (s.kind === 'landmark' || s.kind === 'surf' || s.place.blend <= 0 || !s.shown || s.crowd || !this.collides(a, s)) continue
        const x0 = s.place.x, y0 = s.place.y, radius = Math.sqrt(x0 * x0 + y0 * y0), turn = (2 * s.look.radius + 1.5) / Math.max(1, radius)
        let free = false
        for (let step = 1; step <= 8 && !free; step++) {
          const angle = s.place.bearing + (step % 2 ? 1 : -1) * Math.ceil(step / 2) * turn
          s.place.x = Math.cos(angle) * radius; s.place.y = Math.sin(angle) * radius
          free = !this.collides(a, s)
        }
        if (!free) { s.place.x = x0; s.place.y = y0 }
      }
    }
    this.sharkMarks.update(activeWhaleSharks, mapWhaleSharks.value && whaleSharkDrawn.value > 0)
    for (let i = 0; i < this.sharkMarks.count; i++) {
      const p = this.sharkMarks.points[i]
      const dx = wrapDelta(cx, p.x, size), dz = wrapDelta(cz, p.z, size)
      // Use the landmark projection and its interior fade only. No shark rim glyph.
      const at = placeMark(dx * cosT - dz * sinT, dx * sinT + dz * cosT, unitsPerMetre, 0, this.sharkPlace)
      if (at.distance <= rimDistance) this.drawShark(ctx, at, m)
    }
    for (let a = order.length - 1; a >= 0; a--) { const s = this.slots[order[a]]; if (s.shown) this.drawMark(ctx, s, m, now) }
    const me = this.self
    if (mapSelf.value && me && Number.isFinite(me.x) && Number.isFinite(me.z) && Number.isFinite(me.heading)) {
      const underground = mapUnderground.value && me.y !== undefined && this.terrain.isInsideCavernAt?.(me.x, me.y, me.z)
      if (underground) {
        const circle = me.zorbed && mapZorb.value
        const length = (circle ? ZORB_DOT.self : ARROW.self) * m
        ctx.save()
        if (circle) { ctx.beginPath(); ctx.arc(0, 0, length, 0, Math.PI * 2) }
        else { ctx.rotate(this.turn - me.heading); this.path(ctx, FORMS[Minimap.markStyle].outline, length) }
        ctx.fillStyle = 'rgba(22,17,31,.65)'; ctx.fill()
        ctx.lineWidth = 2 * m; ctx.strokeStyle = '#ffffff'; ctx.stroke()
        ctx.restore()
        if (me.it && mapTag.value) this.itMark(ctx, 0, 0, length + 5 * m, 1)
      } else if (me.zorbed && mapZorb.value) {
        this.dot(ctx, 0, 0, ZORB_DOT.self * m, '#ffffff', 1, 1)
        if (me.it && mapTag.value) this.itMark(ctx, 0, 0, (ZORB_DOT.self + 5) * m, 1)
      } else {
        // Your dart shows your heading against the camera's: straight up when you drive the way it looks.
        this.solid(ctx, FORMS[Minimap.markStyle], 0, 0, me.heading - this.turn, ARROW.self * m, this.selfShades, '#ffffff', 1, 1)
        if (me.it && mapTag.value) this.itMark(ctx, 0, 0, (ARROW.self + 5) * m, 1)
      }
    }
  }
  /**
   * A crowd on the rim reads as a count, not noise: where more than CROWD glyphs fall in a run
   * spanning at most a quarter of the ring, they are spaced evenly through that sector in their
   * bearing order (wider if they need it), and the bots' ticks shorten so people stand out.
   * Single glyphs and small groups are left to the ordinary spreading.
   */
  private orderCrowds(): void {
    const rim = this.rim; rim.length = 0
    for (let i = 0; i < this.count; i++) {
      const s = this.slots[i]
      if (s.kind === 'zone' || s.kind === 'flare' || s.kind === 'landmark' || s.kind === 'surf' || !s.shown || s.place.blend < .5) continue
      let j = rim.length; rim.push(i)
      while (j > 0 && this.slots[rim[j - 1]].place.bearing > s.place.bearing) { rim[j] = rim[j - 1]; j-- }
      rim[j] = i
    }
    const n = rim.length
    if (n <= CROWD) return
    // Start after the widest gap, so a run that crosses the west seam (bearing ±π) stays whole.
    let start = 0, widest = -1
    for (let a = 0; a < n; a++) {
      const gap = (this.slots[rim[(a + 1) % n]].place.bearing - this.slots[rim[a]].place.bearing + Math.PI * 2) % (Math.PI * 2)
      if (gap > widest) { widest = gap; start = (a + 1) % n }
    }
    // Runs: neighbours closer than a sixteenth of the ring belong together.
    let first = 0
    while (first < n) {
      let last = first
      while (last + 1 < n && this.gapAt(start, last) < Math.PI / 8) last++
      const count = last - first + 1, span = this.spanOf(start, first, last)
      if (count > CROWD && span <= Math.PI / 2) this.layCrowd(start, first, last, span)
      first = last + 1
    }
  }
  private at(start: number, k: number): Slot { return this.slots[this.rim[(start + k) % this.rim.length]] }
  private gapAt(start: number, k: number): number {
    return (this.at(start, k + 1).place.bearing - this.at(start, k).place.bearing + Math.PI * 2) % (Math.PI * 2)
  }
  private spanOf(start: number, first: number, last: number): number {
    return (this.at(start, last).place.bearing - this.at(start, first).place.bearing + Math.PI * 2) % (Math.PI * 2)
  }
  private layCrowd(start: number, first: number, last: number, span: number): void {
    const count = last - first + 1, from = this.at(start, first).place.bearing
    let widest = 0
    for (let k = first; k <= last; k++) widest = Math.max(widest, this.at(start, k).look.radius)
    const step = Math.max(span / (count - 1), (2 * widest + 1.5) / RIM_UNITS), centre = from + span / 2
    for (let k = first; k <= last; k++) {
      const s = this.at(start, k), angle = centre + (k - first - (count - 1) / 2) * step, radius = Math.sqrt(s.place.x * s.place.x + s.place.y * s.place.y)
      s.place.x = Math.cos(angle) * radius; s.place.y = Math.sin(angle) * radius; s.crowd = true
    }
  }
  private before(a: Slot, b: Slot): boolean {
    return a.priority !== b.priority ? a.priority < b.priority : a.place.distance < b.place.distance
  }
  /** True if the glyph touches a higher-priority glyph or the N label. */
  private collides(index: number, s: Slot): boolean {
    if (mapNorth.value && this.northR > 0 && this.polePlace.blend > 0) {
      const gap = s.look.radius + this.northR, dx = s.place.x - this.northX, dy = s.place.y - this.northY
      if (dx * dx + dy * dy < gap * gap) return true
    }
    for (let b = 0; b < index; b++) {
      const o = this.slots[this.order[b]]
      if (!o.shown || o.place.blend <= 0) continue
      const gap = s.look.radius + o.look.radius + 1
      const dx = s.place.x - o.place.x, dy = s.place.y - o.place.y
      if (dx * dx + dy * dy < gap * gap) return true
    }
    return false
  }
  private path(ctx: CanvasRenderingContext2D, points: readonly number[], length: number): void {
    ctx.beginPath(); ctx.moveTo(points[0] * length, points[1] * length)
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i] * length, points[i + 1] * length)
    ctx.closePath()
  }
  /** A canvas of `size` device pixels with `paint` drawing into it, centred. Built once per cache entry. */
  private sprite(size: number, paint: (c: CanvasRenderingContext2D, half: number) => void): HTMLCanvasElement {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = Math.max(2, Math.ceil(size))
    paint(canvas.getContext('2d')!, canvas.width / 2)
    return canvas
  }
  /**
   * A tight shadow of a form: the silhouette itself, faint, drawn a device pixel or so below the
   * mark. It does not spread (the owner, 25 November 2026: "I don't think you need a shadow
   * here. At the very least, you should tune it down a lot."); it was the silhouette grown three
   * times, which read as a dark smudge around the arrow.
   */
  private shadow(form: 0 | 1 | 2, length: number): HTMLCanvasElement {
    const devicePx = length / this.px, key = form * 100000 + Math.round(devicePx * 4)
    let canvas = this.shadows.get(key)
    if (!canvas) {
      const outline = [FORMS.dart, FORMS.kite, FORMS.bot][form].outline
      canvas = this.sprite(devicePx * 2.6 + 6, (c, half) => {
        c.translate(half, half); c.fillStyle = '#02070d'
        c.globalAlpha = MARK_SHADOW; c.beginPath()
        c.moveTo(outline[0] * devicePx, outline[1] * devicePx)
        for (let i = 2; i < outline.length; i += 2) c.lineTo(outline[i] * devicePx, outline[i + 1] * devicePx)
        c.closePath(); c.fill()
      })
      this.shadows.set(key, canvas)
    }
    return canvas
  }
  /** A soft radial glow in a colour, 64 device pixels across, scaled where drawn. */
  private glow(colour: string): HTMLCanvasElement {
    let canvas = this.glows.get(colour)
    if (!canvas) {
      canvas = this.sprite(64, (c, half) => {
        const g = c.createRadialGradient(half, half, 0, half, half, half)
        g.addColorStop(0, colour); g.addColorStop(.35, colour + '66'); g.addColorStop(1, colour + '00')
        c.fillStyle = g; c.fillRect(0, 0, half * 2, half * 2)
      })
      this.glows.set(colour, canvas)
    }
    return canvas
  }
  /**
   * A rim glyph's aura: the colour's own soft glow. It had a dark under-halo as well, which the
   * owner read as a dramatic shadow under the arrow (25 November 2026); the glyph's legibility
   * over bright sky and ice now comes from a thin dark edge on the tick (rimGlyph) instead.
   */
  private aura(colour: string): HTMLCanvasElement {
    let canvas = this.auras.get(colour)
    if (!canvas) {
      canvas = this.sprite(64, (c, half) => {
        const g = c.createRadialGradient(half, half, 0, half, half, half * .65)
        g.addColorStop(0, colour + RIM_AURA_STOPS.center); g.addColorStop(.4, colour + RIM_AURA_STOPS.mid); g.addColorStop(1, colour + RIM_AURA_STOPS.edge)
        c.fillStyle = g; c.fillRect(0, 0, half * 2, half * 2)
      })
      this.auras.set(colour, canvas)
    }
    return canvas
  }
  /**
   * A solid, shaded mark: soft shadow below, facets shaded by how they face the light (so
   * the shape keeps its form as it turns), a lighter ridge and a one-device-pixel edge.
   */
  private solid(ctx: CanvasRenderingContext2D, form: Form, x: number, y: number, heading: number, length: number, shades: readonly string[], ridge: string, alpha: number, depth: number): void {
    const shadow = this.shadow(form === FORMS.bot ? 2 : form === FORMS.kite ? 1 : 0, length), half = shadow.width * 0.5 * this.px, rot = -heading
    const cos = Math.cos(rot), sin = Math.sin(rot), k = this.marksK, c = UNITS * 0.5
    const kCos = k * cos, kSin = k * sin, kc = k * c
    ctx.globalAlpha = alpha
    // Rotate about the mark directly (no save and restore): the shadow a touch below, then the mark.
    ctx.setTransform(kCos, kSin, -kSin, kCos, k * (c + x + .4 * this.px * depth), k * (c + y + 1.3 * this.px * depth))
    ctx.drawImage(shadow, -half, -half, half * 2, half * 2)
    ctx.setTransform(kCos, kSin, -kSin, kCos, k * (c + x), k * (c + y))
    const facets = form.facets, isBot = form === FORMS.bot
    for (let fi = 0; fi < facets.length; fi++) {
      const facet = facets[fi]!
      // The facet's face direction on screen, against the light: 0 darkest, 6 lightest.
      const nx = facet.nx * cos - facet.ny * sin, ny = facet.nx * sin + facet.ny * cos
      const lit = isBot ? .55 : (1 + nx * LIGHT_X + ny * LIGHT_Y) * 0.5
      ctx.fillStyle = shades[Math.round(1 + lit * 4.6)]!; this.path(ctx, facet.points, length); ctx.fill()
    }
    if (form.ridge) {
      ctx.strokeStyle = ridge; ctx.globalAlpha = alpha * .9; ctx.lineWidth = 1.2 * this.px
      ctx.beginPath(); ctx.moveTo(form.ridge[0]! * length, form.ridge[1]! * length); ctx.lineTo(form.ridge[2]! * length, form.ridge[3]! * length); ctx.stroke()
      ctx.globalAlpha = alpha
    }
    ctx.strokeStyle = HAIRLINE; ctx.lineWidth = this.px; this.path(ctx, form.outline, length); ctx.stroke()
    ctx.setTransform(k, 0, 0, k, kc, kc); ctx.globalAlpha = 1
  }
  /** A flat 2D circle in the vehicle's own map colour, with a tight drop shadow and hairline edge. */
  private dot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, fill: string, alpha: number, depth: number): void {
    ctx.globalAlpha = alpha * MARK_SHADOW; ctx.fillStyle = '#02070d'
    ctx.beginPath(); ctx.arc(x + .4 * this.px * depth, y + 1.3 * this.px * depth, radius, 0, Math.PI * 2); ctx.fill()
    ctx.globalAlpha = alpha; ctx.fillStyle = fill
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = HAIRLINE; ctx.lineWidth = this.px; ctx.stroke()
    ctx.globalAlpha = 1
  }
  /** Tag's "it": a thin bright ring with a small glow, lighter than a border, unmistakable in green. */
  private itMark(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number): void {
    const glow = this.glow(IT)
    ctx.globalAlpha = alpha * .35; ctx.drawImage(glow, x - r * 1.5, y - r * 1.5, r * 3, r * 3)
    ctx.globalAlpha = alpha; ctx.strokeStyle = IT; ctx.lineWidth = 1.4 * this.px
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke()
    // A small tick above, in screen space, so "it" reads even where the ring crosses another mark.
    ctx.beginPath(); ctx.moveTo(x - r * .28, y - r - r * .34); ctx.lineTo(x, y - r - r * .08); ctx.lineTo(x + r * .28, y - r - r * .34); ctx.stroke()
    ctx.globalAlpha = 1
  }
  /**
   * A vehicle beyond the rim: a luminous tick on the ring pointing out toward it, with a
   * bright core, a soft glow and a trailing arc along the ring whose length and brightness
   * say how near it is. A thin dark edge on the tick keeps it legible over bright sky and ice.
   */
  private readonly rimMetrics: RimArrowMetrics = { length: 0, width: 0, auraRadius: 0, auraAlpha: 0, arcAlpha: 0, arcWidth: 0, arcSpan: 0 }
  private rimGlyph(ctx: CanvasRenderingContext2D, s: Slot, alpha: number, m: number): void {
    const person = s.kind === 'person'
    const metrics = rimArrowMetrics(s.kind, s.fade, m, this.px, s.crowd, this.rimMetrics)
    const base = Math.sqrt(s.place.x * s.place.x + s.place.y * s.place.y)
    const invBase = base > 1e-6 ? 1 / base : 0
    const dx = s.place.x * invBase, dy = s.place.y * invBase
    const angle = s.crowd ? Math.atan2(s.place.y, s.place.x) : s.place.bearing
    const width = metrics.width, length = metrics.length
    const tipX = dx * (base + length), tipY = dy * (base + length)
    const midX = dx * (base + length * .5), midY = dy * (base + length * .5)
    // Subtle glow, then the rim arc, then the tapered tick.
    const aura = this.aura(s.color), ah = metrics.auraRadius
    ctx.globalAlpha = alpha * metrics.auraAlpha; ctx.drawImage(aura, midX - ah, midY - ah, ah * 2, ah * 2)
    const span = metrics.arcSpan
    ctx.globalAlpha = alpha * metrics.arcAlpha; ctx.strokeStyle = s.shades[5]; ctx.lineWidth = metrics.arcWidth
    // Just outside the ring's own line, so the paint is not lost under it.
    ctx.beginPath(); ctx.arc(0, 0, RIM_UNITS + 2.5 * this.px, angle - span, angle + span); ctx.stroke()
    ctx.globalAlpha = alpha; ctx.fillStyle = s.shades[person ? 5 : 4]
    ctx.beginPath(); ctx.moveTo(dx * base - dy * width, dy * base + dx * width); ctx.lineTo(tipX, tipY); ctx.lineTo(dx * base + dy * width, dy * base - dx * width); ctx.closePath(); ctx.fill()
    // A thin dark edge, one device pixel, faint: the tick holds its shape over bright sky and
    // ice without a halo around it.
    ctx.globalAlpha = alpha * RIM_EDGE; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = this.px; ctx.stroke()
    // A bright core: the contrast floor where the paint matches the sky (a red bot on the red
    // planet). A person's is brighter and longer than a bot's.
    {
      ctx.strokeStyle = '#ffffff'; ctx.globalAlpha = alpha * (person ? 1 : .9); ctx.lineWidth = (person ? 1.3 : 1.1) * this.px
      // A bot in the nearest third of the fade gets a longer core: one more step of contrast where it matters.
      const reach = person ? .82 : .82 + .14 * Math.min(1, Math.max(0, (s.fade - 2 / 3) * 3))
      ctx.beginPath(); ctx.moveTo(dx * (base + length * .12), dy * (base + length * .12)); ctx.lineTo(dx * (base + length * reach), dy * (base + length * reach)); ctx.stroke()
    }
    ctx.globalAlpha = 1
    if (s.it && mapTag.value) this.itMark(ctx, midX, midY, length * .75 + 2 * m, alpha)
  }
  /**
   * 3-tier procedural landmark icons inside the minimap (#557), strictly zero allocations:
   *   Tier 1 (`base`, `sanctuary`): ~1.35x architectural 8-point citadel / girih star beacon.
   *   Tier 2 (`shipwreck`, `monument`, `grove`, `cavern`): medium subtype-specific exploration glyphs.
   *   Tier 3 (`spring`, `ramp`, `minor`): ~0.7x compact local pips (ripple ring, directional chevron, diamond).
   */
  private drawLandmarkIcon(ctx: CanvasRenderingContext2D, s: Slot, x: number, y: number, alpha: number, m: number): void {
    const color = s.color
    const kind = s.landmark
    if (kind === 'base' || kind === 'sanctuary') {
      // Tier 1: ~1.35x bright architectural 8-point citadel / diamond-star beacon with dark outline.
      const R = (kind === 'sanctuary' ? 9.6 : 9.4) * m
      const D = (kind === 'sanctuary' ? 7.2 : 6.9) * m * Math.SQRT1_2
      const v = (kind === 'sanctuary' ? 4.4 : 4.2) * m
      // cos(22.5 deg) and sin(22.5 deg) constants for the 8 inner star valleys (zero trig per frame).
      const va = v * 0.9238795, vb = v * 0.3826834
      ctx.globalAlpha = alpha * .52; ctx.drawImage(this.glow(color), x - 14 * m, y - 14 * m, 28 * m, 28 * m)
      ctx.globalAlpha = alpha; ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(x, y - R)
      ctx.lineTo(x + vb, y - va)
      ctx.lineTo(x + D, y - D)
      ctx.lineTo(x + va, y - vb)
      ctx.lineTo(x + R, y)
      ctx.lineTo(x + va, y + vb)
      ctx.lineTo(x + D, y + D)
      ctx.lineTo(x + vb, y + va)
      ctx.lineTo(x, y + R)
      ctx.lineTo(x - vb, y + va)
      ctx.lineTo(x - D, y + D)
      ctx.lineTo(x - va, y + vb)
      ctx.lineTo(x - R, y)
      ctx.lineTo(x - va, y - vb)
      ctx.lineTo(x - D, y - D)
      ctx.lineTo(x - vb, y - va)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .9; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.3 * this.px; ctx.stroke()
      if (kind === 'sanctuary') {
        // Girih inner diamond rosette ring for Arabian Nights Desert Sanctuaries.
        const ir = 4.3 * m
        ctx.globalAlpha = alpha * .92; ctx.strokeStyle = '#fff9de'; ctx.lineWidth = 1.15 * this.px
        ctx.beginPath()
        ctx.moveTo(x, y - ir); ctx.lineTo(x + ir, y); ctx.lineTo(x, y + ir); ctx.lineTo(x - ir, y)
        ctx.closePath(); ctx.stroke()
      } else {
        // Architectural square citadel ring for Space Bases.
        const ir = 3.2 * m
        ctx.globalAlpha = alpha * .92; ctx.strokeStyle = '#e8ffff'; ctx.lineWidth = 1.15 * this.px
        ctx.beginPath()
        ctx.moveTo(x - ir, y - ir); ctx.lineTo(x + ir, y - ir); ctx.lineTo(x + ir, y + ir); ctx.lineTo(x - ir, y + ir)
        ctx.closePath(); ctx.stroke()
      }
      ctx.globalAlpha = alpha; ctx.fillStyle = '#ffffff'
      ctx.beginPath(); ctx.arc(x, y, 2.1 * m, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'shipwreck') {
      // Tier 2: Sunken Wreck hull/anchor chevron glyph.
      ctx.globalAlpha = alpha * .42; ctx.drawImage(this.glow(color), x - 9 * m, y - 9 * m, 18 * m, 18 * m)
      ctx.globalAlpha = alpha; ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(x, y - 6.4 * m)
      ctx.lineTo(x + 5.8 * m, y + 1.2 * m)
      ctx.lineTo(x, y - 1.3 * m)
      ctx.lineTo(x - 5.8 * m, y + 1.2 * m)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .88; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.15 * this.px; ctx.stroke()
      // Anchor shank & lower fluke arc.
      ctx.globalAlpha = alpha * .8; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 2.2 * this.px
      ctx.beginPath(); ctx.moveTo(x, y - 1.2 * m); ctx.lineTo(x, y + 5.0 * m); ctx.stroke()
      ctx.beginPath(); ctx.arc(x, y + 1.8 * m, 3.2 * m, Math.PI * .18, Math.PI * .82); ctx.stroke()
      ctx.globalAlpha = alpha; ctx.strokeStyle = '#e6ffff'; ctx.lineWidth = 1.2 * this.px
      ctx.beginPath(); ctx.moveTo(x, y - 1.2 * m); ctx.lineTo(x, y + 5.0 * m); ctx.stroke()
      ctx.beginPath(); ctx.arc(x, y + 1.8 * m, 3.2 * m, Math.PI * .18, Math.PI * .82); ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.beginPath(); ctx.arc(x, y - 3.0 * m, 1.1 * m, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'grove') {
      // Tier 2: Elder Grove organic dome-cap canopy glyph.
      ctx.globalAlpha = alpha * .42; ctx.drawImage(this.glow(color), x - 9 * m, y - 9 * m, 18 * m, 18 * m)
      // Stem underneath the dome cap.
      ctx.globalAlpha = alpha; ctx.fillStyle = '#c8f8dc'
      ctx.beginPath()
      ctx.moveTo(x - 1.6 * m, y + .4 * m)
      ctx.lineTo(x + 1.6 * m, y + .4 * m)
      ctx.lineTo(x + 2.1 * m, y + 5.4 * m)
      ctx.lineTo(x - 2.1 * m, y + 5.4 * m)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .85; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.05 * this.px; ctx.stroke()
      // Organic domed canopy cap.
      ctx.globalAlpha = alpha; ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(x, y + .6 * m, 6.1 * m, Math.PI, Math.PI * 2)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .88; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.15 * this.px; ctx.stroke()
      ctx.globalAlpha = alpha * .9; ctx.strokeStyle = '#e4ffef'; ctx.lineWidth = 1.1 * this.px
      ctx.beginPath(); ctx.arc(x, y + .3 * m, 3.8 * m, Math.PI * 1.18, Math.PI * 1.82); ctx.stroke()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'cavern') {
      // Tier 2: Cavern / Secret Spring Cave dark-core portal-arch glyph.
      ctx.globalAlpha = alpha * .42; ctx.drawImage(this.glow(color), x - 9 * m, y - 9 * m, 18 * m, 18 * m)
      ctx.globalAlpha = alpha; ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(x, y - .5 * m, 5.6 * m, Math.PI, Math.PI * 2)
      ctx.lineTo(x + 5.6 * m, y + 4.4 * m)
      ctx.lineTo(x - 5.6 * m, y + 4.4 * m)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .9; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.2 * this.px; ctx.stroke()
      // Dark cavern portal mouth cutout + subtle luminous inner glint.
      ctx.globalAlpha = alpha * .96; ctx.fillStyle = '#0d0a1a'
      ctx.beginPath()
      ctx.arc(x, y + .9 * m, 2.7 * m, Math.PI, Math.PI * 2)
      ctx.lineTo(x + 2.7 * m, y + 4.4 * m)
      ctx.lineTo(x - 2.7 * m, y + 4.4 * m)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .85; ctx.fillStyle = '#f2e8ff'
      ctx.beginPath(); ctx.arc(x, y + 1.8 * m, 1.0 * m, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'spring') {
      // Tier 3 (~0.7x): Hot Spring / Oasis concentric glowing ripple ring.
      ctx.globalAlpha = alpha * .34; ctx.drawImage(this.glow(color), x - 6.5 * m, y - 6.5 * m, 13 * m, 13 * m)
      ctx.globalAlpha = alpha * .75; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 2.1 * this.px
      ctx.beginPath(); ctx.arc(x, y, 4.4 * m, 0, Math.PI * 2); ctx.stroke()
      ctx.globalAlpha = alpha * .9; ctx.strokeStyle = color; ctx.lineWidth = 1.15 * this.px
      ctx.beginPath(); ctx.arc(x, y, 4.4 * m, 0, Math.PI * 2); ctx.stroke()
      ctx.globalAlpha = alpha * .42; ctx.fillStyle = color
      ctx.beginPath(); ctx.arc(x, y, 2.2 * m, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = alpha; ctx.fillStyle = '#eaffff'
      ctx.beginPath(); ctx.arc(x, y, 1.05 * m, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'ramp') {
      // Tier 3 (~0.7x): Launch Ramp compact directional chevron pip rotated to ramp heading.
      const k = this.marksK, c = UNITS * 0.5, rot = -(s.heading - this.turn)
      const cos = Math.cos(rot), sin = Math.sin(rot)
      ctx.globalAlpha = alpha * .28; ctx.drawImage(this.glow(color), x - 6 * m, y - 6 * m, 12 * m, 12 * m)
      ctx.setTransform(k * cos, k * sin, -k * sin, k * cos, k * (c + x), k * (c + y))
      ctx.globalAlpha = alpha * .82; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 2.5 * this.px
      ctx.beginPath(); ctx.moveTo(-3.6 * m, 2.4 * m); ctx.lineTo(0, -3.6 * m); ctx.lineTo(3.6 * m, 2.4 * m); ctx.stroke()
      ctx.globalAlpha = alpha * .95; ctx.strokeStyle = color; ctx.lineWidth = 1.4 * this.px
      ctx.beginPath(); ctx.moveTo(-3.6 * m, 2.4 * m); ctx.lineTo(0, -3.6 * m); ctx.lineTo(3.6 * m, 2.4 * m); ctx.stroke()
      ctx.globalAlpha = alpha * .85; ctx.strokeStyle = '#ffe6c4'; ctx.lineWidth = 1.0 * this.px
      ctx.beginPath(); ctx.moveTo(-2.0 * m, 3.6 * m); ctx.lineTo(0, .2 * m); ctx.lineTo(2.0 * m, 3.6 * m); ctx.stroke()
      ctx.setTransform(k, 0, 0, k, k * c, k * c)
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'minor') {
      // Tier 3 (~0.7x): Minor local monolith / overlook compact diamond pip.
      const r = 3.5 * m
      ctx.globalAlpha = alpha * .88; ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .85; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.05 * this.px; ctx.stroke()
      ctx.globalAlpha = alpha * .9; ctx.fillStyle = '#fff5dc'
      ctx.beginPath(); ctx.arc(x, y, .95 * m, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = 1
      return
    }
    // Tier 2 default (`monument`): tall obelisk / arch glyph anchored on a luminous pedestal.
    ctx.globalAlpha = alpha * .45; ctx.drawImage(this.glow(color), x - 9 * m, y - 9 * m, 18 * m, 18 * m)
    ctx.globalAlpha = alpha; ctx.fillStyle = color
    ctx.beginPath(); ctx.arc(x, y + 3.4 * m, 2.1 * m, 0, Math.PI * 2); ctx.fill()
    ctx.globalAlpha = alpha * .85; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = this.px; ctx.stroke()
    ctx.globalAlpha = alpha; ctx.fillStyle = color
    ctx.beginPath()
    ctx.moveTo(x - 3.4 * m, y + 3.2 * m)
    ctx.lineTo(x - 2.0 * m, y - 4.4 * m)
    ctx.lineTo(x, y - 9.0 * m)
    ctx.lineTo(x + 2.0 * m, y - 4.4 * m)
    ctx.lineTo(x + 3.4 * m, y + 3.2 * m)
    ctx.closePath(); ctx.fill()
    ctx.globalAlpha = alpha * .88; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.15 * this.px; ctx.stroke()
    ctx.globalAlpha = alpha * .9; ctx.strokeStyle = '#fff8d6'; ctx.lineWidth = 1.15 * this.px
    ctx.beginPath(); ctx.moveTo(x, y + 1.8 * m); ctx.lineTo(x, y - 6.6 * m); ctx.stroke()
    ctx.globalAlpha = 1
  }
  /**
   * 3-tier off-map rim pointers (#557), strictly zero allocations:
   *   Tier 1 (`base`, `sanctuary`): bold double-chevron / flared beacon pointer (planet-wide).
   *   Tier 2 (`shipwreck`, `monument`, `grove`, `cavern`): distinct medium single rim arrows (planet-wide).
   *   Tier 3 (`spring`, `ramp`, `minor`): subtle compact local rim ticks (clamped by TIER3_RIM_RANGE).
   */
  private drawLandmarkRimArrow(ctx: CanvasRenderingContext2D, s: Slot, alpha: number, m: number): void {
    const rLen = Math.sqrt(s.place.x * s.place.x + s.place.y * s.place.y)
    const dx = rLen > 1e-6 ? s.place.x / rLen : 1, dy = rLen > 1e-6 ? s.place.y / rLen : 0
    const base = RIM_UNITS + 1.5 * this.px
    const maxLen = Math.max(4, UNITS / 2 - base - 2.5)
    const kind = s.landmark
    if (kind === 'base' || kind === 'sanctuary') {
      // Tier 1: Bold double-chevron / flared beacon pointer visible across the entire planet.
      const len = Math.min(17.5 * m, maxLen)
      const midX = dx * (base + len * .55), midY = dy * (base + len * .55), ah = len * .9
      ctx.globalAlpha = alpha * .36; ctx.drawImage(this.aura(s.color), midX - ah, midY - ah, ah * 2, ah * 2)
      const wOuter = 5.4 * m, wMid = 4.2 * m, wNeck = 2.0 * m
      const r0 = base, r22 = base + len * .22, r36 = base + len * .36, r46 = base + len * .46, r100 = base + len
      // Trailing chevron collar.
      ctx.globalAlpha = alpha * .92; ctx.fillStyle = s.color
      ctx.beginPath()
      ctx.moveTo(dx * r0 + dy * wMid, dy * r0 - dx * wMid)
      ctx.lineTo(dx * r22 + dy * wMid, dy * r22 - dx * wMid)
      ctx.lineTo(dx * r36, dy * r36)
      ctx.lineTo(dx * r22 - dy * wMid, dy * r22 + dx * wMid)
      ctx.lineTo(dx * r0 - dy * wMid, dy * r0 + dx * wMid)
      ctx.lineTo(dx * (r0 + len * .12), dy * (r0 + len * .12))
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .85; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.15 * this.px; ctx.stroke()
      // Primary flared beacon arrowhead.
      ctx.globalAlpha = alpha; ctx.fillStyle = s.color
      ctx.beginPath()
      ctx.moveTo(dx * r36 + dy * wNeck, dy * r36 - dx * wNeck)
      ctx.lineTo(dx * r46 + dy * wOuter, dy * r46 - dx * wOuter)
      ctx.lineTo(dx * r100, dy * r100)
      ctx.lineTo(dx * r46 - dy * wOuter, dy * r46 + dx * wOuter)
      ctx.lineTo(dx * r36 - dy * wNeck, dy * r36 + dx * wNeck)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .9; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.25 * this.px; ctx.stroke()
      // Luminous white beacon spine.
      ctx.globalAlpha = alpha * .9; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.45 * this.px
      ctx.beginPath(); ctx.moveTo(dx * (base + len * .18), dy * (base + len * .18)); ctx.lineTo(dx * (base + len * .82), dy * (base + len * .82)); ctx.stroke()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'shipwreck') {
      // Tier 2: Sunken Wreck notched single pointer arrow.
      const len = Math.min(13.5 * m, maxLen)
      const midX = dx * (base + len * .52), midY = dy * (base + len * .52), ah = len * .72
      ctx.globalAlpha = alpha * .26; ctx.drawImage(this.aura(s.color), midX - ah, midY - ah, ah * 2, ah * 2)
      const w = 4.2 * m, r0 = base, r28 = base + len * .28, r100 = base + len
      ctx.globalAlpha = alpha; ctx.fillStyle = s.color
      ctx.beginPath()
      ctx.moveTo(dx * r0 + dy * w, dy * r0 - dx * w)
      ctx.lineTo(dx * r100, dy * r100)
      ctx.lineTo(dx * r0 - dy * w, dy * r0 + dx * w)
      ctx.lineTo(dx * r28, dy * r28)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .86; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.15 * this.px; ctx.stroke()
      ctx.globalAlpha = alpha * .75; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.2 * this.px
      ctx.beginPath(); ctx.moveTo(dx * (base + len * .34), dy * (base + len * .34)); ctx.lineTo(dx * (base + len * .78), dy * (base + len * .78)); ctx.stroke()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'grove') {
      // Tier 2: Elder Grove curved / leaf pointer.
      const len = Math.min(13.0 * m, maxLen)
      const midX = dx * (base + len * .5), midY = dy * (base + len * .5), ah = len * .7
      ctx.globalAlpha = alpha * .26; ctx.drawImage(this.aura(s.color), midX - ah, midY - ah, ah * 2, ah * 2)
      const w1 = 2.6 * m, w2 = 4.1 * m, w3 = 2.5 * m
      const r0 = base, r22 = base + len * .22, r48 = base + len * .48, r76 = base + len * .76, r100 = base + len
      ctx.globalAlpha = alpha; ctx.fillStyle = s.color
      ctx.beginPath()
      ctx.moveTo(dx * r0, dy * r0)
      ctx.lineTo(dx * r22 + dy * w1, dy * r22 - dx * w1)
      ctx.lineTo(dx * r48 + dy * w2, dy * r48 - dx * w2)
      ctx.lineTo(dx * r76 + dy * w3, dy * r76 - dx * w3)
      ctx.lineTo(dx * r100, dy * r100)
      ctx.lineTo(dx * r76 - dy * w3, dy * r76 + dx * w3)
      ctx.lineTo(dx * r48 - dy * w2, dy * r48 + dx * w2)
      ctx.lineTo(dx * r22 - dy * w1, dy * r22 + dx * w1)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .86; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.15 * this.px; ctx.stroke()
      ctx.globalAlpha = alpha * .82; ctx.strokeStyle = '#e4ffef'; ctx.lineWidth = 1.1 * this.px
      ctx.beginPath(); ctx.moveTo(dx * (base + len * .16), dy * (base + len * .16)); ctx.lineTo(dx * (base + len * .8), dy * (base + len * .8)); ctx.stroke()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'cavern') {
      // Tier 2: Cavern / Spring Cave hollow-center pointer.
      const len = Math.min(13.2 * m, maxLen)
      const midX = dx * (base + len * .5), midY = dy * (base + len * .5), ah = len * .72
      ctx.globalAlpha = alpha * .26; ctx.drawImage(this.aura(s.color), midX - ah, midY - ah, ah * 2, ah * 2)
      const w = 4.3 * m, r0 = base, r100 = base + len
      ctx.globalAlpha = alpha; ctx.fillStyle = s.color
      ctx.beginPath()
      ctx.moveTo(dx * r0 + dy * w, dy * r0 - dx * w)
      ctx.lineTo(dx * r100, dy * r100)
      ctx.lineTo(dx * r0 - dy * w, dy * r0 + dx * w)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = alpha * .88; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.15 * this.px; ctx.stroke()
      // Dark hollow portal center cutout.
      const wi = 1.9 * m, ri0 = base + len * .18, ri1 = base + len * .68
      ctx.globalAlpha = alpha * .95; ctx.fillStyle = '#0d0a1a'
      ctx.beginPath()
      ctx.moveTo(dx * ri0 + dy * wi, dy * ri0 - dx * wi)
      ctx.lineTo(dx * ri1, dy * ri1)
      ctx.lineTo(dx * ri0 - dy * wi, dy * ri0 + dx * wi)
      ctx.closePath(); ctx.fill()
      ctx.globalAlpha = 1
      return
    }
    if (kind === 'spring' || kind === 'ramp' || kind === 'minor') {
      // Tier 3: Subtle compact local rim tick (never competes with Tier 1 or Tier 2 across the planet).
      const len = Math.min((kind === 'spring' ? 5.8 : kind === 'ramp' ? 5.6 : 5.0) * m, maxLen)
      const w = (kind === 'ramp' ? 2.1 : 1.9) * m
      const r0 = base, r100 = base + len
      if (kind === 'ramp') {
        ctx.globalAlpha = alpha * .7; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 2.2 * this.px
        ctx.beginPath()
        ctx.moveTo(dx * r0 + dy * w, dy * r0 - dx * w)
        ctx.lineTo(dx * r100, dy * r100)
        ctx.lineTo(dx * r0 - dy * w, dy * r0 + dx * w)
        ctx.stroke()
        ctx.globalAlpha = alpha * .9; ctx.strokeStyle = s.color; ctx.lineWidth = 1.25 * this.px
        ctx.stroke()
      } else {
        ctx.globalAlpha = alpha * .82; ctx.fillStyle = s.color
        ctx.beginPath()
        ctx.moveTo(dx * r0 + dy * w, dy * r0 - dx * w)
        ctx.lineTo(dx * r100, dy * r100)
        ctx.lineTo(dx * r0 - dy * w, dy * r0 + dx * w)
        ctx.closePath(); ctx.fill()
        ctx.globalAlpha = alpha * .75; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = this.px; ctx.stroke()
      }
      ctx.globalAlpha = 1
      return
    }
    // Tier 2 default (`monument`): medium tapered obelisk arrow.
    const len = Math.min(14.0 * m, maxLen)
    const midX = dx * (base + len * .55), midY = dy * (base + len * .55), ah = len * .75
    ctx.globalAlpha = alpha * .28; ctx.drawImage(this.aura(s.color), midX - ah, midY - ah, ah * 2, ah * 2)
    const s14 = 1.4 * m, s40 = 4.0 * m
    const r0 = base, r54 = base + len * .54, r46 = base + len * .46, r100 = base + len
    ctx.globalAlpha = alpha; ctx.fillStyle = s.color
    ctx.beginPath()
    ctx.moveTo(dx * r0 + dy * s14, dy * r0 - dx * s14)
    ctx.lineTo(dx * r54 + dy * s14, dy * r54 - dx * s14)
    ctx.lineTo(dx * r46 + dy * s40, dy * r46 - dx * s40)
    ctx.lineTo(dx * r100, dy * r100)
    ctx.lineTo(dx * r46 - dy * s40, dy * r46 + dx * s40)
    ctx.lineTo(dx * r54 - dy * s14, dy * r54 + dx * s14)
    ctx.lineTo(dx * r0 - dy * s14, dy * r0 + dx * s14)
    ctx.closePath(); ctx.fill()
    ctx.globalAlpha = alpha * .86; ctx.strokeStyle = HAIRLINE; ctx.lineWidth = 1.2 * this.px; ctx.stroke()
    ctx.globalAlpha = alpha * .72; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.25 * this.px
    const r12 = base + len * .12, r78 = base + len * .78
    ctx.beginPath(); ctx.moveTo(dx * r12, dy * r12); ctx.lineTo(dx * r78, dy * r78); ctx.stroke()
    ctx.globalAlpha = 1
  }
  /** Keep the silhouette upright as the map turns. */
  private drawShark(ctx: CanvasRenderingContext2D, at: MarkPlace, m: number): void {
    if (!this.shark) return
    const scale = .85 * m
    ctx.save()
    ctx.translate(at.x, at.y)
    ctx.scale(scale, scale)
    ctx.globalAlpha = 1 - at.blend
    ctx.lineJoin = 'round'
    ctx.strokeStyle = 'rgba(10, 49, 67, .78)'
    ctx.lineWidth = 2
    ctx.stroke(this.shark)
    ctx.fillStyle = '#87fff3'
    ctx.fill(this.shark)
    ctx.restore()
  }

  /** Surf break curl mark rotated to swell heading inside the minimap. */
  private surfWaveMark(ctx: CanvasRenderingContext2D, x: number, y: number, heading: number, color: string, alpha: number, m: number): void {
    const k = this.marksK, c = UNITS * 0.5, rot = -(heading - this.turn)
    const cos = Math.cos(rot), sin = Math.sin(rot)
    ctx.globalAlpha = alpha * .35
    ctx.drawImage(this.glow(color), x - 11 * m, y - 11 * m, 22 * m, 22 * m)
    ctx.setTransform(k * cos, k * sin, -k * sin, k * cos, k * (c + x), k * (c + y))
    ctx.lineCap = 'round'
    for (const yOff of [-2.4 * m, 1.4 * m]) {
      ctx.globalAlpha = alpha * .7
      ctx.strokeStyle = HAIRLINE
      ctx.lineWidth = 2.6 * this.px
      ctx.beginPath()
      ctx.moveTo(-6 * m, yOff + 1.4 * m)
      ctx.quadraticCurveTo(0, yOff - 2.6 * m, 6 * m, yOff + 1.4 * m)
      ctx.stroke()
      ctx.globalAlpha = alpha
      ctx.strokeStyle = yOff < 0 ? '#e6ffff' : color
      ctx.lineWidth = 1.4 * this.px
      ctx.stroke()
    }
    ctx.setTransform(k, 0, 0, k, k * c, k * c)
    ctx.globalAlpha = 1
  }
  /** Aqua ring tick pointing out toward an off-map surf break. */
  private surfRimMark(ctx: CanvasRenderingContext2D, s: Slot, alpha: number, m: number): void {
    const rLen = Math.sqrt(s.place.x * s.place.x + s.place.y * s.place.y)
    const dx = rLen > 1e-6 ? s.place.x / rLen : 1, dy = rLen > 1e-6 ? s.place.y / rLen : 0
    const base = RIM_UNITS + 1.5 * this.px, tipR = base + 6.5 * m, halfW = 3.2 * m
    ctx.globalAlpha = alpha * .75
    ctx.fillStyle = s.color
    ctx.beginPath()
    ctx.moveTo(dx * base - dy * halfW, dy * base + dx * halfW)
    ctx.lineTo(dx * tipR, dy * tipR)
    ctx.lineTo(dx * base + dy * halfW, dy * base - dx * halfW)
    ctx.closePath()
    ctx.fill()
    ctx.strokeStyle = HAIRLINE
    ctx.lineWidth = this.px
    ctx.stroke()
    ctx.globalAlpha = 1
  }
  private drawMark(ctx: CanvasRenderingContext2D, s: Slot, m: number, now: number): void {
    const { x, y, blend } = s.place, inside = 1 - blend, outside = blend * s.look.alpha
    if (s.kind === 'surf') {
      if (inside > .01) this.surfWaveMark(ctx, x, y, s.heading, s.color, inside * .88, m)
      if (outside > .01) this.surfRimMark(ctx, s, outside * .82, m)
      return
    }
    if (s.kind === 'landmark') {
      if (inside > .01) this.drawLandmarkIcon(ctx, s, x, y, inside, s.landmark === 'cavern' && mapCutaway.value ? m * .65 : m)
      if (outside > .01) this.drawLandmarkRimArrow(ctx, s, outside, m)
      return
    }
    if (s.kind === 'zone') {
      // The hill: a place, not a vehicle. A faint disc with a fine ring in its state's colour.
      const r = (7 - 2 * blend) * m
      ctx.globalAlpha = .28; ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = 1; ctx.strokeStyle = s.color; ctx.lineWidth = 1.5 * this.px; ctx.stroke(); return
    }
    if (s.kind === 'flare') {
      // A Plasma Thunder flare: a bright point with rings going out from it, in the shooter's
      // colour, fading over its life. Shown at the rim when it is off the map, like the hill.
      const phase = (now / 900) % 1, r = (3 + 7 * phase) * m
      ctx.globalAlpha = s.life; ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(x, y, 2.6 * m, 0, Math.PI * 2); ctx.fill()
      ctx.globalAlpha = s.life * (1 - phase); ctx.strokeStyle = s.color; ctx.lineWidth = 1.5 * this.px; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke()
      ctx.globalAlpha = 1; return
    }
    const person = s.kind === 'person'
    const zorbed = s.zorbed && mapZorb.value
    if (inside > .01) {
      if (person) {
        // A subtle halo in the vehicle's own paint, where the ring used to be.
        const glow = this.glow(s.color), r = (zorbed ? ZORB_DOT.person * 2.4 : ARROW.person * 1.7) * m
        ctx.globalAlpha = inside * .45; ctx.drawImage(glow, x - r, y - r, r * 2, r * 2)
      }
      if (zorbed) {
        const r = (person ? ZORB_DOT.person : ZORB_DOT.bot) * m
        this.dot(ctx, x, y, r, s.shades[4], inside * (person ? 1 : .85), person ? 1 : .7)
        if (s.it && mapTag.value) this.itMark(ctx, x, y, r + 5 * m, inside)
      } else {
        this.solid(ctx, person ? FORMS[Minimap.markStyle] : FORMS.bot, x, y, s.heading - this.turn, (person ? ARROW.person : ARROW.bot) * m, s.shades, s.accent, inside * (person ? 1 : .85), person ? 1 : .7)
        if (s.it && mapTag.value) this.itMark(ctx, x, y, (person ? ARROW.person + 5 : ARROW.bot + 5) * m, inside)
      }
    }
    if (outside > .01) this.rimGlyph(ctx, s, outside, m)
  }
  dispose(): void { this.stopWatchingLayers(); this.unsubscribe?.(); this.resize?.disconnect(); this.unwatchRatio?.(); this.element.remove() }
}
