/**
 * Waves on every liquid body: the one description the physics and the renderer both read.
 *
 * A liquid body is the sea, or an inland lake, pool or river, filled with water or lava. Its
 * surface is its rest height plus a short sum of travelling sines:
 *
 *   h(x, z, t) = rest + shoal(depth) * sum_i a_i sin(kx_i x + kz_i z + phase_i(t))
 *
 * `liquidWaves(body)` returns that list of components, with phases taken at the shared
 * `waterTime()`, and the shoaling numbers. `liquidWaveOffset` and `liquidWaveSpeed` evaluate it
 * on the CPU for buoyancy; the renderer fills its uniforms from the same list, so what floats and
 * what is drawn agree everywhere, on every planet size, for every client on the room clock.
 *
 * Which bodies get which waves:
 *  - a water sea: the wind-driven sea swell from `seaWaves` (two crossfading fans of five
 *    components, 36 m dominant), every component lifting, not only those the old sea grid drew.
 *  - a lava sea and any inland lava: slow, low, heavy swells (`LAVA`), no wind.
 *  - inland water (lakes, pools, rivers): a short wind chop (`INLAND`) scaled by the wind.
 *  - a frozen body has no waves and is not liquid at all (see `LiquidBody.frozen`).
 */
import { worldGravity, worldSeed } from '../../../shared/params'
import { waterSurfHeight } from '../../../shared/water/surfParams'
import { SURF_SHOAL_MIN, evalSurfField, getActiveSurfBreaks, surfBreaksActive, type SurfSample } from '../../../shared/water/surfBreaks'
import { FAN_SECONDS, seaWaves, waterTime, waveScale } from './seaWaves'
import { waterWaveHeight, waterWaveLength, waterWaveTurn } from './params'
import { prevailingWindHeading, prevailingWindStrength, weatherTime, windDirection } from '../weather'

export type LiquidBodyKind = 'sea' | 'inland'

/** What fills a place and how it behaves. */
export interface LiquidBody {
  kind: LiquidBodyKind
  liquid: 'water' | 'lava'
  /**
   * Frozen solid: ground, not liquid. Buoyancy, waves, splashes and submersion ignore it, and
   * the terrain reports no liquid there (`liquidKindAt` null, `liquidHeightAt` -Infinity). The
   * body that freezes must supply its own collider at the ice surface.
   */
  frozen: boolean
  /** Calm water with no waves at all: an open lead in a frozen sea (#892). */
  still?: boolean
}

export interface LiquidWaveComponent {
  kx: number
  kz: number
  /** Metres. */
  amplitude: number
  /** Radians per second of the shared clock. */
  omega: number
  /** Phase now, radians in [0, 2 pi): sin(kx x + kz z + phase). */
  phase: number
}

export interface LiquidWaveField {
  components: LiquidWaveComponent[]
  /** Water depth (m) at which the waves are whole. */
  shoalDepth: number
  /** Share of the waves left in very shallow water, so the shallows still lap. */
  shoalFloor: number
  /** Depth (m) over which the waves fade to nothing at the waterline itself. */
  shoalLip: number
}

/** Every component lifts. Kept as one function so it can follow what the renderer can draw. */
export const isActiveWaveComponent = (_c: LiquidWaveComponent): boolean => true

/** A body's own swell: crest to trough of the whole sum, dominant length and time scale. */
interface BodyWaves { height: number; length: number; timeScale: number; wind: boolean }
/** Lava: slow, heavy swells. A 16 m swell at 0.3 of water's speed rolls past every 7 s or so. */
export const LAVA: BodyWaves = { height: 0.7, length: 16, timeScale: 0.3, wind: false }
/** Inland water: a short chop that rocks a buggy, from calm to whitecaps with the wind. */
export const INLAND: BodyWaves = { height: 0.6, length: 9, timeScale: 1, wind: true }
const COUNT = 4
const RATIO = [1, 0.71, 0.53, 0.38]
const LAVA_ANGLE = [0, 0.9, -0.7, 2.1]
const INLAND_ANGLE = [0, 0.58, -0.48, 1.02]
/** Calm air keeps this small share of wind-driven inland waves. */
export const CALM_WAVES = 0.08

const TAU = Math.PI * 2
const hash = (i: number) => {
  let h = Math.imul(i + 7, 0x9e3779b1) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0
  return ((h ^ (h >>> 13)) >>> 0) / 0x100000000
}

/** Tile width, for wave vectors that repeat across the wrap. Set when a world is built. */
let tileSize = 2048
/**
 * Size the waves to a new world's tile. The fields below are cached by water time and weather
 * sliders, so clear them: the sea's comes from seaWaves, reconfigured alongside (configureWorldWater).
 */
export function configureLiquidWaves(size: number): void {
  tileSize = size
  caches.sea.t = caches.lava.t = caches.inland.t = Number.NaN
}

const usedM = new Int32Array(COUNT)
const usedN = new Int32Array(COUNT)

const RATIO_SUM = RATIO.reduce((a, r) => a + r, 0)
const INV_RATIO_SUM = 1 / RATIO_SUM
const INV_FAN_SECONDS = 1 / FAN_SECONDS

interface FanBasis {
  heading: number
  tile: number
  gravity: number
  hashBias: number
  length: number
  timeScale: number
  kx: Float64Array
  kz: Float64Array
  omega: Float64Array
  phase0: Float64Array
}
const newBasis = (): FanBasis => ({
  heading: Number.NaN, tile: 0, gravity: Number.NaN, hashBias: -1, length: Number.NaN, timeScale: Number.NaN,
  kx: new Float64Array(COUNT), kz: new Float64Array(COUNT), omega: new Float64Array(COUNT), phase0: new Float64Array(COUNT),
})
const fanBases = [newBasis(), newBasis(), newBasis()]
let lastInlandWindStr = Number.NaN, lastInlandWindPow = 0

function addFanComponents(
  b: BodyWaves, out: LiquidWaveField, offset: number, heading: number, angles: readonly number[], scale: number, hashBias: number, t: number, basis: FanBasis,
): void {
  const g = worldGravity.value
  if (
    basis.heading !== heading || basis.tile !== tileSize || basis.gravity !== g
    || basis.hashBias !== hashBias || basis.length !== b.length || basis.timeScale !== b.timeScale
  ) {
    basis.heading = heading; basis.tile = tileSize; basis.gravity = g
    basis.hashBias = hashBias; basis.length = b.length; basis.timeScale = b.timeScale
    const tauOverTile = TAU / tileSize
    let usedLen = 0
    for (let i = 0; i < COUNT; i++) {
      const wanted = b.length * RATIO[i]
      const angle = heading + angles[i]
      const ca = Math.cos(angle), sa = Math.sin(angle)
      // Snap the wave vector to the tile so the surface has no seam on a wrapping planet.
      const tileOverWanted = tileSize / wanted
      let m = Math.round(tileOverWanted * ca)
      let n = Math.round(tileOverWanted * sa)
      if (m === 0 && n === 0) m = 1
      for (;;) {
        let dup = false
        for (let k = 0; k < usedLen; k++) if (usedM[k] === m && usedN[k] === n) { dup = true; break }
        if (!dup) break
        if (Math.abs(ca) > Math.abs(sa)) m += Math.sign(m) || 1
        else n += Math.sign(n) || 1
      }
      usedM[usedLen] = m
      usedN[usedLen] = n
      usedLen++
      const kx = tauOverTile * m
      const kz = tauOverTile * n
      basis.kx[i] = kx
      basis.kz[i] = kz
      basis.omega[i] = Math.sqrt(g * Math.sqrt(kx * kx + kz * kz)) * b.timeScale
      basis.phase0[i] = TAU * hash(i + hashBias)
    }
  }
  const ampBase = (b.height * 0.5) * INV_RATIO_SUM * scale
  for (let i = 0; i < COUNT; i++) {
    const c = (out.components[offset + i] ??= { kx: 0, kz: 0, amplitude: 0, omega: 0, phase: 0 })
    c.kx = basis.kx[i]
    c.kz = basis.kz[i]
    c.amplitude = ampBase * RATIO[i]
    c.omega = basis.omega[i]
    const p = (basis.phase0[i] - c.omega * t) % TAU
    c.phase = p < 0 ? p + TAU : p
  }
}

function bodyField(b: BodyWaves, out: LiquidWaveField, t: number): void {
  if (b.wind) {
    const tw = weatherTime()
    const scaledT = tw * INV_FAN_SECONDS
    const k = Math.floor(scaledT)
    const f = scaledT - k
    const s = f * f * (3 - 2 * f)
    const wStr = prevailingWindStrength()
    if (wStr !== lastInlandWindStr) { lastInlandWindStr = wStr; lastInlandWindPow = Math.pow(wStr, 0.85) }
    const wind = CALM_WAVES + (1 - CALM_WAVES) * lastInlandWindPow
    const turn = waterWaveTurn.value
    addFanComponents(b, out, 0, prevailingWindHeading(k * FAN_SECONDS) + turn, INLAND_ANGLE, wind * (1 - s), 0, t, fanBases[0])
    addFanComponents(b, out, COUNT, prevailingWindHeading((k + 1) * FAN_SECONDS) + turn, INLAND_ANGLE, wind * s, 0, t, fanBases[1])
    out.components.length = COUNT * 2
  } else {
    addFanComponents(b, out, 0, 0, LAVA_ANGLE, 1, 11, t, fanBases[2])
    out.components.length = COUNT
  }
  out.shoalDepth = Math.max(0.5, b.length * 0.1)
  out.shoalFloor = 0.35
  out.shoalLip = 0.3
}

interface FieldCache {
  t: number; k: number; tile: number; wt: number; windStr: number; windDir: number
  grav: number; seed: number; wh: number; wl: number; wturn: number
}
const newCache = (): FieldCache => ({
  t: Number.NaN, k: Number.NaN, tile: 0, wt: Number.NaN, windStr: Number.NaN, windDir: Number.NaN,
  grav: Number.NaN, seed: 0, wh: Number.NaN, wl: Number.NaN, wturn: Number.NaN,
})
const fields = { sea: newField(), lava: newField(), inland: newField() }
const caches = { sea: newCache(), lava: newCache(), inland: newCache() }
function newField(): LiquidWaveField { return { components: [], shoalDepth: 3.6, shoalFloor: 0.35, shoalLip: 0.3 } }

interface PackedWaves {
  count: number
  kx: Float64Array
  kz: Float64Array
  amp: Float64Array
  ampOmega: Float64Array
  phase: Float64Array
}
const MAX_PACKED = 16
const newPacked = (): PackedWaves => ({
  count: 0,
  kx: new Float64Array(MAX_PACKED),
  kz: new Float64Array(MAX_PACKED),
  amp: new Float64Array(MAX_PACKED),
  ampOmega: new Float64Array(MAX_PACKED),
  phase: new Float64Array(MAX_PACKED),
})
const packedFields = { sea: newPacked(), lava: newPacked(), inland: newPacked() }
function syncPacked(field: LiquidWaveField, dst: PackedWaves, scale: number): void {
  const comps = field.components
  const len = comps.length
  let active = 0
  for (let i = 0; i < len; i++) {
    const c = comps[i]
    const amp = scale === 1 ? c.amplitude : (c.amplitude *= scale)
    if (amp !== 0 && active < MAX_PACKED) {
      dst.kx[active] = c.kx
      dst.kz[active] = c.kz
      dst.amp[active] = amp
      dst.ampOmega[active] = amp * c.omega
      dst.phase[active] = c.phase
      active++
    }
  }
  dst.count = active
}

/**
 * The waves on a body now: components with their phases at `waterTime()`, amplitudes already
 * scaled by the wind and the clock-change fade, and the shoaling numbers. Recomputed once per
 * distinct time or weather state; the returned object is reused, so copy what you keep.
 */
export function liquidWaves(body: LiquidBody): LiquidWaveField {
  const which = fieldOf(body)
  if (!which) return EMPTY
  const t = waterTime(), k = waveScale(), grav = worldGravity.value
  const cache = caches[which]
  if (which === 'lava') {
    // Lava swells are wind- and slider-independent: skip 7 weather/param reads per buoyancy query.
    if (cache.t === t && cache.k === k && cache.tile === tileSize && cache.grav === grav) return fields.lava
    liquidWavesAt(body, t, fields.lava)
    cache.t = t; cache.k = k; cache.tile = tileSize; cache.grav = grav
    syncPacked(fields.lava, packedFields.lava, k)
    return fields.lava
  }
  const wt = weatherTime(), windStr = prevailingWindStrength(), wDir = windDirection.value
  const wturn = waterWaveTurn.value
  if (which === 'inland') {
    // Inland chop does not read worldSeed, waterWaveHeight, or waterWaveLength.
    if (
      cache.t === t && cache.k === k && cache.tile === tileSize && cache.wt === wt
      && cache.windStr === windStr && cache.windDir === wDir && cache.grav === grav && cache.wturn === wturn
    ) return fields.inland
    liquidWavesAt(body, t, fields.inland)
    cache.t = t; cache.k = k; cache.tile = tileSize; cache.wt = wt
    cache.windStr = windStr; cache.windDir = wDir; cache.grav = grav; cache.wturn = wturn
    syncPacked(fields.inland, packedFields.inland, k)
    return fields.inland
  }
  const seed = worldSeed.value | 0
  const wh = waterWaveHeight.value, wl = waterWaveLength.value
  if (
    cache.t === t && cache.k === k && cache.tile === tileSize && cache.wt === wt
    && cache.windStr === windStr && cache.windDir === wDir && cache.grav === grav
    && cache.seed === seed && cache.wh === wh && cache.wl === wl && cache.wturn === wturn
  ) return fields.sea
  liquidWavesAt(body, t, fields.sea)
  cache.t = t; cache.k = k; cache.tile = tileSize; cache.wt = wt
  cache.windStr = windStr; cache.windDir = wDir; cache.grav = grav
  cache.seed = seed; cache.wh = wh; cache.wl = wl; cache.wturn = wturn
  syncPacked(fields.sea, packedFields.sea, k)
  return fields.sea
}
const fieldOf = (body: LiquidBody) => (body.frozen || body.still || !seaWaves.enabled ? null : body.liquid === 'lava' ? 'lava' : body.kind === 'sea' ? 'sea' : 'inland')

/**
 * The waves on a body at shared time `t`: the same for every client given the same clock and
 * settings. Writes into `out` (a fresh field if omitted) and returns it.
 */
export function liquidWavesAt(body: LiquidBody, t: number, out: LiquidWaveField = newField()): LiquidWaveField {
  const which = fieldOf(body)
  if (!which) { out.components.length = 0; return out }
  if (which === 'sea') {
    const set = seaWaves.waves
    for (let i = 0; i < set.components.length; i++) {
      const s = set.components[i], c = (out.components[i] ??= { kx: 0, kz: 0, amplitude: 0, omega: 0, phase: 0 })
      const p = (s.phase0 - s.omega * t) % TAU
      c.kx = s.kx; c.kz = s.kz; c.amplitude = s.amplitude; c.omega = s.omega; c.phase = p < 0 ? p + TAU : p
    }
    out.components.length = set.components.length
    out.shoalDepth = Math.max(0.5, set.dominantLength * 0.1)
    out.shoalFloor = 0.35
    out.shoalLip = 0.3
  } else bodyField(which === 'lava' ? LAVA : INLAND, out, t)
  return out
}
function packedOf(f: LiquidWaveField): PackedWaves | null {
  if (f === fields.sea) return packedFields.sea
  if (f === fields.inland) return packedFields.inland
  if (f === fields.lava) return packedFields.lava
  return null
}

/** Height of a field above rest at (x, z) where the water is `depth` deep at rest. */
export function fieldOffset(f: LiquidWaveField, x: number, z: number, depth: number): number {
  const comps = f.components
  const len = comps.length
  if (len === 0) return 0
  const s = liquidShoal(f, depth)
  if (s <= 0) return 0
  const packed = packedOf(f)
  let h = 0
  if (packed && len <= MAX_PACKED) {
    const n = packed.count
    const pkx = packed.kx, pkz = packed.kz, pamp = packed.amp, pph = packed.phase
    for (let i = 0; i < n; i++) h += pamp[i] * Math.sin(pkx[i] * x + pkz[i] * z + pph[i])
  } else {
    for (let i = 0; i < len; i++) {
      const c = comps[i]
      const amp = c.amplitude
      if (amp !== 0) h += amp * Math.sin(c.kx * x + c.kz * z + c.phase)
    }
  }
  return s * h
}
/** Vertical speed of a field's surface at (x, z), m/s. */
export function fieldSpeed(f: LiquidWaveField, x: number, z: number, depth: number): number {
  const comps = f.components
  const len = comps.length
  if (len === 0) return 0
  const s = liquidShoal(f, depth)
  if (s <= 0) return 0
  const packed = packedOf(f)
  let v = 0
  if (packed && len <= MAX_PACKED) {
    const n = packed.count
    const pkx = packed.kx, pkz = packed.kz, pao = packed.ampOmega, pph = packed.phase
    for (let i = 0; i < n; i++) v -= pao[i] * Math.cos(pkx[i] * x + pkz[i] * z + pph[i])
  } else {
    for (let i = 0; i < len; i++) {
      const c = comps[i]
      const amp = c.amplitude
      if (amp !== 0) v -= amp * c.omega * Math.cos(c.kx * x + c.kz * z + c.phase)
    }
  }
  return s * v
}
const EMPTY: LiquidWaveField = { components: [], shoalDepth: 1, shoalFloor: 0, shoalLip: 0.3 }

/** Share of the waves at water `depth`: nothing at the waterline, a lapping floor, whole when deep. */
export function liquidShoal(f: LiquidWaveField, depth: number): number {
  if (!(depth > 0)) return 0
  const lipD = f.shoalLip, deepD = f.shoalDepth
  if (depth >= lipD && depth >= deepD) return 1
  let lip = 1
  if (depth < lipD) { const u = depth / lipD; lip = u * u * (3 - 2 * u) }
  let deep = 1
  if (depth < deepD) { const u = depth / deepD; deep = u * u * (3 - 2 * u) }
  return lip * (f.shoalFloor + (1 - f.shoalFloor) * deep)
}

const surfSampleScratch: SurfSample = {
  height: 0, dhdx: 0, dhdz: 0, dhdt: 0, crest: 0, foam: 0, weight: 0,
}

function seaSurfEval(body: LiquidBody, x: number, z: number, depth: number): boolean {
  if (body.kind !== 'sea' || body.liquid !== 'water' || body.frozen || body.still || !seaWaves.enabled) return false
  if (!surfBreaksActive(false, false) || !(depth > SURF_SHOAL_MIN)) return false
  const { breaks, tileSize: surfTile } = getActiveSurfBreaks()
  evalSurfField(breaks, surfTile, x, z, depth, waterTime(), worldGravity.value, waterSurfHeight.value * waveScale(), surfSampleScratch)
  return true
}

/** Wave height above the body's rest height at (x, z) where the water is `depth` deep at rest. */
export function liquidWaveOffset(body: LiquidBody, x: number, z: number, depth: number): number {
  let h = fieldOffset(liquidWaves(body), x, z, depth)
  if (seaSurfEval(body, x, z, depth)) h += surfSampleScratch.height
  return h
}

/** The most a body's waves can add to its rest height, in any weather, at any depth and moment. A surf break's own wave is not in it. */
export function liquidWaveCrest(body: LiquidBody): number {
  const which = fieldOf(body)
  return which === 'sea' ? waterWaveHeight.value * 0.5 : which ? (which === 'lava' ? LAVA : INLAND).height * 0.5 : 0
}

/** Vertical speed of the surface (m/s) at (x, z), shoaled like the height. */
export function liquidWaveSpeed(body: LiquidBody, x: number, z: number, depth: number): number {
  let v = fieldSpeed(liquidWaves(body), x, z, depth)
  if (seaSurfEval(body, x, z, depth)) v += surfSampleScratch.dhdt
  return v
}

/** Analytic slope (dh/dx, dh/dz) of a liquid body at (x, z) including active localized surf breaks. */
export function liquidWaveSlope(
  body: LiquidBody,
  x: number,
  z: number,
  depth: number,
  out: { sx: number; sz: number } = { sx: 0, sz: 0 },
): { sx: number; sz: number } {
  const f = liquidWaves(body)
  let sx = 0
  let sz = 0
  const comps = f.components
  const len = comps.length
  if (len > 0) {
    const s = liquidShoal(f, depth)
    if (s > 0) {
      const packed = packedOf(f)
      if (packed && len <= MAX_PACKED) {
        const n = packed.count
        const pkx = packed.kx, pkz = packed.kz, pamp = packed.amp, pph = packed.phase
        for (let i = 0; i < n; i++) {
          const c = pamp[i] * Math.cos(pkx[i] * x + pkz[i] * z + pph[i])
          sx += c * pkx[i]
          sz += c * pkz[i]
        }
      } else {
        for (let i = 0; i < len; i++) {
          const comp = comps[i]
          if (comp.amplitude !== 0) {
            const c = comp.amplitude * Math.cos(comp.kx * x + comp.kz * z + comp.phase)
            sx += c * comp.kx
            sz += c * comp.kz
          }
        }
      }
      sx *= s
      sz *= s
    }
  }
  if (seaSurfEval(body, x, z, depth)) {
    sx += surfSampleScratch.dhdx
    sz += surfSampleScratch.dhdz
  }
  out.sx = sx
  out.sz = sz
  return out
}
