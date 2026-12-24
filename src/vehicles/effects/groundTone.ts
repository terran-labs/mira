/**
 * The colour of the ground under a wheel, and the colours of the tyre mark and dust it makes.
 *
 * The owner (16 November 2026): marks and dust take their look from the ground. Ice leaves a
 * pale scuff and throws a little pale spray, never brown; sand a soft trough and plenty of
 * sand coloured dust; grass a darker pressed print and few flecks.
 *
 * The terrain already says what the ground is made of at a point (`terrain.surfaceAt`, one
 * cheap CPU lookup per wheel). Each planet look has one palette (palettes.ts), the same table
 * the terrain shader paints from, so the colour of a surface on a planet is one of 9 x 11
 * values worked out once and cached here. No GPU readback, no extra pass. The patches of
 * colour the shader adds with noise are not reproduced: marks and dust are a shade of the
 * ground's average colour there, which is what the eye compares them with.
 *
 * Plain numbers, linear RGB, no renderer imports, so tests can hold it to the rules.
 */
import { SURFACE_KINDS, type SurfaceKind } from '../../world/terrain/surface'
import { PALETTES, paletteFor } from '../../world/terrain/palettes'
import { applyMarsDustGlow } from '../../world/terrain/marsRegolith'
import {
  BADLANDS_PROVINCE_COLORS,
  KALRAITH_OBSIDIAN_COLORS,
  LOOK_BADLANDS,
  LOOK_KALRAITH,
  badlandsProvinces,
  kalraithObsidianZone,
  type BadlandsProvinces,
} from '../../world/terrain/regionalGeology'

export type RGB = [number, number, number]

// Looks, by index into palettes.ts LOOK_NAMES.
const DESERT = 1, ALPINE = 2

const INV_255 = 1 / 255
const INV_12_92 = 1 / 12.92
const INV_1_055 = 1 / 1.055

function linear(c: number): number { return c <= 0.04045 ? c * INV_12_92 : ((c + 0.055) * INV_1_055) ** 2.4 }
function hexMix(a: number, b: number, t: number, out: RGB): RGB {
  const x0 = linear(((a >> 16) & 255) * INV_255)
  const y0 = linear(((b >> 16) & 255) * INV_255)
  const x1 = linear(((a >> 8) & 255) * INV_255)
  const y1 = linear(((b >> 8) & 255) * INV_255)
  const x2 = linear((a & 255) * INV_255)
  const y2 = linear((b & 255) * INV_255)
  out[0] = x0 + (y0 - x0) * t
  out[1] = x1 + (y1 - x1) * t
  out[2] = x2 + (y2 - x2) * t
  return out
}
export function luminance(c: readonly number[]): number { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }

const cache = new Map<number, RGB>()
const groundFast: (RGB | undefined)[] = new Array(256)
const kindIndexMap: Record<string, number> = Object.create(null)
for (let i = 0; i < SURFACE_KINDS.length; i++) kindIndexMap[SURFACE_KINDS[i]] = i

/** Linear colour of the bare ground of `kind` on planet look `look`, from that look's palette. */
export function groundColour(look: number, kind: SurfaceKind): Readonly<RGB> {
  const ki = kindIndexMap[kind] ?? -1
  const key = look * 16 + ki
  if (key >= 0 && key < 256) {
    const hit = groundFast[key]
    if (hit) return hit
  }
  let c = cache.get(key)
  if (c) return c
  const p = paletteFor(look)
  switch (kind) {
    case 'snow': c = hexMix(p.snow, p.snow, 0, [0, 0, 0]); break
    case 'rock': c = hexMix(p.rockDark, p.rockLight, 0.5, [0, 0, 0]); break
    case 'road': case 'track': c = hexMix(p.roadDark, p.roadLight, 0.5, [0, 0, 0]); break
    // Sand is the ground itself on the desert, a beach anywhere else.
    case 'sand': c = look === DESERT ? hexMix(p.groundDark, p.groundLight, 0.5, [0, 0, 0]) : hexMix(p.shore, p.groundLight, 0.5, [0, 0, 0]); break
    // Alpine tundra and scree above the meadow: part ground, part granite.
    case 'dust': c = look === ALPINE ? hexMix(p.groundDark, p.rockLight, 0.6, [0, 0, 0]) : hexMix(p.groundDark, p.groundLight, 0.5, [0, 0, 0]); break
    default: c = hexMix(p.groundDark, p.groundLight, 0.5, [0, 0, 0])
  }
  if (key >= 0 && key < 256) groundFast[key] = c
  else cache.set(key, c)
  return c
}

/** Number of planet looks, for tests. */
export const LOOK_COUNT = PALETTES.length

/** How a surface tints what a wheel leaves on it, relative to its ground colour. */
export interface Tone {
  /** Brightness relative to the ground: below 1 darker, above 1 lighter. */
  shade: number
  /** Share of the ground's saturation kept: 1 all of it, 0 grey. */
  sat: number
  /** 0..1 pull toward pale blue-white frost (ice and snow). */
  frost: number
  /** 0..1 pull toward a fixed earth brown (torn turf showing soil). */
  earth?: number
  /**
   * 0..1 cool cast: red and green held back against blue by up to COOL, the blue grey of packed
   * or slushy snow lit by the sky (issue 511). Applied after `shade`, so it only ever darkens.
   */
  cool?: number
}

const FROST: RGB = [0.92, 0.97, 1]
const EARTH: RGB = [0.16, 0.1, 0.05]
/** Channel multipliers of a fully cool cast (`Tone.cool`): blue kept, red held back most. */
export const COOL: RGB = [0.86, 0.92, 1]

/** The ground colour toned: desaturated, darkened or lightened, frosted. Writes into `out`. */
export function tone(ground: Readonly<RGB>, t: Tone, out: RGB): RGB {
  const l = luminance(ground)
  const sat = t.sat, shade = t.shade, earth = t.earth, frost = t.frost, cool = t.cool
  let c0 = (l + (ground[0] - l) * sat) * shade
  let c1 = (l + (ground[1] - l) * sat) * shade
  let c2 = (l + (ground[2] - l) * sat) * shade
  if (earth) {
    c0 += (EARTH[0] - c0) * earth
    c1 += (EARTH[1] - c1) * earth
    c2 += (EARTH[2] - c2) * earth
  }
  if (frost) {
    c0 += (FROST[0] - c0) * frost
    c1 += (FROST[1] - c1) * frost
    c2 += (FROST[2] - c2) * frost
  }
  if (cool) {
    c0 *= 1 - (1 - COOL[0]) * cool
    c1 *= 1 - (1 - COOL[1]) * cool
    c2 *= 1 - (1 - COOL[2]) * cool
  }
  out[0] = c0 < 0 ? 0 : c0 > 1 ? 1 : c0
  out[1] = c1 < 0 ? 0 : c1 > 1 ? 1 : c1
  out[2] = c2 < 0 ? 0 : c2 > 1 ? 1 : c2
  return out
}

const toned = new Map<number, RGB>()
const tonedFast: (RGB | undefined)[] = new Array(2048)

/**
 * `tone` of the ground colour of `kind` on `look`, cached, so a wheel's lookup allocates
 * nothing. `table` tells apart tones from different tables (0 marks, 1 dust).
 */
export function surfaceTone(look: number, kind: SurfaceKind, t: Tone, table: number): Readonly<RGB> {
  const k = (table * 64 + look) * 16 + (kindIndexMap[kind] ?? -1)
  if (k >= 0 && k < 2048) {
    let c = tonedFast[k]
    if (!c) { c = tone(groundColour(look, kind), t, [0, 0, 0]); tonedFast[k] = c }
    return c
  }
  let c = toned.get(k)
  if (!c) { c = tone(groundColour(look, kind), t, [0, 0, 0]); toned.set(k, c) }
  return c
}

const ratios = new Map<number, RGB>()
const ratiosFast: (RGB | undefined)[] = new Array(512)
const marsDustFast: (RGB | undefined)[] = new Array(256)

// Precomputed linear regional-province base colours for zero-allocation per-wheel dust matching (#684).
const KALRAITH_OBS_GROUND: Readonly<RGB> = hexMix(KALRAITH_OBSIDIAN_COLORS.groundDark, KALRAITH_OBSIDIAN_COLORS.groundLight, 0.5, [0, 0, 0])
const KALRAITH_OBS_ROCK: Readonly<RGB> = hexMix(KALRAITH_OBSIDIAN_COLORS.rockDark, KALRAITH_OBSIDIAN_COLORS.rockLight, 0.5, [0, 0, 0])
const BADLANDS_ALKALI: Readonly<RGB> = hexMix(BADLANDS_PROVINCE_COLORS.alkaliRim, BADLANDS_PROVINCE_COLORS.alkaliFlat, 0.6, [0, 0, 0])
const BADLANDS_BASALT: Readonly<RGB> = hexMix(BADLANDS_PROVINCE_COLORS.basaltDark, BADLANDS_PROVINCE_COLORS.basaltLight, 0.55, [0, 0, 0])
const BADLANDS_HOODOO: Readonly<RGB> = hexMix(BADLANDS_PROVINCE_COLORS.hoodooOchre, BADLANDS_PROVINCE_COLORS.hoodooCream, 0.45, [0, 0, 0])
// Alpine rev 1 (Sierra lake lane, #762/#794) renders darker olive-emerald turf (#3a4a28..#46552f)
// with brown duff (#4a3f2c) in the meadow and muted olive/lichen fell-field above the tree limit.
const SIERRA_MEADOW: Readonly<RGB> = hexMix(0x3a4a28, 0x484f2d, 0.5, [0, 0, 0])
const SIERRA_TUNDRA: Readonly<RGB> = hexMix(0x525435, 0x6a6b52, 0.5, [0, 0, 0])
const badlandsScratch: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 }
const shoreDustFast: (RGB | undefined)[] = new Array(32)
const dustGroundScratch: RGB = [0, 0, 0]

function shoreColour(look: number): Readonly<RGB> {
  if (look >= 0 && look < 32) {
    let hit = shoreDustFast[look]
    if (!hit) {
      const p = paletteFor(look)
      hit = hexMix(p.shore, p.shore, 0, [0, 0, 0])
      shoreDustFast[look] = hit
    }
    return hit
  }
  const p = paletteFor(look)
  return hexMix(p.shore, p.shore, 0, [0, 0, 0])
}

/**
 * Position-aware bare ground linear RGB for dust plumes (#684).
 *
 * Matches the actual terrain surface beneath the wheel:
 *  - Kalraith (look 0): blends warm rusty Volfana soil with dark charcoal-violet Karaith obsidian glass.
 *  - Badlands (look 6): blends painted terracotta, pale alkali salt flats, dark basalt benches, and golden hoodoos.
 *  - Non-Desert coastal sand (Archipelago, Alpine, etc.): uses pure shore/beach sand rather than mixing with grass.
 *  - All other looks and surfaces: uses the palette's exact surface ground colour.
 */
export function dustGroundColour(
  look: number,
  kind: SurfaceKind,
  x: number,
  z: number,
  worldSize: number,
  out: RGB,
  alpineRev = 0,
): RGB {
  // Alpine rev 1 (#762/#794) draws dark emerald/olive meadow turf and olive-lichen alpine tundra
  // rather than the brighter rev-0 palette average.
  const base = look === ALPINE && alpineRev >= 1 && kind === 'grass'
    ? SIERRA_MEADOW
    : look === ALPINE && alpineRev >= 1 && kind === 'dust'
      ? SIERRA_TUNDRA
      : kind === 'sand' && look !== DESERT
        ? shoreColour(look)
        : groundColour(look, kind)
  out[0] = base[0]; out[1] = base[1]; out[2] = base[2]

  if (kind === 'snow' || kind === 'ice' || kind === 'road') return out

  if (look === LOOK_KALRAITH) {
    if (kind === 'glass') {
      out[0] = KALRAITH_OBS_GROUND[0]; out[1] = KALRAITH_OBS_GROUND[1]; out[2] = KALRAITH_OBS_GROUND[2]
      return out
    }
    const obs = worldSize > 0 ? kalraithObsidianZone(x, z, worldSize) : 0
    if (obs > 0.001) {
      const target = kind === 'rock' ? KALRAITH_OBS_ROCK : KALRAITH_OBS_GROUND
      out[0] += (target[0] - out[0]) * obs
      out[1] += (target[1] - out[1]) * obs
      out[2] += (target[2] - out[2]) * obs
    }
    return out
  }

  if (look === LOOK_BADLANDS && worldSize > 0 && (kind === 'dust' || kind === 'rock' || kind === 'track' || kind === 'sand')) {
    const prov = badlandsProvinces(x, z, worldSize, badlandsScratch)
    out[0] = base[0] * prov.painted + BADLANDS_ALKALI[0] * prov.alkali + BADLANDS_BASALT[0] * prov.basalt + BADLANDS_HOODOO[0] * prov.hoodoo
    out[1] = base[1] * prov.painted + BADLANDS_ALKALI[1] * prov.alkali + BADLANDS_BASALT[1] * prov.basalt + BADLANDS_HOODOO[1] * prov.hoodoo
    out[2] = base[2] * prov.painted + BADLANDS_ALKALI[2] * prov.alkali + BADLANDS_BASALT[2] * prov.basalt + BADLANDS_HOODOO[2] * prov.hoodoo
    return out
  }

  return out
}

/**
 * Resolve final linear RGB dust tint at `(x, z)` from regional terrain albedo, surface tone,
 * and optional Martian iron-oxide glow. Zero allocations.
 */
export function terrainDustColour(
  look: number,
  kind: SurfaceKind,
  x: number,
  z: number,
  worldSize: number,
  style: Tone,
  marsReal: boolean,
  out: RGB,
  alpineRev = 0,
): RGB {
  dustGroundColour(look, kind, x, z, worldSize, dustGroundScratch, alpineRev)
  tone(dustGroundScratch, style, out)
  if (marsReal && (kind === 'dust' || kind === 'track' || kind === 'sand')) {
    applyMarsDustGlow(out, out)
  }
  return out
}

/** Warm sunlit butterscotch iron-oxide dust colour on Mars (issue 486), cached with zero allocation. */
export function marsDustTone(look: number, kind: SurfaceKind, t: Tone): Readonly<RGB> {
  const k = look * 16 + (kindIndexMap[kind] ?? -1)
  if (k >= 0 && k < 256) {
    const hit = marsDustFast[k]
    if (hit) return hit
  }
  const base = surfaceTone(look, kind, t, 3)
  const out = applyMarsDustGlow(base, [0, 0, 0])
  if (k >= 0 && k < 256) marsDustFast[k] = out
  return out
}

/**
 * A tyre mark's authored tone relative to the ground, per channel. RibbonBatch uses the
 * contrast to shade the underlying surface. Darkening is eased on
 * ground that is already dark, down to DARK_KEEP of it on near-black ground, so a mark there
 * does not read as a black stripe. Cached per planet and surface, so a wheel allocates nothing.
 */
export function markRatio(look: number, kind: SurfaceKind, t: Tone, variant = 0): Readonly<RGB> {
  const k = (variant * 16 + look) * 16 + (kindIndexMap[kind] ?? -1)
  if (k >= 0 && k < 512) {
    const hit = ratiosFast[k]
    if (hit) return hit
  }
  let r = ratios.get(k)
  if (r) return r
  const ground = groundColour(look, kind), mark = tone(ground, t, [0, 0, 0]), l = luminance(ground)
  // Linear luminance: 0.02 is very dark soil or obsidian, 0.15 mid soil and meadow.
  const s = Math.min(1, Math.max(0, (l - 0.02) / 0.13)), keep = DARK_KEEP + (1 - DARK_KEEP) * s * s * (3 - 2 * s)
  r = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const q = Math.min(MAX_RATIO, Math.max(0, mark[i] / Math.max(1e-4, ground[i])))
    r[i] = q < 1 ? 1 - (1 - q) * keep : q
  }
  if (k >= 0 && k < 512) ratiosFast[k] = r
  else ratios.set(k, r)
  return r
}
/** Share of a mark's darkening kept on near-black ground. */
export const DARK_KEEP = 0.55
/** Upper limit on the authored mark-to-ground colour ratio. */
export const MAX_RATIO = 1.5
