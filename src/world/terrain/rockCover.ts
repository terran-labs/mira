/** Terrain rock exposure at a plant root (#1035). Numeric inputs only, shared with the terrain shaders. */
import { wrapDelta } from '../../../shared/wrap'
import { alpineLandscapeEnabled } from './alpineValley'
import { cachedCavity, sampleCavity } from './cavity'
import { zoneTop } from './elevationZones'
import type { TerrainData } from './generate'
import { smoothstep } from './noise'
import { alpineRevision } from './settings'
import { shaderNoise3 } from './snowCover'
import { sampleGrid } from './surface'

export const ROCK_THRESHOLD = 0.45
export const ROCK_THIN_BAND = 0.25
export const ROCK_NOISE = { huge: 0.0025, broad: 0.012, mid: 0.09, fine: 0.7 } as const
export const HIGH_ROCK = { lo: 0.43, hi: 0.69, wander: 36, slopeLo: 0.06, slopeHi: 0.16 } as const
export const PBR_ROCK = {
  lo: 0.085, hi: 0.195, broad: 0.045, mid: 0.046, fine: 0.022, hollow: 0.035, high: 0.82,
} as const
export const SIERRA_ROCK = {
  graniteLo: 0.05, graniteHi: 0.17, lo: 0.029, hi: 0.29, broad: 0.07, mid: 0.055,
  slopeLo: 0.018, slopeHi: 0.12, seam: 38, high: 0.79,
  bankLo: 0.08, bankHi: 2.75, bankMid: 0.53, shoreLo: 0.25, shoreHi: 2.45, shoreMid: 1.9,
} as const
export const ASCENT_ROCK = { lo: 0.13, hi: 0.71 } as const
export const CLIFF = {
  start: 0.16, widen: 0.08, span: 0.22, huge: 0.05, broad: 0.07, mid: 0.05, midBlend: 0.07,
  fine: 0.035, slopeLo: 0.02, slopeHi: 0.12,
} as const
export const BASALT = { min: 0.0001, broad: 0.4, mid: 0.3, base: 0.5, lo: 0.03, hi: 0.2, gain: 0.4 } as const
export const INLAND_WATER_FEATHER = 12

export function cliffStart(blend: number): number { return CLIFF.start - blend * CLIFF.widen }
export function cliffSpan(blend: number): number { return CLIFF.span + blend * 2 * CLIFF.widen }

interface RockOptions {
  pbr: boolean
  cavityOn: boolean
  blend: number
  useF16: boolean
  shift: { x: number; y: number }
  lakes: readonly { x: number; z: number; radius: number; surface: number }[]
  /** Skip noise where even the strongest possible exposure would leave plants untouched. */
  ignoreBelow?: number
}

export type RockField = (x: number, y: number, z: number, ny: number, sea: number) => number

// As in snowCover, allow headroom above unit noise when ruling out whole bands.
const PEAK = 1.25

/** Built once per planting pass. Uses the existing face normal and height, with no per-cell allocations. */
export function terrainRockField(data: TerrainData, opts: RockOptions): RockField {
  const { blend, useF16, shift, lakes, ignoreBelow = 0 } = opts
  const ascent = alpineLandscapeEnabled(data)
  const relief = ascent ? data.settings.alpineRelief : 0
  const granitic = relief === 4
  const sierra = granitic || relief === 3
  const pbr = granitic && opts.pbr
  const zoned = sierra && alpineRevision(data.settings) >= 1
  const top = Math.max(20, zoned ? zoneTop(data) : data.layout.summitHeight)
  const cavity = pbr && opts.cavityOn ? cachedCavity(data) : null
  const lo = cliffStart(blend), hi = lo + cliffSpan(blend)
  const midGain = CLIFF.mid + CLIFF.midBlend * blend
  const wander = (CLIFF.huge + CLIFF.broad + CLIFF.fine) * blend * PEAK
  const pbrRange = (PBR_ROCK.broad + PBR_ROCK.mid + PBR_ROCK.fine) * PEAK

  // The same nearest waterline as material.inlandWaterAt. Most roots are above every lake.
  let highest = -Infinity
  for (const lake of lakes) highest = Math.max(highest, lake.surface)
  function bare(x: number, y: number, z: number, sea: number): number {
    if (y >= highest + 1 && y >= sea + 1) return 1
    let weight = 0, water = sea
    for (let i = 0; i < lakes.length; i++) {
      const lake = lakes[i]
      const dx = wrapDelta(x, lake.x, data.size), dz = wrapDelta(z, lake.z, data.size)
      const d2 = dx * dx + dz * dz
      const reach = lake.radius + INLAND_WATER_FEATHER
      if (d2 >= reach * reach) continue
      const w = 1 - smoothstep(lake.radius, reach, Math.sqrt(d2))
      if (w > weight) { weight = w; water = sea + w * (lake.surface - sea) }
    }
    return smoothstep(0, 1, y - water)
  }

  function noise(x: number, y: number, z: number, k: number): number {
    return shaderNoise3(x * k, y * k, z * k, useF16)
  }

  if (sierra) return (x, y, z, ny, sea) => {
    const slope = 1 - ny, px = x + shift.x, pz = z + shift.y
    const h = HIGH_ROCK, s = SIERRA_ROCK, p = PBR_ROCK
    const highSlope = zoned ? smoothstep(h.slopeLo, h.slopeHi, slope) : 1
    const highPossible = highSlope > 0 && y + h.wander * PEAK > top * h.lo
    const land = bare(x, y, z, sea)
    if (!land && !highPossible) return 0
    let face = 0, broad = 0
    if (pbr) {
      const full = slope - pbrRange >= p.hi
      if (full && land === 1) return 1
      if (!highPossible && smoothstep(p.lo, p.hi, slope + pbrRange + p.hollow) * land <= ignoreBelow) return 0
      if (!full || highPossible) broad = noise(px, y, pz, ROCK_NOISE.broad)
      if (full) face = land
      else {
        const base = slope + broad * p.broad + (cavity ? Math.max(0, sampleCavity(cavity, data.size, data.cell, x, z)) : 0) * p.hollow
        const range = PEAK * (p.mid + p.fine)
        if (base - range >= p.hi) face = land
        else if (smoothstep(p.lo, p.hi, base + range) * land > ignoreBelow) {
          const seam = base + noise(px, y, pz, ROCK_NOISE.mid) * p.mid + noise(px, y, pz, ROCK_NOISE.fine) * p.fine
          face = smoothstep(p.lo, p.hi, seam) * land
        }
      }
    } else {
      if (highPossible) broad = noise(px, y, pz, ROCK_NOISE.broad)
      if (granitic) face = smoothstep(s.graniteLo, s.graniteHi, slope) * land
      else {
        const gain = smoothstep(s.slopeLo, s.slopeHi, slope)
        const range = PEAK * (s.broad + s.mid) * gain
        if (slope - range >= s.hi) face = land
        else if (smoothstep(s.lo, s.hi, slope + range) * land > ignoreBelow) {
          const dx = data.size / 2 - Math.abs(px - data.size * Math.round(px / data.size))
          const dz = data.size / 2 - Math.abs(pz - data.size * Math.round(pz / data.size))
          const inside = smoothstep(0, s.seam, Math.min(dx, dz))
          if (!highPossible) broad = noise(px, y, pz, ROCK_NOISE.broad)
          const seam = (broad * s.broad + noise(px, y, pz, ROCK_NOISE.mid) * s.mid) * inside * gain
          face = smoothstep(s.lo, s.hi, slope + seam) * land
        }
      }
    }
    const high = highPossible ? smoothstep(top * h.lo, top * h.hi, y + broad * h.wander) * highSlope : 0
    const rock = Math.max(face, high * (pbr ? p.high : s.high))
    // Procedural Sierra paints the lake bank over the hillside, including the granite beneath it.
    if (!pbr && rock > 0) {
      const end = granitic ? s.bankHi : s.shoreHi, gain = granitic ? s.bankMid : s.shoreMid
      if (y < end + gain * PEAK) return rock * smoothstep(granitic ? s.bankLo : s.shoreLo, end, y + noise(px, y, pz, ROCK_NOISE.mid) * gain)
    }
    return rock
  }

  return (x, y, z, ny, sea) => {
    const slope = 1 - ny, px = x + shift.x, pz = z + shift.y
    const c = CLIFF, b = BASALT
    const rm = sampleGrid(data, data.volcanic, x, z)
    const sh = smoothstep(c.slopeLo, c.slopeHi, slope)
    const range = wander * sh
    if (slope - midGain * PEAK - range >= hi) return 1
    if (rm <= b.min && !ascent && smoothstep(lo, hi, slope + midGain * PEAK + range) <= ignoreBelow) return 0
    const mid = noise(px, y, pz, ROCK_NOISE.mid)
    const centre = slope + mid * midGain
    const inBand = centre + range > lo && centre - range < hi && range > 0
    const broad = inBand || rm > b.min ? noise(px, y, pz, ROCK_NOISE.broad) : 0
    const edge = inBand ? (noise(px, y, pz, ROCK_NOISE.huge) * c.huge + broad * c.broad
      + noise(px, y, pz, ROCK_NOISE.fine) * c.fine) * blend * sh : 0
    const cliff = smoothstep(lo, hi, centre + edge)
    let basalt = 0
    if (rm > b.min) {
      const amount = rm + (broad * b.broad + mid * b.mid) * blend * rm * (1 - rm) * 4
      basalt = Math.min(1, Math.max(0, amount * (b.base + smoothstep(b.lo, b.hi, slope) * b.gain)))
    }
    const rock = cliff + (1 - cliff) * basalt
    if (!ascent || data.settings.look !== 2) return rock
    const granite = smoothstep(ASCENT_ROCK.lo, ASCENT_ROCK.hi, cliff) * bare(x, y, z, sea)
    return rock + (1 - rock) * granite
  }
}
