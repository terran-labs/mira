/**
 * The live sea state: the wave set for the current world and sliders, and its phases at the
 * current shared time. The physics (through `terrain.liquidHeightAt`) and the sea material
 * both read this one object, so what floats and what is drawn cannot drift apart.
 */
import { worldGravity, worldSeed } from '../../../shared/params'
import { WAVE_COUNT, buildWaves, shoalFactor, wavePhases, waveOffset, waveSlope, waveVerticalSpeed, type WaveComponent, type WaveSet } from '../../../shared/water/waves'
import { registerWorldClock } from '../../core/clock'
import { prevailingWindHeading, prevailingWindStrength, weatherTime, windDirection } from '../weather'
import { waterWaveHeight, waterWaveLength, waterWaveTurn } from './params'

/**
 * Sea grid lines per tile side; terrain/volcanics.ts builds the sea mesh from it.
 *
 * It decides which swells are real. A wave needs four grid spacings to be drawn, and only
 * drawn waves lift vehicles (see `minGeometricLength`). At 192 a two kilometre tile had a
 * vertex every 10.7 m, so of the five components only the 60 m swell moved the surface:
 * 40 per cent of the wave height, the rest was lighting. At 384 (5.3 m) the 37 m and 26 m
 * waves are geometry too, 80 per cent, and the sea visibly rolls under the hull. Cost: 148
 * thousand sea vertices a tile instead of 37 thousand, culled by chunk.
 */
export const SEA_GRID = 384

/**
 * The sea follows the room's prevailing wind, which turns slowly. Wave vectors must fit the
 * tile, so they cannot turn smoothly themselves; instead the sea is two fans of waves, each
 * built for the wind's heading at a whole multiple of FAN_SECONDS of weather time, and the
 * sea crossfades from one to the next over that interval. The mix is a pure function of the
 * shared clocks, so every client and the physics see the same sea, and nothing ever steps.
 */
export const FAN_SECONDS = 20
const INV_FAN_SECONDS = 1 / FAN_SECONDS
/** Components the sea material evaluates: both fans. */
export const SEA_COMPONENTS = WAVE_COUNT * 2
/**
 * Per-component calm-air share matching the swell spectrum (longest swell down to short waves).
 * Calm air leaves a gentle long groundswell while shorter wind-sea components build strongly with
 * wind strength, and reach 1 at a full gale so total crest height never exceeds water.waveHeight / 2.
 */
const COMPONENT_CALM_FLOOR = [0.22, 0.105, 0.062, 0.034, 0.018] as const

/**
 * Seconds on the clock every client shares. Defaults to the game's simulated time, which is
 * right in single player. Networking replaces it with the server clock so every client's sea
 * shows the same crest at the same moment (`setWaterClock`).
 */
let clock: () => number = () => 0
let frozenWater: number | null = null
let previous: (() => number) | null = null
let switchedAt = -Infinity
/** Seconds to calm the sea before a clock change and to raise it after: half each. */
export const CLOCK_SWITCH_SECONDS = 1.2
const HALF_CLOCK_SWITCH = CLOCK_SWITCH_SECONDS * 0.5
const INV_HALF_CLOCK_SWITCH = 1 / HALF_CLOCK_SWITCH
const HAS_PERF = typeof performance !== 'undefined'
const wall = () => (HAS_PERF ? performance.now() : Date.now()) * 0.001

function liveWaterTime(): number {
  if (!previous) return clock()
  const since = wall() - switchedAt
  if (since >= HALF_CLOCK_SWITCH) {
    previous = null
    return clock()
  }
  return previous()
}
registerWorldClock(liveWaterTime, (at) => {
  const prev = frozenWater
  frozenWater = at !== null && Number.isFinite(at) ? at : null
  return prev
})

/**
 * Change the clock the sea follows. The two clocks disagree by however long this client has
 * been running, so switching outright would jump every crest at once and jolt anything afloat.
 * Instead the swell calms to nothing on the old clock, the clock changes while the sea is
 * flat, and the swell rises again on the new one (`waveScale`).
 */
export function setWaterClock(fn: () => number): void {
  previous = clock
  clock = fn
  switchedAt = wall()
}
export function waterTime(): number {
  if (frozenWater !== null) return frozenWater
  return liveWaterTime()
}
/** 1 normally; eases to 0 and back to 1 across a clock change. Smoothstep each way. */
export function waveScale(): number {
  if (switchedAt === -Infinity) return 1
  const since = wall() - switchedAt
  if (since >= CLOCK_SWITCH_SECONDS) {
    switchedAt = -Infinity
    return 1
  }
  const x = Math.min(1, Math.abs(since - HALF_CLOCK_SWITCH) * INV_HALF_CLOCK_SWITCH)
  return x * x * (3 - 2 * x)
}

class SeaWaves {
  private keyValid = false
  private keyTile = 0
  private keySeed = 0
  private keyWorldSeed = 0
  private keyHeight = Number.NaN
  private keyLength = Number.NaN
  private keyTurn = Number.NaN
  private keyGravity = Number.NaN
  private keyWindDir = Number.NaN
  private readonly fans = new Map<number, WaveSet>()
  private readonly merged: WaveSet = { components: [], amplitude: 0, dominantLength: 60 }
  private mergedAt = Number.NaN
  private mergedWind = Number.NaN
  private lastWindCurveIn = Number.NaN
  private lastWindCurveOut = 0
  private phases: number[] = []
  private phaseTime = Number.NaN
  private tileSize = 2048
  private seed = 0

  /** Called when a world is built: the tile width and seed fix the wave vectors and phases. */
  configure(tileSize: number, seed: number): void {
    this.tileSize = tileSize
    this.seed = seed
    this.keyValid = false
    this.mergedAt = Number.NaN
    this.mergedWind = Number.NaN
    this.phaseTime = Number.NaN
  }

  /** Always on: the classic flat sea is gone. */
  get enabled(): boolean {
    return true
  }

  /** The fan built for the wind heading at weather time k * FAN_SECONDS. */
  private fan(k: number): WaveSet {
    let set = this.fans.get(k)
    if (!set) {
      set = buildWaves({
        tileSize: this.tileSize,
        height: waterWaveHeight.value,
        length: waterWaveLength.value,
        direction: prevailingWindHeading(k * FAN_SECONDS) + waterWaveTurn.value,
        gravity: worldGravity.value,
        seed: this.seed,
        // Every component lifts on every planet: the sea is drawn with a camera-following
        // mesh fine enough for each of them (see liquidWaves.ts, isActiveWaveComponent).
        minGeometricLength: 0,
      })
      this.fans.set(k, set)
      // Keep only the fans in use and the next one.
      if (this.fans.size > 3) {
        for (const old of this.fans.keys()) if (old < k - 1) this.fans.delete(old)
      }
    }
    return set
  }

  /**
   * The current sea: both fans with their crossfade weights and the wind's strength folded
   * into the amplitudes, as one list of SEA_COMPONENTS components.
   */
  get waves(): WaveSet {
    const ws = worldSeed.value | 0
    const wh = waterWaveHeight.value
    const wl = waterWaveLength.value
    const wt = waterWaveTurn.value
    const g = worldGravity.value
    const wd = windDirection.value
    if (
      !this.keyValid || this.tileSize !== this.keyTile || this.seed !== this.keySeed
      || ws !== this.keyWorldSeed || wh !== this.keyHeight || wl !== this.keyLength
      || wt !== this.keyTurn || g !== this.keyGravity || wd !== this.keyWindDir
    ) {
      this.keyValid = true
      this.keyTile = this.tileSize
      this.keySeed = this.seed
      this.keyWorldSeed = ws
      this.keyHeight = wh
      this.keyLength = wl
      this.keyTurn = wt
      this.keyGravity = g
      this.keyWindDir = wd
      this.fans.clear()
      this.mergedAt = Number.NaN
      this.mergedWind = Number.NaN
      this.phaseTime = Number.NaN
    }
    const tw = weatherTime()
    const windStrength = prevailingWindStrength()
    if (tw === this.mergedAt && windStrength === this.mergedWind) return this.merged
    this.mergedAt = tw
    this.mergedWind = windStrength
    const scaledT = tw * INV_FAN_SECONDS
    const k = Math.floor(scaledT)
    const f = scaledT - k
    const s = f * f * (3 - 2 * f)
    if (windStrength !== this.lastWindCurveIn) {
      this.lastWindCurveIn = windStrength
      this.lastWindCurveOut = Math.pow(windStrength, 0.85)
    }
    const windCurve = this.lastWindCurveOut
    const a = this.fan(k)
    const b = this.fan(k + 1)
    const aComps = a.components
    const bComps = b.components
    const out = this.merged.components
    const weightA = 1 - s
    const weightB = s
    let total = 0
    for (let j = 0; j < WAVE_COUNT; j++) {
      const floor = COMPONENT_CALM_FLOOR[j]
      const windGain = floor + (1 - floor) * windCurve
      const fromA: WaveComponent = aComps[j]
      const ampA = fromA.amplitude * weightA * windGain
      let cA = out[j]
      if (cA) {
        cA.kx = fromA.kx; cA.kz = fromA.kz
        cA.amplitude = ampA
        cA.omega = fromA.omega; cA.phase0 = fromA.phase0
        cA.length = fromA.length; cA.lightOnly = fromA.lightOnly
      } else {
        cA = out[j] = { ...fromA, amplitude: ampA }
      }
      if (!cA.lightOnly) total += ampA

      const idxB = j + WAVE_COUNT
      const fromB: WaveComponent = bComps[j]
      const ampB = fromB.amplitude * weightB * windGain
      let cB = out[idxB]
      if (cB) {
        cB.kx = fromB.kx; cB.kz = fromB.kz
        cB.amplitude = ampB
        cB.omega = fromB.omega; cB.phase0 = fromB.phase0
        cB.length = fromB.length; cB.lightOnly = fromB.lightOnly
      } else {
        cB = out[idxB] = { ...fromB, amplitude: ampB }
      }
      if (!cB.lightOnly) total += ampB
    }
    this.merged.amplitude = total
    this.merged.dominantLength = a.dominantLength
    // Fans change their phases' frequencies: recompute phases for this sea.
    this.phaseTime = Number.NaN
    return this.merged
  }

  /** Phases at the shared time now for an already-fetched wave set (avoids re-running `this.waves` getter). */
  private phasesFor(set: WaveSet): readonly number[] {
    const t = waterTime()
    if (t !== this.phaseTime) {
      wavePhases(set, t, this.phases)
      this.phaseTime = t
    }
    return this.phases
  }

  /** Phases at the shared time now. Recomputed once per distinct time. */
  phasesNow(): readonly number[] {
    return this.phasesFor(this.waves)
  }

  /**
   * Height of the sea surface above `level` at (x, z), given the ground height there: the
   * deep water displacement scaled down in the shallows. 0 when the waves are off.
   */
  offsetAt(x: number, z: number, ground: number, level: number): number {
    const depth = level - ground
    if (!(depth > 0)) return 0
    const set = this.waves
    if (set.amplitude <= 0) return 0
    const v = shoalFactor(depth, set.dominantLength) * waveOffset(set, this.phasesFor(set), x, z)
    return switchedAt === -Infinity ? v : waveScale() * v
  }

  /** Vertical speed of the surface at (x, z), m/s, shoaled like the height. */
  verticalSpeedAt(x: number, z: number, ground: number, level: number): number {
    const depth = level - ground
    if (!(depth > 0)) return 0
    const set = this.waves
    if (set.amplitude <= 0) return 0
    const v = shoalFactor(depth, set.dominantLength) * waveVerticalSpeed(set, this.phasesFor(set), x, z)
    return switchedAt === -Infinity ? v : waveScale() * v
  }

  /** Surface slope in deep water (dh/dx, dh/dz), every component. */
  slopeAt(x: number, z: number, out = { x: 0, z: 0 }): { x: number; z: number } {
    const set = this.waves
    waveSlope(set, this.phasesFor(set), x, z, out)
    if (switchedAt !== -Infinity) {
      const k = waveScale()
      out.x *= k
      out.z *= k
    }
    return out
  }
}

/** The one sea state. */
export const seaWaves = new SeaWaves()
