/**
 * The sea's visual detail, shared: the wind-oriented chop table, moving cat's-paw gust patches,
 * and visual-only vertex detail, driven deterministically from the world seed, shared wind state,
 * and shared room clock. The sea material (surface.ts) draws with these nodes, and the drawn
 * surface's height (drawnSurface.ts) evaluates the exact CPU twins, so every client sees the same
 * sea and the waterline on the lens meets the water where it is drawn.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, cameraPosition, float, mix, renderGroup, sin, smoothstep, uniform, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { worldSeed } from '../../../shared/params'
import { prevailingWindBaseHeading, prevailingWindGustiness, prevailingWindHeading, prevailingWindStrength, weatherTime, windDirection } from '../weather'
import { gustiness, storminess, windSpeed } from '../weather/params'
import { waterChop, waterDetail, waterGusts, waterWaveTurn, waterWaveVisual } from './params'
import { waterTime } from './seaWaves'

/** A float node that sums are folded into. TSL's operator typings do not narrow through a loop. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sum = any

const TAU = Math.PI * 2

/**
 * Wind chop and fine ripples: [wavelength m, angle offset from wind radians, steepness].
 *
 * Every component has cos(offset) > 0 so crests advance downwind while fanned widely across the
 * compass at irregular wavelength ratios to prevent lattice rows:
 *  - wavelengths step by irregular ratios (0.58 to 0.66), never simple fractions;
 *  - angular offsets span -62 deg to +68 deg around the wind heading;
 *  - steepness falls from long chop to short ripples while keeping crisp near-field highlights;
 *  - each wave's phase is warped by shared-time noise via `WARP`.
 */
export const CHOP: readonly [number, number, number][] = [
  [9.1, 0.14, 0.12],
  [5.3, -0.48, 0.10],
  [3.4, 0.78, 0.085],
  [2.05, -1.08, 0.075],
  [1.33, 0.38, 0.075],
  [0.81, -0.86, 0.07],
  [0.52, -0.17, 0.065],
  [0.33, 1.18, 0.06],
]
/** Phase warp weights per CHOP component, on the two ripple noises. */
export const WARP: readonly [number, number][] = [[1.1, 0.6], [0.7, 1.6], [2.1, -0.9], [-1.4, 1.9], [2.4, 1.2], [-0.8, 2.6], [1.7, -2.2], [-2.5, -1.1]]

/** Chop longer than this also moves the vertices near the camera (visual only). */
export const DETAIL_GEOMETRY_LENGTH = 2
/**
 * The most the visual-only vertex detail can lift or lower the drawn sea from the surface the
 * physics floats on, metres, at any slider setting: the bound tests/water/look-bound.test.ts holds.
 */
export const VISUAL_DETAIL_MAX = 0.15

/** Calm and rough gust patches: noise frequencies in wind-frame metres and drift rate (1/s). */
const PATCH_ALONG_FREQ = 0.0045
const PATCH_ACROSS_FREQ = 0.0095
const PATCH_RATE = 0.025
const NOISE_HALF_PERIOD = 1800

const BAND_A_COS = Math.cos(0.18), BAND_A_SIN = Math.sin(0.18), BAND_A_K = TAU / 260, BAND_A_SPEED = 6.0
const BAND_B_COS = Math.cos(-0.24), BAND_B_SIN = Math.sin(-0.24), BAND_B_K = TAU / 155, BAND_B_SPEED = 4.5
const BAND_A_KX = BAND_A_COS * BAND_A_K, BAND_A_KZ = BAND_A_SIN * BAND_A_K
const BAND_B_KX = BAND_B_COS * BAND_B_K, BAND_B_KZ = BAND_B_SIN * BAND_B_K
const BAND_A_OMEGA = BAND_A_K * BAND_A_SPEED
const BAND_B_OMEGA = BAND_B_K * BAND_B_SPEED
const INV_PATCH_SPAN = 1 / 0.8
const INV_NEAR_SPAN = 1 / 60
const CHOP_K = CHOP.map(([length]) => TAU / length)
const CHOP_OMEGA = CHOP_K.map((k) => Math.sqrt(9.81 * k))
const CHOP_A = CHOP.map(([, , steepness], i) => steepness / CHOP_K[i])
const CHOP_KX = CHOP.map(([, offset], i) => CHOP_K[i] * Math.cos(offset))
const CHOP_KZ = CHOP.map(([, offset], i) => CHOP_K[i] * Math.sin(offset))
const CHOP_DETAIL_INDICES: number[] = []
let CHOP_DETAIL_TOTAL = 0
for (let i = 0; i < CHOP.length; i++) {
  if (CHOP[i][0] >= DETAIL_GEOMETRY_LENGTH) {
    CHOP_DETAIL_INDICES.push(i)
    CHOP_DETAIL_TOTAL += CHOP_A[i]
  }
}
const CHOP_DETAIL_SCALE = CHOP_DETAIL_TOTAL > 0 ? VISUAL_DETAIL_MAX / CHOP_DETAIL_TOTAL : 0
const CHOP_SCALED_A = CHOP_A.map((a) => a * CHOP_DETAIL_SCALE)

/** Fold shared epoch seconds in float64 into a continuous triangle wave [0, halfPeriod]. */
export function sharedNoiseTime(t: number, halfPeriod = NOISE_HALF_PERIOD): number {
  if (!Number.isFinite(t)) return 0
  const period = halfPeriod * 2
  const u = ((t % period) + period) % period
  return u <= halfPeriod ? u : period - u
}

/** Reduce an angle in float64 to [0, 2*pi) before uploading to float32 shaders. */
export function modTau(x: number): number {
  if (!Number.isFinite(x)) return 0
  const r = x % TAU
  return r < 0 ? r + TAU : r
}

/** Deterministic unit hash in [0, 1) from world seed and salt. */
export function seedFrac(seed: number, salt: number): number {
  let h = Math.imul((seed | 0) ^ Math.imul(salt | 0, 0x9e3779b1), 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
  h = (h ^ (h >>> 16)) >>> 0
  return h / 0x100000000
}

export interface SeaDetailSnapshot {
  seed: number
  baseHeading: number
  liveHeading: number
  driftDelta: number
  windCos: number
  windSin: number
  windStrength: number
  chopStrength: number
  patchDepth: number
  noiseT: number
  seedOx: number
  seedOz: number
  phases: readonly number[]
  weights: readonly number[]
  gustPhaseA: number
  gustPhaseB: number
  lapPhase: number
  surfPhase: number
}

interface MutableSeaDetailSnapshot extends SeaDetailSnapshot {
  phases: number[]
  weights: number[]
}

let cachedFracSeed = Number.NaN
let cachedSeedOx = 0
let cachedSeedOz = 0
let cachedGustSeedA = 0
let cachedGustSeedB = 0
const cachedChopSeedTau = new Float64Array(CHOP.length)
let cachedWindStrIn = Number.NaN
let cachedWindPowOut = 0
let cachedBaseHeading = Number.NaN
let cachedWindCos = 1
let cachedWindSin = 0
let cachedDriftDelta = Number.NaN
const cachedChopWeights = new Float64Array(CHOP.length).fill(1)

function fillSeaDetailSnapshot(out: MutableSeaDetailSnapshot, t: number, tw: number): MutableSeaDetailSnapshot {
  const seed = worldSeed.value | 0
  if (seed !== cachedFracSeed) {
    cachedFracSeed = seed
    cachedSeedOx = seedFrac(seed, 10) * 97
    cachedSeedOz = seedFrac(seed, 11) * 97
    cachedGustSeedA = seedFrac(seed, 30) * TAU
    cachedGustSeedB = seedFrac(seed, 31) * TAU
    for (let i = 0; i < CHOP.length; i++) cachedChopSeedTau[i] = seedFrac(seed, 20 + i) * TAU
  }
  const baseHeading = prevailingWindBaseHeading() + waterWaveTurn.value
  const liveHeading = prevailingWindHeading(tw) + waterWaveTurn.value
  const driftDelta = liveHeading - baseHeading
  const windStrength = prevailingWindStrength()
  if (windStrength !== cachedWindStrIn) {
    cachedWindStrIn = windStrength
    cachedWindPowOut = Math.pow(windStrength, 0.85)
  }
  if (baseHeading !== cachedBaseHeading) {
    cachedBaseHeading = baseHeading
    cachedWindCos = Math.cos(baseHeading)
    cachedWindSin = Math.sin(baseHeading)
  }
  if (driftDelta !== cachedDriftDelta) {
    cachedDriftDelta = driftDelta
    for (let i = 0; i < CHOP.length; i++) {
      cachedChopWeights[i] = 0.8 + 0.2 * Math.cos(CHOP[i][1] - driftDelta)
    }
  }
  const chopStrength = waterChop.value * (0.06 + 1.44 * cachedWindPowOut)
  const patchDepth = waterGusts.value * Math.min(1, prevailingWindGustiness() * 1.35)
  const noiseT = sharedNoiseTime(t, NOISE_HALF_PERIOD)

  const phases = out.phases
  const weights = out.weights
  for (let i = 0; i < CHOP.length; i++) {
    phases[i] = modTau(cachedChopSeedTau[i] - CHOP_OMEGA[i] * t)
    weights[i] = cachedChopWeights[i]
  }

  out.seed = seed
  out.baseHeading = baseHeading
  out.liveHeading = liveHeading
  out.driftDelta = driftDelta
  out.windCos = cachedWindCos
  out.windSin = cachedWindSin
  out.windStrength = windStrength
  out.chopStrength = chopStrength
  out.patchDepth = patchDepth
  out.noiseT = noiseT
  out.seedOx = cachedSeedOx
  out.seedOz = cachedSeedOz
  out.gustPhaseA = modTau(cachedGustSeedA - BAND_A_OMEGA * t)
  out.gustPhaseB = modTau(cachedGustSeedB - BAND_B_OMEGA * t)
  out.lapPhase = modTau(t * 0.8)
  out.surfPhase = modTau(t * 1.1)
  return out
}

/** Compute the complete wind-linked sea detail state for shared clocks `(t, tw)`. */
export function seaDetailSnapshot(t: number = waterTime(), tw: number = weatherTime()): SeaDetailSnapshot {
  return fillSeaDetailSnapshot({
    seed: 0, baseHeading: 0, liveHeading: 0, driftDelta: 0,
    windCos: 1, windSin: 0, windStrength: 0, chopStrength: 0, patchDepth: 0,
    noiseT: 0, seedOx: 0, seedOz: 0,
    phases: new Array<number>(CHOP.length),
    weights: new Array<number>(CHOP.length),
    gustPhaseA: 0, gustPhaseB: 0, lapPhase: 0, surfPhase: 0,
  }, t, tw)
}

/**
 * Visual-only vertex detail at (x, z) and time t, metres: the CPU twin of the shader's, for the
 * bound test. `warpX`, `warpZ` are the two noises there (each within -1..1), `strength` the
 * chop slider times wind times water.waveVisual, `patch` the calm (0) to rough (1) share.
 * Normalised by the sum of the amplitudes, so it never exceeds VISUAL_DETAIL_MAX in size.
 */
export function visualDetailHeight(x: number, z: number, t: number, warpX: number, warpZ: number, strength: number, patch: number, near: number): number {
  if (CHOP_DETAIL_TOTAL <= 0) return 0
  let d = 0
  for (let j = 0; j < CHOP_DETAIL_INDICES.length; j++) {
    const i = CHOP_DETAIL_INDICES[j]
    d += CHOP_A[i] * Math.sin(x * CHOP_KX[i] + z * CHOP_KZ[i] - t * CHOP_OMEGA[i] + warpX * WARP[i][0] + warpZ * WARP[i][1])
  }
  const uStrength = Number.isFinite(strength) ? (strength < 0 ? 0 : strength > 1 ? 1 : strength) : 0
  const uPatch = Number.isFinite(patch) ? (patch < 0 ? 0 : patch > 1 ? 1 : patch) : 0
  const uNear = Number.isFinite(near) ? (near < 0 ? 0 : near > 1 ? 1 : near) : 0
  const scale = uStrength * (0.35 + 0.65 * uPatch) * uNear
  return d * CHOP_DETAIL_SCALE * scale
}

const windDirVec = new THREE.Vector2(1, 0)
const seedOffsetVec = new THREE.Vector2(0, 0)
const chopPhase0Vec = new THREE.Vector4()
const chopPhase1Vec = new THREE.Vector4()
const chopWeight0Vec = new THREE.Vector4(1, 1, 1, 1)
const chopWeight1Vec = new THREE.Vector4(1, 1, 1, 1)
const gustPhaseVec = new THREE.Vector2()
const foamPhaseVec = new THREE.Vector2()

let snapAt = Number.NaN
let snapTw = Number.NaN
let snapSeed = Number.NaN
let snapStorm = Number.NaN
let snapWindSpeed = Number.NaN
let snapGust = Number.NaN
let snapWindDir = Number.NaN
let snapChop = Number.NaN
let snapGusts = Number.NaN
let snapTurn = Number.NaN
let snapStrength = Number.NaN
let snapGustiness = Number.NaN
const cachedSnap: MutableSeaDetailSnapshot = {
  seed: 0, baseHeading: 0, liveHeading: 0, driftDelta: 0,
  windCos: 1, windSin: 0, windStrength: 0, chopStrength: 0, patchDepth: 0,
  noiseT: 0, seedOx: 0, seedOz: 0,
  phases: new Array<number>(CHOP.length).fill(0),
  weights: new Array<number>(CHOP.length).fill(1),
  gustPhaseA: 0, gustPhaseB: 0, lapPhase: 0, surfPhase: 0,
}
let cachedSnapReady = false

/** Zero-alloc cached sea detail snapshot for per-frame uniform and near-plane patch updates. */
export function currentSeaDetailSnapshot(t: number = waterTime(), tw: number = weatherTime()): SeaDetailSnapshot {
  const seed = worldSeed.value | 0
  const storm = storminess.value
  const ws = windSpeed.value
  const gu = gustiness.value
  const wd = windDirection.value
  const ch = waterChop.value
  const wg = waterGusts.value
  const wt = waterWaveTurn.value
  const strength = prevailingWindStrength()
  const gust = prevailingWindGustiness()
  if (
    cachedSnapReady && t === snapAt && tw === snapTw
    && seed === snapSeed && storm === snapStorm && ws === snapWindSpeed
    && gu === snapGust && wd === snapWindDir && ch === snapChop
    && wg === snapGusts && wt === snapTurn && strength === snapStrength && gust === snapGustiness
  ) return cachedSnap
  snapAt = t; snapTw = tw; snapSeed = seed; snapStorm = storm; snapWindSpeed = ws
  snapGust = gu; snapWindDir = wd; snapChop = ch; snapGusts = wg; snapTurn = wt
  snapStrength = strength; snapGustiness = gust
  cachedSnapReady = true
  return fillSeaDetailSnapshot(cachedSnap, t, tw)
}

let lastRenderId = -1
function currentSnapshot(frame?: { renderId?: number }): SeaDetailSnapshot {
  const rid = frame?.renderId
  if (rid !== undefined && rid === lastRenderId && cachedSnapReady) return cachedSnap
  const snap = currentSeaDetailSnapshot()
  if (rid !== undefined) lastRenderId = rid
  return snap
}

/** Chop strength: slider scaled nonlinearly from calm stillness to gale roughness. */
export const chop = uniform(1).setGroup(renderGroup).onRenderUpdate((f) => currentSnapshot(f).chopStrength)
/** water.waveVisual: scales the visual-only detail and how strongly crests are picked out. */
export const visual = uniform(waterWaveVisual.value).setGroup(renderGroup).onRenderUpdate(() => waterWaveVisual.value)
/** 1 where the detail layer runs (water.detail, owned by the quality level); the shader branches on it. */
export const detailOn = uniform(1).setGroup(renderGroup).onRenderUpdate(() => (waterDetail.value ? 1 : 0))
export const patchiness = uniform(waterGusts.value).setGroup(renderGroup).onRenderUpdate((f) => currentSnapshot(f).patchDepth)
export const seaWindStrength = uniform(0).setGroup(renderGroup).onRenderUpdate((f) => currentSnapshot(f).windStrength)
export const seaWindDir = uniform(windDirVec).setGroup(renderGroup).onRenderUpdate((f) => {
  const s = currentSnapshot(f)
  if (windDirVec.x !== s.windCos || windDirVec.y !== s.windSin) windDirVec.set(s.windCos, s.windSin)
  return windDirVec
})
export const seaNoiseTime = uniform(0).setGroup(renderGroup).onRenderUpdate((f) => currentSnapshot(f).noiseT)
export const seaSeedOffset = uniform(seedOffsetVec).setGroup(renderGroup).onRenderUpdate((f) => {
  const s = currentSnapshot(f)
  if (seedOffsetVec.x !== s.seedOx || seedOffsetVec.y !== s.seedOz) seedOffsetVec.set(s.seedOx, s.seedOz)
  return seedOffsetVec
})
export const chopPhase0 = uniform(chopPhase0Vec).setGroup(renderGroup).onRenderUpdate((f) => {
  const p = currentSnapshot(f).phases
  return chopPhase0Vec.set(p[0], p[1], p[2], p[3])
})
export const chopPhase1 = uniform(chopPhase1Vec).setGroup(renderGroup).onRenderUpdate((f) => {
  const p = currentSnapshot(f).phases
  return chopPhase1Vec.set(p[4], p[5], p[6], p[7])
})
export const chopWeight0 = uniform(chopWeight0Vec).setGroup(renderGroup).onRenderUpdate((f) => {
  const w = currentSnapshot(f).weights
  if (chopWeight0Vec.x !== w[0] || chopWeight0Vec.y !== w[1] || chopWeight0Vec.z !== w[2] || chopWeight0Vec.w !== w[3]) {
    chopWeight0Vec.set(w[0], w[1], w[2], w[3])
  }
  return chopWeight0Vec
})
export const chopWeight1 = uniform(chopWeight1Vec).setGroup(renderGroup).onRenderUpdate((f) => {
  const w = currentSnapshot(f).weights
  if (chopWeight1Vec.x !== w[4] || chopWeight1Vec.y !== w[5] || chopWeight1Vec.z !== w[6] || chopWeight1Vec.w !== w[7]) {
    chopWeight1Vec.set(w[4], w[5], w[6], w[7])
  }
  return chopWeight1Vec
})
export const gustPhase = uniform(gustPhaseVec).setGroup(renderGroup).onRenderUpdate((f) => {
  const s = currentSnapshot(f)
  return gustPhaseVec.set(s.gustPhaseA, s.gustPhaseB)
})
export const seaFoamPhase = uniform(foamPhaseVec).setGroup(renderGroup).onRenderUpdate((f) => {
  const s = currentSnapshot(f)
  return foamPhaseVec.set(s.lapPhase, s.surfPhase)
})

const vec4Lane = (v: THREE.Node<'vec4'>, i: number): THREE.Node<'float'> => ([v.x, v.y, v.z, v.w] as const)[i]

const hermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number | THREE.Node<'float'>): THREE.Node<'float'> => {
  if (typeof lo === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}

/** Travelling gust bands modulated by wind heading and shared clock, in [0, 1]. */
export function gustBandsAtWind(along: THREE.Node<'float'>, across: THREE.Node<'float'>) {
  const gA = sin(along.mul(BAND_A_COS * BAND_A_K).add(across.mul(BAND_A_SIN * BAND_A_K)).add(gustPhase.x))
  const gB = sin(along.mul(BAND_B_COS * BAND_B_K).add(across.mul(BAND_B_SIN * BAND_B_K)).add(gustPhase.y))
  return hermite(gA.mul(0.65).add(gB.mul(0.35)), -0.6, 1 / 1.2)
}

export const gustBandsAt = (xz: THREE.Node<'vec2'>) => {
  const along = xz.x.mul(seaWindDir.x).add(xz.y.mul(seaWindDir.y)).toVar()
  const across = xz.y.mul(seaWindDir.x).sub(xz.x.mul(seaWindDir.y)).toVar()
  return gustBandsAtWind(along, across)
}

/** Calm (0) to rough (1) elongated cat's-paw patches drifting downwind in wind coordinates. */
export function patchAtWind(
  along: THREE.Node<'float'>,
  across: THREE.Node<'float'>,
  noise3D: (p: THREE.Node<'vec3'>) => THREE.Node<'float'> = fastNoise3,
) {
  return Fn(() => {
    const out = float(1).toVar()
    // Uniform guard skips 3D noise + 2 sines when gusts are off or calm.
    If(patchiness.greaterThan(0.001), () => {
      const n = noise3D(vec3(
        along.mul(PATCH_ALONG_FREQ).add(seaSeedOffset.x),
        across.mul(PATCH_ACROSS_FREQ).add(seaSeedOffset.y),
        seaNoiseTime.mul(PATCH_RATE),
      ))
      const gA = sin(along.mul(BAND_A_COS * BAND_A_K).add(across.mul(BAND_A_SIN * BAND_A_K)).add(gustPhase.x))
      const gB = sin(along.mul(BAND_B_COS * BAND_B_K).add(across.mul(BAND_B_SIN * BAND_B_K)).add(gustPhase.y))
      const raw = n.mul(0.65).add(gA.mul(0.22)).add(gB.mul(0.13))
      out.assign(mix(float(1), hermite(raw, -0.45, INV_PATCH_SPAN), patchiness))
    })
    return out
  })()
}

export const patchAt = (xz: THREE.Node<'vec2'>) => {
  const along = xz.x.mul(seaWindDir.x).add(xz.y.mul(seaWindDir.y)).toVar()
  const across = xz.y.mul(seaWindDir.x).sub(xz.x.mul(seaWindDir.y)).toVar()
  return patchAtWind(along, across)
}

function detailSum(w: THREE.Node<'vec2'>, cell: THREE.Node<'float'>, patchHere: THREE.Node<'float'>, strength: THREE.Node<'float'>, along: THREE.Node<'float'>, across: THREE.Node<'float'>, c3In?: THREE.Node<'float'>, invCell2In?: THREE.Node<'float'>) {
  const q = vec3(w.x.mul(0.3).add(seaSeedOffset.x), w.y.mul(0.3).add(seaSeedOffset.y), seaNoiseTime.mul(0.6)).toVar()
  const wx = fastNoise3(q).toVar()
  const wz = fastNoise3(q.add(vec3(17.3, 5.1, 0))).toVar()
  const d = float(0).toVar()
  const c3 = c3In ?? cell.mul(3).toVar()
  const c5 = c3.add(cell.mul(2)).toVar()
  const invCell2 = invCell2In ?? float(0.5).div(cell.max(1e-5)).toVar()
  const addChop = (i: number) => {
    const length = CHOP[i][0]
    const phase = vec4Lane(i < 4 ? chopPhase0 : chopPhase1, i & 3)
    const weight = vec4Lane(i < 4 ? chopWeight0 : chopWeight1, i & 3)
    const arg = along.mul(CHOP_KX[i]).add(across.mul(CHOP_KZ[i])).add(phase).add(wx.mul(WARP[i][0])).add(wz.mul(WARP[i][1]))
    const term = sin(arg).mul(CHOP_SCALED_A[i]).mul(weight).toVar()
    // Fine inner sea rings satisfy 5 * cell <= length: fade == 1, skipping Hermite.
    If(float(length).lessThan(c5), () => { term.mulAssign(hermite(float(length), c3, invCell2)) })
    d.addAssign(term)
  }
  // CHOP_DETAIL_INDICES is sorted descending by wavelength, and detailHeight already guarantees
  // cell < CHOP[0][0] / 3 (c3 < length[0]). Nest monotonic guards so coarse rings skip shorter waves.
  const emitNested = (idx: number) => {
    if (idx >= CHOP_DETAIL_INDICES.length) return
    const ci = CHOP_DETAIL_INDICES[idx]
    if (idx === 0) {
      addChop(ci)
      emitNested(1)
    } else {
      If(float(CHOP[ci][0]).greaterThan(c3), () => {
        addChop(ci)
        emitNested(idx + 1)
      })
    }
  }
  emitNested(0)
  const patch = float(0.35).add(patchHere.mul(0.65))
  return d.mul(strength).mul(patch)
}

/**
 * CPU twin of Three.js TSL `mx_perlin_noise_float` for 3D inputs (`mx_hash_int_2` + `mx_gradient_float_1`),
 * matching shader Perlin noise bit-for-bit so CPU-baked near-plane patches agree with the sea mesh.
 */
const MX_HASH_SEED3 = (0xdeadbeef + (3 << 2) + 13) | 0
function bjfinal32(a: number, b: number, c: number): number {
  c = (c ^ b) - ((b << 14) | (b >>> 18)) | 0
  a = (a ^ c) - ((c << 11) | (c >>> 21)) | 0
  b = (b ^ a) - ((a << 25) | (a >>> 7)) | 0
  c = (c ^ b) - ((b << 16) | (b >>> 16)) | 0
  a = (a ^ c) - ((c << 4) | (c >>> 28)) | 0
  b = (b ^ a) - ((a << 14) | (a >>> 18)) | 0
  return (c ^ b) - ((b << 24) | (b >>> 8)) | 0
}

function grad3(hash: number, x: number, y: number, z: number): number {
  const h = hash & 15
  const u = h < 8 ? x : y
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z
  return ((h & 1) !== 0 ? -u : u) + ((h & 2) !== 0 ? -v : v)
}
const fadeQuintic = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10)
const smooth01Inv = (a: number, invSpan: number, x: number): number => {
  const u = (x - a) * invSpan
  if (u <= 0) return 0
  if (u >= 1) return 1
  return u * u * (3 - 2 * u)
}

export function mxPerlin3D(px: number, py: number, pz: number): number {
  const fx0 = Math.floor(px), fy0 = Math.floor(py), fz0 = Math.floor(pz)
  const a0 = (MX_HASH_SEED3 + (fx0 | 0)) | 0, a1 = (a0 + 1) | 0
  const b0 = (MX_HASH_SEED3 + (fy0 | 0)) | 0, b1 = (b0 + 1) | 0
  const c0 = (MX_HASH_SEED3 + (fz0 | 0)) | 0, c1 = (c0 + 1) | 0
  const fx = px - fx0, fy = py - fy0, fz = pz - fz0
  const fx1 = fx - 1, fy1 = fy - 1, fz1 = fz - 1
  const u = fadeQuintic(fx), v = fadeQuintic(fy), w = fadeQuintic(fz)
  const v0 = grad3(bjfinal32(a0, b0, c0), fx, fy, fz)
  const v1 = grad3(bjfinal32(a1, b0, c0), fx1, fy, fz)
  const v2 = grad3(bjfinal32(a0, b1, c0), fx, fy1, fz)
  const v3 = grad3(bjfinal32(a1, b1, c0), fx1, fy1, fz)
  const v4 = grad3(bjfinal32(a0, b0, c1), fx, fy, fz1)
  const v5 = grad3(bjfinal32(a1, b0, c1), fx1, fy, fz1)
  const v6 = grad3(bjfinal32(a0, b1, c1), fx, fy1, fz1)
  const v7 = grad3(bjfinal32(a1, b1, c1), fx1, fy1, fz1)
  const lx0 = v0 + (v1 - v0) * u
  const lx1 = v2 + (v3 - v2) * u
  const ly0 = lx0 + (lx1 - lx0) * v
  const lx2 = v4 + (v5 - v4) * u
  const lx3 = v6 + (v7 - v6) * u
  const ly1 = lx2 + (lx3 - lx2) * v
  return (ly0 + (ly1 - ly0) * w) * 0.9820
}

/** CPU twin of `patchAt` at world `(vx, vz)` for a given `SeaDetailSnapshot`. */
function cpuPatchAtWind(along: number, across: number, snap: SeaDetailSnapshot): number {
  if (snap.patchDepth <= 0) return 1
  const n = mxPerlin3D(along * PATCH_ALONG_FREQ + snap.seedOx, across * PATCH_ACROSS_FREQ + snap.seedOz, snap.noiseT * PATCH_RATE)
  const gA = Math.sin(along * BAND_A_KX + across * BAND_A_KZ + snap.gustPhaseA)
  const gB = Math.sin(along * BAND_B_KX + across * BAND_B_KZ + snap.gustPhaseB)
  const raw = n * 0.65 + gA * 0.22 + gB * 0.13
  return 1 + (smooth01Inv(-0.45, INV_PATCH_SPAN, raw) - 1) * snap.patchDepth
}

export function cpuPatchAt(vx: number, vz: number, snap: SeaDetailSnapshot = seaDetailSnapshot()): number {
  if (snap.patchDepth <= 0) return 1
  const along = vx * snap.windCos + vz * snap.windSin
  const across = vz * snap.windCos - vx * snap.windSin
  return cpuPatchAtWind(along, across, snap)
}

/** CPU twin of `detailHeight` at world vertex `(vx, vz)`, for the near-plane CPU height patch. */
export function cpuDetailHeight(vx: number, vz: number, camX: number, camZ: number, cell: number, t: number = waterTime(), snap?: SeaDetailSnapshot): number {
  if (!waterDetail.value || CHOP_DETAIL_TOTAL <= 0 || cell >= CHOP[0][0] / 3) return 0
  const dx = vx - camX, dz = vz - camZ
  const d2 = dx * dx + dz * dz
  if (d2 >= 6400) return 0
  const s = snap ?? currentSeaDetailSnapshot(t)
  const strength = Math.min(1, Math.max(0, s.chopStrength * waterWaveVisual.value))
  if (strength <= 0) return 0
  const near = d2 <= 400 ? 1 : 1 - smooth01Inv(20, INV_NEAR_SPAN, Math.sqrt(d2))
  if (near <= 0) return 0
  const along = vx * s.windCos + vz * s.windSin
  const across = vz * s.windCos - vx * s.windSin
  const patchHere = cpuPatchAtWind(along, across, s)
  const qx = vx * 0.3 + s.seedOx
  const qz = vz * 0.3 + s.seedOz
  const qt = s.noiseT * 0.6
  const wx = mxPerlin3D(qx, qz, qt)
  const wz = mxPerlin3D(qx + 17.3, qz + 5.1, qt)
  let d = 0
  const c3 = 3 * cell
  const invCellSpan = 0.5 / cell
  for (let j = 0; j < CHOP_DETAIL_INDICES.length; j++) {
    const i = CHOP_DETAIL_INDICES[j]
    const length = CHOP[i][0]
    if (length <= c3) break
    const fade = smooth01Inv(c3, invCellSpan, length)
    const arg = along * CHOP_KX[i] + across * CHOP_KZ[i] + s.phases[i] + wx * WARP[i][0] + wz * WARP[i][1]
    d += Math.sin(arg) * CHOP_A[i] * s.weights[i] * fade
  }
  return d * CHOP_DETAIL_SCALE * strength * (0.35 + 0.65 * patchHere) * near
}

/**
 * Visual-only detail near the camera: the longer chop as real ripples (visualDetailHeight is
 * its CPU twin). Normalised so it can never move the drawn sea more than VISUAL_DETAIL_MAX from
 * the surface the physics floats on. Phase-warped by the same noise as the chop's normals, so
 * the shapes you see are the ones the light picks out. Nothing at the levels without detail.
 */
export const detailHeight = (w: THREE.Node<'vec2'>, cell: THREE.Node<'float'>, patchHere?: THREE.Node<'float'>, c3In?: THREE.Node<'float'>, invCell2In?: THREE.Node<'float'>) => Fn(() => {
  const out = float(0).toVar()
  const strength = chop.mul(visual).clamp(0, 1).mul(detailOn).toVar()
  // Reject coarse outer clipmap rings and vertices past 80 m by squared distance before sqrt + smoothstep + 3D Perlin noise.
  If(strength.greaterThan(0.001).and(cell.lessThan(CHOP[0][0] / 3)), () => {
    const delta = w.sub(cameraPosition.xz).toVar()
    const d2 = delta.dot(delta).toVar()
    If(d2.lessThan(6400), () => {
      const near = float(1).toVar()
      // Skip sqrt + smoothstep on all inner Ring 0/1 sea vertices within 20 m of the camera.
      If(d2.greaterThan(400), () => {
        near.assign(float(1).sub(hermite(d2.sqrt(), 20, INV_NEAR_SPAN)))
      })
      const along = w.x.mul(seaWindDir.x).add(w.y.mul(seaWindDir.y)).toVar()
      const across = w.y.mul(seaWindDir.x).sub(w.x.mul(seaWindDir.y)).toVar()
      out.assign(detailSum(w, cell, patchHere ?? patchAtWind(along, across), strength, along, across, c3In, invCell2In).mul(near))
    })
  })
  return out
})()
