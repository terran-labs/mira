/**
 * How much rock the ground is drawn with, for the shaders and the planter alike (#1035).
 *
 * The constants below are the rock rule. The ground shaders (material.ts, graniteRock.ts,
 * alpineAscentMaterial.ts, pbrTerrainPacks.ts) build their masks from them, and `terrainRockField`
 * works the same masks out on the CPU, so grass is kept off exactly the ground that is painted as
 * rock. Change a number here and both move together. No renderer imports.
 *
 * Mirrored as drawn close to the camera: the slope from the normals the shader interpolates over the
 * grid (not the collider's flat faces, which differ for metres round the foot of a wall), the four
 * noise octaves in whichever backend the GPU uses, the seam shift, the baked cavity, the basalt mask,
 * and the waterline of the sea and each inland lake.
 *
 * Where it is simpler than the shader it reads more rock, never less: made pads and their shoulders,
 * the turf that returns over faint procedural granite (sierraTurfedSlope), and snow lying on rock.
 * With the Alpine texture pack the share also counts the other pale stone the surface lays over
 * turf: the grus apron at the foot of a face and the talus of the upper bands. Grass on pale grey
 * ground reads as grass on rock, whatever the layer is called. The apron is taken at its sunlit
 * strength, since the planter cannot follow the sun.
 * Not counted: scree on worlds without the texture pack (it lies inside the cliff's own edge band,
 * where plants already thin), Kalraith's obsidian provinces, and the few centimetres of micro
 * relief that tilt the shaded normal on the highest graphics levels.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { alpineLandscapeEnabled } from './alpineValley'
import { cachedCavity } from './cavity'
import { zoneTop } from './elevationZones'
import type { TerrainData } from './generate'
import { smoothstep } from './noise'
import { alpineRevision } from './settings'
import { shaderNoise3 } from './snowCover'

/** Drawn rock share at which no plant stands (the default of cover.rockThreshold). */
export const ROCK_THRESHOLD = 0.45
/** Share below the threshold over which plants thin out and shorten (the default of cover.rockBand). */
export const ROCK_THIN_BAND = 0.25
/** Noise frequencies, per metre, of the four fields that move the rock's edge. */
export const ROCK_NOISE = { huge: 0.0025, broad: 0.012, mid: 0.09, fine: 0.7 } as const
/** High Sierra ground going over to bare rock, as shares of the top. */
export const HIGH_ROCK = { lo: 0.43, hi: 0.69, wander: 36, slopeLo: 0.06, slopeHi: 0.16 } as const
/** The Alpine texture pack's rock mask (pbrAlpineSurface). */
export const PBR_ROCK = {
  lo: 0.085, hi: 0.195, broad: 0.045, mid: 0.046, fine: 0.022, hollow: 0.035, high: 0.82,
} as const
/** Decomposed granite sand round the foot of every face, as a band of the rock mask (#807). */
export const GRUS = { hi: 0.2, offLo: 0.55, offHi: 0.9, base: 0.55, sun: 0.3, hollow: 0.4, max: 0.75 } as const
/** Talus on mid-steep slopes of the upper bands and the stony fell-field above them, as shares of the top. */
export const TALUS = {
  slopeLo: 0.10, slopeHi: 0.22, steepLo: 0.36, steepHi: 0.52, bandLo: 0.24, bandHi: 0.48, wander: 24,
  hollow: 0.25, fellLo: 0.55, fellHi: 0.72, cliff: 0.35, max: 0.92,
} as const
/** Slope over which the steep granite face is laid over any Sierra ground, its lake banks included. */
export const GRANITE_FACE = { lo: 0.24, hi: 0.43 } as const
/** The procedural Sierra's stone, and the lake bank painted over it. */
export const SIERRA_ROCK = {
  graniteLo: 0.05, graniteHi: 0.17, lo: 0.029, hi: 0.29, broad: 0.07, mid: 0.055,
  slopeLo: 0.018, slopeHi: 0.12, seam: 38, high: 0.79,
  bankLo: 0.08, bankHi: 2.75, bankMid: 0.53, shoreLo: 0.25, shoreHi: 2.45, shoreMid: 1.9,
} as const
/** Alpine Ascent's granite, as a band of the cliff mask. */
export const ASCENT_ROCK = { lo: 0.13, hi: 0.71 } as const
/** Soil to cliff rock on every other world (material.ts ground()). */
export const CLIFF = {
  start: 0.16, widen: 0.08, span: 0.22, huge: 0.05, broad: 0.07, mid: 0.05, midBlend: 0.07,
  fine: 0.035, slopeLo: 0.02, slopeHi: 0.12,
} as const
/** Dark volcanic rock, from the terrain's volcanic mask. */
export const BASALT = { min: 0.0001, broad: 0.4, mid: 0.3, base: 0.5, lo: 0.03, hi: 0.2, gain: 0.4 } as const
/** How far past a lake's radius its waterline still holds, metres, feathering back to the sea's. */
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
  /** False leaves the dark volcanic rock out, for plants that place themselves on it (LayerSpec.ownRockRule). */
  basalt?: boolean
  /** Talus strength as the surface draws it: zones.talus times (0.5 + 0.5 zones.tint). Texture pack only. */
  talus?: number
  /** Solid rock alone: not the grus and talus the texture pack lays round it. */
  solid?: boolean
}

/** Share of the ground drawn as stone (rock, and with the texture pack grus and talus), 0 to 1, at a world point `y` metres high. */
export type RockField = (x: number, y: number, z: number, sea: number) => number

// As in snowCover, allow headroom above unit noise when ruling out whole bands.
const PEAK = 1.25

/** Interpolate the terrain inputs used by the renderer. The returned reader reuses
 * its result object, so consume the values before sampling the next triangle. */
export function terrainTriangle(data: TerrainData, dark = true, cavity: ReturnType<typeof cachedCavity> | null = null) {
  const sample = { slope: 0, basalt: 0, hollow: 0 }
  // The shaded slope, basalt mask and cavity, from the corners of the point's grid triangle: the same
  // triangle, weights and vertex normals as clipmapField.ts gives the shader.
  const n = data.resolution - 1, row = data.resolution, invCell = 1 / data.cell, half = data.size / 2
  const { heights, volcanic } = data, rise = 2 * data.cell
  let nx = 0, ny = 0, nz = 0, rm = 0, hollow = 0
  function corner(ix: number, iz: number, w: number): void {
    if (ix >= n) ix -= n
    if (iz >= n) iz -= n
    const r = iz * row
    const dx = heights[r + (ix > 0 ? ix : n) - 1] - heights[r + (ix + 1 < n ? ix + 1 : 0)]
    const dz = heights[((iz > 0 ? iz : n) - 1) * row + ix] - heights[(iz + 1 < n ? iz + 1 : 0) * row + ix]
    const k = w / Math.sqrt(dx * dx + rise * rise + dz * dz)
    nx += dx * k; ny += rise * k; nz += dz * k
    if (dark) rm += volcanic[r + ix] * w
    if (cavity) hollow += cavity.cavity[iz * n + ix] * w
  }
  return function read(x: number, z: number) {
    const gx = (wrapCoord(x, data.size) + half) * invCell, gz = (wrapCoord(z, data.size) + half) * invCell
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz
    nx = ny = nz = rm = hollow = 0
    if (fx + fz <= 1) {
      corner(ix, iz, 1 - fx - fz); corner(ix + 1, iz, fx); corner(ix, iz + 1, fz)
    } else {
      corner(ix + 1, iz + 1, fx + fz - 1); corner(ix + 1, iz, 1 - fz); corner(ix, iz + 1, 1 - fx)
    }
    sample.slope = 1 - ny / Math.sqrt(nx * nx + ny * ny + nz * nz)
    sample.basalt = rm
    sample.hollow = hollow
    return sample
  }
}

/** Built once per planting pass; no allocation per point, and noise only inside the band where it can matter. */
export function terrainRockField(data: TerrainData, opts: RockOptions): RockField {
  const { blend, useF16, shift, lakes, talus = 0, basalt: dark = true } = opts
  const ascent = alpineLandscapeEnabled(data)
  const relief = ascent ? data.settings.alpineRelief : 0
  const granitic = relief === 4
  const sierra = granitic || relief === 3
  const pbr = granitic && opts.pbr
  // A quarter of the way to the thinning share the apron alone can already reach it.
  const ignoreBelow = (opts.ignoreBelow ?? 0) * (pbr ? 0.25 : 1)
  const zoned = sierra && alpineRevision(data.settings) >= 1
  const top = Math.max(20, zoned ? zoneTop(data) : data.layout.summitHeight)
  const cavity = pbr && opts.cavityOn ? cachedCavity(data) : null

  const read = terrainTriangle(data, dark, cavity)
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

  // What the last sierraRock call found on the way, for the stone laid over it.
  let lastSlope = 0, lastLand = 0, lastFace = 0, lastHighSlope = 0, hollow = 0
  const sierraRock: RockField = (x, y, z, sea) => {
    // One answer for a point and its copy a world width away (#784): the noise is read at the wrapped place.
    x = wrapCoord(x, data.size); z = wrapCoord(z, data.size)
    const sample = read(x, z), slope = sample.slope, px = x + shift.x, pz = z + shift.y
    hollow = sample.hollow
    const h = HIGH_ROCK, s = SIERRA_ROCK, p = PBR_ROCK
    const highSlope = zoned ? smoothstep(h.slopeLo, h.slopeHi, slope) : 1
    const highPossible = highSlope > 0 && y + h.wander * PEAK > top * h.lo
    const land = bare(x, y, z, sea)
    lastSlope = slope; lastLand = land; lastFace = 0; lastHighSlope = highSlope
    if (!land && !highPossible) return 0
    let face = 0, broad = 0
    if (pbr) {
      const full = slope - pbrRange >= p.hi
      if (full && land === 1) { lastFace = 1; return 1 }
      if (!highPossible && slope <= GRANITE_FACE.lo && smoothstep(p.lo, p.hi, slope + pbrRange + p.hollow) * land <= ignoreBelow) return 0
      if (!full || highPossible) broad = noise(px, y, pz, ROCK_NOISE.broad)
      if (full) face = land
      else {
        const base = slope + broad * p.broad + Math.max(0, hollow) * p.hollow
        const range = PEAK * (p.mid + p.fine)
        if (base - range >= p.hi) face = land
        else if (slope > GRANITE_FACE.lo || smoothstep(p.lo, p.hi, base + range) * land > ignoreBelow) {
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
    lastFace = face
    const high = highPossible ? smoothstep(top * h.lo, top * h.hi, y + broad * h.wander) * highSlope : 0
    let rock = Math.max(face, high * (pbr ? p.high : s.high))
    // Procedural Sierra paints the lake bank over the hillside, including the granite beneath it.
    if (!pbr && rock > 0) {
      const end = granitic ? s.bankHi : s.shoreHi, gain = granitic ? s.bankMid : s.shoreMid
      if (y < end + gain * PEAK) rock *= smoothstep(granitic ? s.bankLo : s.shoreLo, end, y + noise(px, y, pz, ROCK_NOISE.mid) * gain)
    }
    // The steep granite face goes on last, over the bank's turf as well.
    if (zoned && granitic && slope > GRANITE_FACE.lo) rock += (1 - rock) * smoothstep(GRANITE_FACE.lo, GRANITE_FACE.hi, slope) * land
    return rock
  }
  if (sierra && (!pbr || opts.solid)) return sierraRock
  // The texture pack lays grus and talus over its turf (pbrAlpineSurface); they count as stone.
  if (pbr) return (x, y, z, sea) => {
    const rock = sierraRock(x, y, z, sea)
    if (rock >= 1) return 1
    const slope = lastSlope, land = lastLand, face = lastFace, hol = Math.max(0, hollow)
    let stone = rock
    const g = GRUS, t = TALUS
    if (rock > 0 && rock < g.offHi) {
      const strength = Math.min(g.max, Math.max(0, g.base + g.sun - hol * g.hollow))
      stone += (1 - stone) * smoothstep(0, g.hi, rock) * (1 - smoothstep(g.offLo, g.offHi, rock)) * strength
    }
    if (talus > 0 && land > 0 && y + t.wander * PEAK > top * t.bandLo) {
      const px = wrapCoord(x, data.size) + shift.x, pz = wrapCoord(z, data.size) + shift.y
      const broad = noise(px, y, pz, ROCK_NOISE.broad), h = HIGH_ROCK
      const scree = smoothstep(t.slopeLo, t.slopeHi, slope) * (1 - smoothstep(t.steepLo, t.steepHi, slope))
        * smoothstep(top * t.bandLo, top * t.bandHi, y + broad * t.wander) * (1 + hol * t.hollow)
      // The wind-scoured part of the fell-field is left out: it follows the snow settings.
      const fell = smoothstep(top * h.lo, top * h.hi, y + broad * h.wander) * lastHighSlope
        * (1 - smoothstep(t.slopeLo, t.slopeHi, slope)) * smoothstep(top * t.fellLo, top * t.fellHi, y)
      const amount = Math.min(t.max, Math.max(scree, fell) * talus * land * (1 - face * t.cliff))
      stone += (1 - stone) * amount
    }
    return stone
  }

  return (x, y, z, sea) => {
    // One answer for a point and its copy a world width away (#784): the noise is read at the wrapped place.
    x = wrapCoord(x, data.size); z = wrapCoord(z, data.size)
    const { slope, basalt: rm } = read(x, z), px = x + shift.x, pz = z + shift.y
    const c = CLIFF, b = BASALT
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
