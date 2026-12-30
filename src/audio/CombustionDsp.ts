/**
 * Deterministic zero-allocation procedural combustion DSP (#1577, #1355).
 *
 * Adapted from Leonxlnx/procedural-fire (`src/audio/fire-dsp.js`):
 *  - 32-sample control grid (`CONTROL_RATE = 32`) with zero heap allocations inside `processBlock`.
 *  - Independent seeded `mulberry32` per-layer PRNG streams (bit-reproducible output from seed).
 *  - Explicit denormal / flush-to-zero guards (`FTZ_EPS = 1e-20`, `ENV_FLOOR = 1e-30`).
 *  - Chadwick & James (2011) `dQ/dt` thermal buoyancy / unsteady heat-release low-frequency whump.
 *  - Heat-release-coupled broadband roar AM so flame drafts breathe organically.
 *  - Clustered wood/basalt ember crackle micro-bursts (2..5 rapid snaps) + punchy resin/gas pops.
 *  - Distance-scaled high-frequency absorption lowpass shelf + smooth stereo narrowing.
 *
 * Used both for deterministic offline WAV rendering and for lazy zero-worklet-latency procedural
 * `AudioBuffer` / Web Audio synthesis in `PlanetaryMicroBeds.ts` (Safari/iOS WebKit safe, 0% CPU
 * when out of range via `IdlePlug`).
 */

export const COMBUSTION_CONTROL_RATE = 32
const FTZ_EPS = 1e-20
const ENV_FLOOR = 1e-30
const TWO_PI = Math.PI * 2

export type CombustionProfile = 'hearth' | 'volcanic'

export interface CombustionParams {
  /** Combustion vigor 0..1 (campfire flame size or lava fissure heat). */
  intensity: number
  /** Listener distance in metres (0.5 m hearthside .. 50 m distant). */
  distance: number
  /** Ambient wind factor 0..1 modulating draft turbulence and hiss. */
  wind: number
  /** Hearth wood fire vs volcanic lava/fissure balance. */
  profile: CombustionProfile
  /** Master output gain multiplier (default 1.0, safely headroom-limited). */
  gain?: number
}

/** Deterministic Mulberry32 PRNG returning a float in [0, 1) with in-place state. */
export class SeededRng {
  state: number
  constructor(seed: number) {
    this.state = (seed | 0) || 0x1577
  }
  next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  signed(): number {
    return this.next() * 2 - 1
  }
}

/** Flush subnormal floats to zero to avoid denormal CPU spikes on x86/ARM DSP loops. */
function ftz(x: number): number {
  return x > -FTZ_EPS && x < FTZ_EPS ? 0 : x
}

/** Simple zero-allocation 2-pole SVF (Chamberlin / Cytomic-safe clamped) filter state. */
class Svf2 {
  low = 0
  band = 0
  f = 0.05
  q = 0.8
  set(hz: number, q: number, sampleRate: number): void {
    const maxHz = sampleRate * 0.42
    const safeHz = Math.max(15, Math.min(maxHz, hz))
    this.f = Math.min(0.85, 2 * Math.sin((Math.PI * safeHz) / sampleRate))
    this.q = Math.max(0.18, Math.min(1.8, 1 / Math.max(0.55, q)))
  }
  step(x: number): { low: number; band: number; high: number } {
    this.low = ftz(this.low + this.f * this.band)
    const high = x - this.low - this.q * this.band
    this.band = ftz(this.band + this.f * high)
    return { low: this.low, band: this.band, high }
  }
  reset(): void {
    this.low = 0
    this.band = 0
  }
}

/** Active crackle impulse voice (pre-allocated pool, zero GC). */
interface CrackleVoice {
  active: boolean
  env: number
  decay: number
  panL: number
  panR: number
  lp: number
  lpCoeff: number
  hpPrev: number
  hpOut: number
  amp: number
}

/** Active resin / lava gas-pocket pop voice (pre-allocated pool, zero GC). */
interface PopVoice {
  active: boolean
  env: number
  decay: number
  phase: number
  freq: number
  freqDecay: number
  panL: number
  panR: number
  amp: number
  noiseMix: number
}

const CRACKLE_POOL = 8
const POP_POOL = 4

export class CombustionDsp {
  readonly sampleRate: number
  private readonly invSr: number
  // Separate per-layer seeded RNG streams (matching fire-dsp.js deterministic layering).
  private readonly rngDraft: SeededRng
  private readonly rngRoar: SeededRng
  private readonly rngCrackle: SeededRng
  private readonly rngPop: SeededRng
  private readonly rngHiss: SeededRng

  // Heat-release Q(t) & Chadwick-James dQ/dt combustion whump states.
  private qSlow = 0.5
  private qFast = 0.5
  private qPrev = 0.5
  private whumpLp1 = 0
  private whumpLp2 = 0
  private draftSubL = 0
  private draftSubR = 0

  // Roar & hiss stereo SVFs (zero allocation).
  private readonly roarL = new Svf2()
  private readonly roarR = new Svf2()
  private readonly hissL = new Svf2()
  private readonly hissR = new Svf2()

  // Distance-scaled air-absorption HF shelf states.
  private airLpL = 0
  private airLpR = 0
  private airCoeff = 0.85
  private stereoWidth = 0.85
  private distAtten = 1

  // Clustered crackle & resin pop pools + cluster burst timers.
  private readonly crackles: CrackleVoice[]
  private readonly pops: PopVoice[]
  private clusterRemaining = 0
  private clusterGapSamples = 0
  private nextClusterSamples = 1200
  private nextPopSamples = 14000
  private ctrlCountdown = 0

  // Cached control-grid gains.
  private cWhumpGain = 0
  private cRoarGain = 0
  private cHissGain = 0
  private cMaster = 0

  constructor(sampleRate = 48000, seed = 1577) {
    this.sampleRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000
    this.invSr = 1 / this.sampleRate
    const base = (seed | 0) ^ 0x51a7c3
    this.rngDraft = new SeededRng(base ^ 0x101)
    this.rngRoar = new SeededRng(base ^ 0x202)
    this.rngCrackle = new SeededRng(base ^ 0x303)
    this.rngPop = new SeededRng(base ^ 0x404)
    this.rngHiss = new SeededRng(base ^ 0x505)

    this.crackles = Array.from({ length: CRACKLE_POOL }, () => ({
      active: false, env: 0, decay: 0.99, panL: 0.707, panR: 0.707,
      lp: 0, lpCoeff: 0.5, hpPrev: 0, hpOut: 0, amp: 0,
    }))
    this.pops = Array.from({ length: POP_POOL }, () => ({
      active: false, env: 0, decay: 0.995, phase: 0, freq: 900, freqDecay: 0.999,
      panL: 0.707, panR: 0.707, amp: 0, noiseMix: 0.35,
    }))
    this.roarL.set(240, 1.15, this.sampleRate)
    this.roarR.set(265, 1.15, this.sampleRate)
    this.hissL.set(4200, 0.9, this.sampleRate)
    this.hissR.set(4650, 0.9, this.sampleRate)
  }

  /** Trigger one sharp wood/basalt crackle micro-impulse into the pre-allocated pool. */
  private spawnCrackle(intensity: number, isVolcanic: boolean): void {
    let slot: CrackleVoice | null = null
    for (let i = 0; i < this.crackles.length; i++) {
      if (!this.crackles[i].active) { slot = this.crackles[i]; break }
    }
    if (!slot) slot = this.crackles[0]
    const u1 = this.rngCrackle.next()
    const u2 = this.rngCrackle.next()
    const u3 = this.rngCrackle.next()
    const durMs = isVolcanic ? (2.2 + u1 * 5.8) : (1.6 + u1 * 4.5)
    const samples = Math.max(12, durMs * 0.001 * this.sampleRate)
    const pan = (u2 * 2 - 1) * 0.72
    const theta = (pan * 0.5 + 0.5) * (Math.PI * 0.5)
    slot.active = true
    slot.env = 1.0
    slot.decay = Math.exp(-6.2 / samples)
    slot.panL = Math.cos(theta)
    slot.panR = Math.sin(theta)
    const cutHz = isVolcanic ? (1800 + u3 * 3600) : (2600 + u3 * 4400)
    slot.lpCoeff = Math.min(0.95, 1 - Math.exp((-TWO_PI * Math.min(cutHz, this.sampleRate * 0.42)) * this.invSr))
    slot.lp = 0
    slot.hpPrev = 0
    slot.hpOut = 0
    slot.amp = (0.14 + 0.24 * u1 * u1) * (0.45 + 0.55 * intensity)
  }

  /** Trigger one punchy resin / lava-blister pop into the pre-allocated pool. */
  private spawnPop(intensity: number, isVolcanic: boolean): void {
    let slot: PopVoice | null = null
    for (let i = 0; i < this.pops.length; i++) {
      if (!this.pops[i].active) { slot = this.pops[i]; break }
    }
    if (!slot) slot = this.pops[0]
    const u1 = this.rngPop.next()
    const u2 = this.rngPop.next()
    const u3 = this.rngPop.next()
    const durMs = isVolcanic ? (14 + u1 * 24) : (7 + u1 * 14)
    const samples = Math.max(32, durMs * 0.001 * this.sampleRate)
    const pan = (u2 * 2 - 1) * 0.65
    const theta = (pan * 0.5 + 0.5) * (Math.PI * 0.5)
    slot.active = true
    slot.env = 1.0
    slot.decay = Math.exp(-5.8 / samples)
    slot.phase = 0
    slot.freq = isVolcanic ? (320 + u3 * 520) : (680 + u3 * 1250)
    slot.freqDecay = Math.exp(-1.9 / samples)
    slot.panL = Math.cos(theta)
    slot.panR = Math.sin(theta)
    slot.amp = (0.18 + 0.22 * u1) * (0.5 + 0.5 * intensity)
    slot.noiseMix = isVolcanic ? 0.52 : 0.34
  }

  /** Update slow control-rate coefficients once every `COMBUSTION_CONTROL_RATE` samples. */
  private updateControl(p: CombustionParams): void {
    const inten = Math.max(0, Math.min(1, Number.isFinite(p.intensity) ? p.intensity : 0))
    const dist = Math.max(0.5, Number.isFinite(p.distance) ? p.distance : 2)
    const wind = Math.max(0, Math.min(1, Number.isFinite(p.wind) ? p.wind : 0.25))
    const gain = Math.max(0, Math.min(2, Number.isFinite(p.gain ?? 1) ? (p.gain ?? 1) : 1))
    const isVolcanic = p.profile === 'volcanic'

    // Inverse-distance rolloff + distance-scaled HF air-absorption lowpass + stereo narrowing.
    const refDist = isVolcanic ? 4.5 : 1.8
    this.distAtten = 1 / (1 + Math.max(0, dist - refDist) / (isVolcanic ? 12 : 4.5))
    const distNorm = Math.max(0, Math.min(1, (dist - 1) / (isVolcanic ? 38 : 22)))
    const hfCut = 11500 * Math.pow(0.085, distNorm)
    this.airCoeff = Math.max(0.04, Math.min(0.98, 1 - Math.exp((-TWO_PI * Math.min(hfCut, this.sampleRate * 0.44)) * this.invSr)))
    this.stereoWidth = 0.88 - 0.76 * distNorm

    // Update filter centers smoothly on the 32-sample control grid.
    const roarBase = isVolcanic ? (115 + 65 * inten + 45 * wind) : (210 + 130 * inten + 80 * wind)
    this.roarL.set(roarBase, isVolcanic ? 1.25 : 1.05, this.sampleRate)
    this.roarR.set(roarBase * 1.11, isVolcanic ? 1.2 : 1.05, this.sampleRate)
    const hissBase = isVolcanic ? (2800 + 1400 * wind) : (3900 + 1800 * inten + 1200 * wind)
    this.hissL.set(hissBase, 0.85, this.sampleRate)
    this.hissR.set(hissBase * 1.09, 0.85, this.sampleRate)

    this.cWhumpGain = (isVolcanic ? 0.42 : 0.34) * (0.35 + 0.65 * inten)
    this.cRoarGain = (isVolcanic ? 0.24 : 0.21) * (0.3 + 0.7 * inten) * (0.85 + 0.35 * wind)
    this.cHissGain = (isVolcanic ? 0.055 : 0.072) * (0.25 + 0.75 * inten) * (0.75 + 0.55 * wind)
    this.cMaster = inten > 1e-4 ? gain * this.distAtten * 0.72 : 0

    // Cluster & pop rate scheduling (in control ticks).
    if (inten > 0.03) {
      if (this.clusterRemaining > 0) {
        this.clusterGapSamples -= COMBUSTION_CONTROL_RATE
        if (this.clusterGapSamples <= 0) {
          this.spawnCrackle(inten, isVolcanic)
          this.clusterRemaining--
          // Tight burst gap 12..68 ms within a crackle cluster.
          this.clusterGapSamples = Math.round((0.012 + this.rngCrackle.next() * 0.056) * this.sampleRate)
        }
      } else {
        this.nextClusterSamples -= COMBUSTION_CONTROL_RATE
        if (this.nextClusterSamples <= 0) {
          // Spawn a cluster of 2..5 rapid snaps (more clustered for hearth wood, slightly sparser for basalt).
          this.clusterRemaining = isVolcanic
            ? (1 + Math.floor(this.rngCrackle.next() * 3))
            : (2 + Math.floor(this.rngCrackle.next() * 4))
          this.clusterGapSamples = 0
          const rateHz = (isVolcanic ? 0.75 : 1.35) * (0.35 + 0.95 * inten + 0.35 * wind)
          const waitSec = -Math.log(Math.max(1e-4, this.rngCrackle.next())) / Math.max(0.1, rateHz)
          this.nextClusterSamples = Math.round(Math.min(3.5, Math.max(0.08, waitSec)) * this.sampleRate)
        }
      }

      this.nextPopSamples -= COMBUSTION_CONTROL_RATE
      if (this.nextPopSamples <= 0) {
        this.spawnPop(inten, isVolcanic)
        const popRate = (isVolcanic ? 0.48 : 0.62) * (0.3 + 0.8 * inten)
        const waitSec = -Math.log(Math.max(1e-4, this.rngPop.next())) / Math.max(0.08, popRate)
        this.nextPopSamples = Math.round(Math.min(5.0, Math.max(0.18, waitSec)) * this.sampleRate)
      }
    }
  }

  /**
   * Synthesize `leftOut.length` stereo samples in-place with zero heap allocations.
   * Output is softly tanh-ceilinged so peaks remain strictly finite and free of digital clipping.
   */
  processBlock(leftOut: Float32Array, rightOut: Float32Array, params: CombustionParams): void {
    const n = Math.min(leftOut.length, rightOut.length)
    const isVolcanic = params.profile === 'volcanic'
    const qFastAlpha = isVolcanic ? 0.0014 : 0.0022
    const qSlowAlpha = 0.00018
    const whumpAlpha = isVolcanic ? 0.011 : 0.016
    const draftAlpha = isVolcanic ? 0.008 : 0.013

    for (let i = 0; i < n; i++) {
      if (this.ctrlCountdown <= 0) {
        this.updateControl(params)
        this.ctrlCountdown = COMBUSTION_CONTROL_RATE
      }
      this.ctrlCountdown--

      if (this.cMaster <= ENV_FLOOR) {
        leftOut[i] = 0
        rightOut[i] = 0
        continue
      }

      // 1. Heat release Q(t) & Chadwick-James dQ/dt thermal whump (35..140 Hz).
      const draftDrive = this.rngDraft.signed()
      this.qSlow = ftz(this.qSlow + (0.52 + 0.48 * draftDrive - this.qSlow) * qSlowAlpha)
      this.qFast = ftz(this.qFast + (this.qSlow + 0.85 * draftDrive - this.qFast) * qFastAlpha)
      const dqdt = (this.qFast - this.qPrev) * (isVolcanic ? 260 : 210)
      this.qPrev = this.qFast
      this.whumpLp1 = ftz(this.whumpLp1 + (dqdt - this.whumpLp1) * whumpAlpha)
      this.whumpLp2 = ftz(this.whumpLp2 + (this.whumpLp1 - this.whumpLp2) * whumpAlpha)
      // Subtle stereo draft body around the whump.
      this.draftSubL = ftz(this.draftSubL + (this.rngDraft.signed() - this.draftSubL) * draftAlpha)
      this.draftSubR = ftz(this.draftSubR + (this.rngDraft.signed() - this.draftSubR) * draftAlpha)
      const whumpL = (this.whumpLp2 + this.draftSubL * 0.28) * this.cWhumpGain
      const whumpR = (this.whumpLp2 + this.draftSubR * 0.28) * this.cWhumpGain

      // 2. Heat-release-coupled broadband roar AM.
      const heatMod = Math.max(0.25, Math.min(1.85, 0.55 + this.qFast * 0.95))
      const rL = this.roarL.step(this.rngRoar.signed()).band * heatMod * this.cRoarGain
      const rR = this.roarR.step(this.rngRoar.signed()).band * heatMod * this.cRoarGain

      // 3. Soft thermal hiss (air entrainment).
      const hL = this.hissL.step(this.rngHiss.signed()).band * (0.65 + 0.35 * heatMod) * this.cHissGain
      const hR = this.hissR.step(this.rngHiss.signed()).band * (0.65 + 0.35 * heatMod) * this.cHissGain

      let sumL = whumpL + rL + hL
      let sumR = whumpR + rR + hR

      // 4. Active clustered crackle impulses (zero allocation).
      for (let c = 0; c < this.crackles.length; c++) {
        const v = this.crackles[c]
        if (!v.active) continue
        const w = this.rngCrackle.signed()
        v.lp = ftz(v.lp + (w - v.lp) * v.lpCoeff)
        // 1-pole highpass removes DC/mud so snaps stay crisp.
        const hp = ftz(0.84 * (v.hpOut + v.lp - v.hpPrev))
        v.hpPrev = v.lp
        v.hpOut = hp
        const s = hp * v.env * v.amp
        sumL += s * v.panL
        sumR += s * v.panR
        v.env *= v.decay
        if (v.env < 1e-4) v.active = false
      }

      // 5. Active resin / gas-pocket pops (pitch-dropping damped burst + snap).
      for (let p = 0; p < this.pops.length; p++) {
        const v = this.pops[p]
        if (!v.active) continue
        v.phase += TWO_PI * v.freq * this.invSr
        if (v.phase > TWO_PI) v.phase -= TWO_PI
        v.freq *= v.freqDecay
        const body = Math.sin(v.phase) * (1 - v.noiseMix) + this.rngPop.signed() * v.noiseMix
        const s = body * v.env * v.amp
        sumL += s * v.panL
        sumR += s * v.panR
        v.env *= v.decay
        if (v.env < 1e-4) v.active = false
      }

      // 6. Distance-scaled HF air-absorption lowpass + stereo narrowing.
      this.airLpL = ftz(this.airLpL + (sumL - this.airLpL) * this.airCoeff)
      this.airLpR = ftz(this.airLpR + (sumR - this.airLpR) * this.airCoeff)
      const mid = 0.5 * (this.airLpL + this.airLpR)
      const side = 0.5 * (this.airLpL - this.airLpR) * this.stereoWidth
      const outL = Math.tanh((mid + side) * this.cMaster) * 0.72
      const outR = Math.tanh((mid - side) * this.cMaster) * 0.72
      leftOut[i] = Number.isFinite(outL) ? outL : 0
      rightOut[i] = Number.isFinite(outR) ? outR : 0
    }
  }
}

/**
 * Render a seamless crossfaded procedural stereo loop (zero audio files) into a Web Audio
 * `AudioBuffer` for low-CPU Safari/WebKit-safe playback behind `IdlePlug`.
 */
export function buildCombustionLoopBuffer(
  context: BaseAudioContext,
  profile: CombustionProfile,
  seconds = 5.0,
  seed = 1577,
): AudioBuffer {
  const rate = context.sampleRate || 48000
  const frames = Math.max(2048, Math.round(rate * seconds))
  const fadeFrames = Math.min(Math.floor(frames * 0.12), Math.round(rate * 0.45))
  const total = frames + fadeFrames
  const dsp = new CombustionDsp(rate, seed)
  const rawL = new Float32Array(total)
  const rawR = new Float32Array(total)
  // Warm up 0.25 s so initial filters and Q(t) start in steady state.
  const warmN = Math.round(rate * 0.25)
  const warmL = new Float32Array(warmN)
  const warmR = new Float32Array(warmN)
  const p: CombustionParams = {
    intensity: profile === 'volcanic' ? 0.85 : 0.78,
    distance: profile === 'volcanic' ? 4.5 : 1.8,
    wind: 0.35,
    profile,
    gain: 1.0,
  }
  dsp.processBlock(warmL, warmR, p)
  dsp.processBlock(rawL, rawR, p)

  const buf = context.createBuffer(2, frames, rate)
  const outL = buf.getChannelData(0)
  const outR = buf.getChannelData(1)
  for (let i = 0; i < frames; i++) {
    if (i < fadeFrames) {
      // Equal-power crossfade between tail overflow and start for clickless looping.
      const t = i / fadeFrames
      const a = Math.sin(t * Math.PI * 0.5)
      const b = Math.cos(t * Math.PI * 0.5)
      outL[i] = rawL[i] * a + rawL[frames + i] * b
      outR[i] = rawR[i] * a + rawR[frames + i] * b
    } else {
      outL[i] = rawL[i]
      outR[i] = rawR[i]
    }
  }
  return buf
}

/** Encode stereo Float32 PCM arrays into a standard 16-bit PCM WAV byte buffer. */
export function encodeStereoWav16(left: Float32Array, right: Float32Array, sampleRate: number): Uint8Array {
  const frames = Math.min(left.length, right.length)
  const dataBytes = frames * 4
  const bytes = new Uint8Array(44 + dataBytes)
  const view = new DataView(bytes.buffer)
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i)
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 2, true) // stereo
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)
  let off = 44
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, Number.isFinite(left[i]) ? left[i] : 0))
    const r = Math.max(-1, Math.min(1, Number.isFinite(right[i]) ? right[i] : 0))
    view.setInt16(off, l < 0 ? Math.round(l * 32768) : Math.round(l * 32767), true)
    view.setInt16(off + 2, r < 0 ? Math.round(r * 32768) : Math.round(r * 32767), true)
    off += 4
  }
  return bytes
}
