/**
 * Procedural surface-reactive tyre and ground micro-foley (#1355).
 *
 * Pure Web Audio DSP with zero recorded audio files and zero vehicle-kind branching:
 * sound character is derived strictly from the ground `SurfaceKind`, rolling contact
 * fraction, forward speed, lateral slip, and atmospheric air transmission.
 *
 * Acoustic families:
 *  - `snow` (Glacial/Alpine): crisp crystalline crunch crackle + packed compression body.
 *  - `sand` (Desert/Mars/Moon `sand`, `regolith`, `dust`): fine high-band granular hiss.
 *  - `gravel` (Fire/Basalt `rock`, `glass`, `track`): sparse stone-chip crackle that bites under slip.
 *  - `wet` (Mire/Tropic `mud`): resonant suction squelch formant sweep + damp spray hiss.
 *  - `ice`: delicate glassy skate whisper.
 *  - `turf` (`grass`, `road`): restrained dry tread/turf whisper.
 *
 * Sleeps completely via `IdlePlug` when stationary, airborne, submerged, zorbed, or muted,
 * with zero per-frame AudioNode allocations and strict Nyquist clamping.
 */
import type { SurfaceKind } from '../world/terrain/surface'
import { IdlePlug, seamlessBuffer, unit, whiteBuffer } from './Engine'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import { muted, surfaceFoleyVolume } from './params'

export type FoleySurfaceFamily = 'snow' | 'sand' | 'gravel' | 'wet' | 'ice' | 'turf'

export interface SurfaceMicroFoleyInput {
  surface?: string
  speed: number
  slide?: number
  rollingContact?: number
  airborne?: boolean
  submerged?: number
  zorbed?: boolean
  transmission?: number
  enabled?: boolean
  level?: number
}

export interface SurfaceMicroFoleyMix {
  family: FoleySurfaceFamily
  /** Continuous filtered texture band gain (smooth hiss / wet spray / snow compression). */
  textureGain: number
  textureHz: number
  textureQ: number
  /** Lowpass ceiling for warm high-frequency rolloff (always clamped to Nyquist). */
  shelfHz: number
  /** Granular micro-impulse crackle band gain (snow crunch / volcanic pebbles / mud pops). */
  grainGain: number
  grainHz: number
  grainQ: number
  /** Playback rate of the procedural grain buffer (accelerates organically with speed & slip). */
  grainRate: number
  /** Subtle amplitude modulation rate (Hz) and depth (0..0.65) for compression crunch / mud squelch. */
  modRate: number
  modDepth: number
}

interface FamilyPreset {
  textureShare: number
  textureHz: number
  textureSpanHz: number
  textureQ: number
  shelfHz: number
  grainShare: number
  grainHz: number
  grainSpanHz: number
  grainQ: number
  grainRateBase: number
  grainRateSpan: number
  modRateBase: number
  modRateSpan: number
  modDepth: number
  slipBoost: number
  maxGain: number
}

const PRESETS: Record<FoleySurfaceFamily, FamilyPreset> = {
  // Crisp snow compression crunch + bright crystalline micro-fractures.
  snow: {
    textureShare: 0.42,
    textureHz: 780,
    textureSpanHz: 460,
    textureQ: 1.35,
    shelfHz: 5400,
    grainShare: 0.92,
    grainHz: 2650,
    grainSpanHz: 1100,
    grainQ: 2.2,
    grainRateBase: 0.72,
    grainRateSpan: 1.35,
    modRateBase: 14,
    modRateSpan: 28,
    modDepth: 0.36,
    slipBoost: 0.55,
    maxGain: 0.145,
  },
  // Dry sand / Martian regolith / lunar dust: fine silky high-band silica hiss.
  sand: {
    textureShare: 0.88,
    textureHz: 1950,
    textureSpanHz: 850,
    textureQ: 0.95,
    shelfHz: 6200,
    grainShare: 0.36,
    grainHz: 3400,
    grainSpanHz: 1200,
    grainQ: 1.4,
    grainRateBase: 1.15,
    grainRateSpan: 1.45,
    modRateBase: 28,
    modRateSpan: 34,
    modDepth: 0.14,
    slipBoost: 0.72,
    maxGain: 0.135,
  },
  // Volcanic basalt gravel & glass shards: resonant stone-chip crackle that bites under lateral slip.
  gravel: {
    textureShare: 0.34,
    textureHz: 1120,
    textureSpanHz: 520,
    textureQ: 1.5,
    shelfHz: 6800,
    grainShare: 1.0,
    grainHz: 1750,
    grainSpanHz: 1450,
    grainQ: 2.6,
    grainRateBase: 0.62,
    grainRateSpan: 1.55,
    modRateBase: 10,
    modRateSpan: 24,
    modDepth: 0.42,
    slipBoost: 0.85,
    maxGain: 0.15,
  },
  // Mire / wet coastal mud: resonant low-mid suction squelch + damp surface spray.
  wet: {
    textureShare: 0.84,
    textureHz: 460,
    textureSpanHz: 320,
    textureQ: 3.1,
    shelfHz: 3400,
    grainShare: 0.62,
    grainHz: 1520,
    grainSpanHz: 620,
    grainQ: 2.4,
    grainRateBase: 0.52,
    grainRateSpan: 0.95,
    modRateBase: 5.5,
    modRateSpan: 9.5,
    modDepth: 0.56,
    slipBoost: 0.65,
    maxGain: 0.15,
  },
  // Glacial opaline ice: delicate high crystalline skate whisper.
  ice: {
    textureShare: 0.65,
    textureHz: 2950,
    textureSpanHz: 950,
    textureQ: 3.4,
    shelfHz: 7200,
    grainShare: 0.28,
    grainHz: 3900,
    grainSpanHz: 900,
    grainQ: 3.0,
    grainRateBase: 0.9,
    grainRateSpan: 1.1,
    modRateBase: 18,
    modRateSpan: 18,
    modDepth: 0.12,
    slipBoost: 0.45,
    maxGain: 0.095,
  },
  // Dry meadow turf or paved road: soft restrained tread whisper.
  turf: {
    textureShare: 0.58,
    textureHz: 1050,
    textureSpanHz: 420,
    textureQ: 1.1,
    shelfHz: 4200,
    grainShare: 0.24,
    grainHz: 1950,
    grainSpanHz: 550,
    grainQ: 1.6,
    grainRateBase: 0.75,
    grainRateSpan: 1.0,
    modRateBase: 15,
    modRateSpan: 16,
    modDepth: 0.16,
    slipBoost: 0.35,
    maxGain: 0.085,
  },
}

const finite = (v: number | undefined, fallback = 0): number => (v !== undefined && Number.isFinite(v) ? v : fallback)

/** Map any Mira `SurfaceKind` (or surface tag) into its acoustic micro-foley family. */
export function classifyFoleyFamily(surface?: string): FoleySurfaceFamily {
  switch (surface as SurfaceKind | undefined) {
    case 'snow':
      return 'snow'
    case 'sand':
    case 'regolith':
    case 'dust':
      return 'sand'
    case 'rock':
    case 'glass':
    case 'track':
      return 'gravel'
    case 'mud':
      return 'wet'
    case 'ice':
      return 'ice'
    case 'grass':
    case 'road':
    default:
      return 'turf'
  }
}

export function newSurfaceMicroFoleyMix(): SurfaceMicroFoleyMix {
  return {
    family: 'turf',
    textureGain: 0,
    textureHz: 1050,
    textureQ: 1.1,
    shelfHz: 4200,
    grainGain: 0,
    grainHz: 1950,
    grainQ: 1.6,
    grainRate: 1,
    modRate: 15,
    modDepth: 0,
  }
}

/**
 * Pure bounded calculation of surface micro-foley DSP targets.
 * Guarantees finite values, strict headroom caps, and silence when airborne, submerged,
 * zorbed, muted, or lacking dry ground contact.
 */
export function surfaceMicroFoleyMix(
  input: SurfaceMicroFoleyInput,
  out: SurfaceMicroFoleyMix = newSurfaceMicroFoleyMix(),
): SurfaceMicroFoleyMix {
  const family = classifyFoleyFamily(input.surface)
  const p = PRESETS[family]
  out.family = family
  out.textureQ = p.textureQ
  out.shelfHz = p.shelfHz
  out.grainQ = p.grainQ

  const enabled = input.enabled !== false && !muted.value
  const level = Math.max(0, Math.min(2, finite(input.level, surfaceFoleyVolume.value)))
  const submerged = Math.max(0, finite(input.submerged, 0))
  const contact = input.rollingContact === undefined ? 1 : unit(input.rollingContact)
  const speed = Math.abs(finite(input.speed, 0))
  const slide = Math.max(0, finite(input.slide, 0))
  const transmission = unit(finite(input.transmission, 1))
  // Keep subtle tactile hull/ground transmission even in very thin atmospheres (e.g. Mars/Moon).
  const airWeight = 0.25 + 0.75 * transmission

  if (!enabled || !(level > 0) || input.airborne || input.zorbed || submerged > 0.02 || contact <= 0 || speed < 0.8) {
    out.textureGain = 0
    out.grainGain = 0
    out.textureHz = p.textureHz
    out.grainHz = p.grainHz
    out.grainRate = p.grainRateBase
    out.modRate = p.modRateBase
    out.modDepth = 0
    return out
  }

  const speedNorm = unit((speed - 0.8) / 34)
  const speedCurve = Math.sqrt(speedNorm)
  const slipNorm = unit((slide - 1.2) / 14)
  const intensity = unit(speedCurve * (0.72 + 0.28 * speedNorm) + slipNorm * p.slipBoost) * contact * airWeight
  const master = p.maxGain * level * intensity

  out.textureGain = Math.min(0.22, master * p.textureShare)
  out.grainGain = Math.min(0.24, master * p.grainShare * (0.68 + 0.52 * slipNorm))
  out.textureHz = p.textureHz + p.textureSpanHz * (0.65 * speedNorm + 0.35 * slipNorm)
  out.grainHz = p.grainHz + p.grainSpanHz * (0.55 * speedNorm + 0.45 * slipNorm)
  out.grainRate = Math.max(0.35, Math.min(3.5, p.grainRateBase + p.grainRateSpan * (0.7 * speedNorm + 0.3 * slipNorm)))
  out.modRate = p.modRateBase + p.modRateSpan * (0.6 * speedNorm + 0.4 * slipNorm)
  out.modDepth = Math.min(0.62, p.modDepth * (0.55 + 0.45 * intensity))
  return out
}

const crackleBuffers = new WeakMap<BaseAudioContext, AudioBuffer>()
const INV_2P31 = 1 / 2147483648

/**
 * Deterministic 2-second seamless granular impulse buffer cached per AudioContext.
 * Combines sparse sharp micro-transients (cubic-shaped LCG pulses) with faint micro-grit
 * so playback-rate scaling produces realistic snow crunch and volcanic pebble crackle
 * without allocating per-grain AudioBufferSourceNodes.
 */
export function crackleBuffer(context: BaseAudioContext): AudioBuffer {
  const existing = crackleBuffers.get(context)
  if (existing) return existing
  const length = Math.max(256, Math.round(context.sampleRate * 2))
  const raw = context.createBuffer(1, length, context.sampleRate)
  const data = raw.getChannelData(0)
  let seed = 0x51a7c3d9
  let env = 0
  let sign = 1
  const decay = Math.exp(-1 / Math.max(1, context.sampleRate * 0.0022))
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const u = seed * INV_2P31 - 1
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const prob = (seed >>> 8) / 16777216
    if (prob < 0.0085) {
      env = Math.min(1, env + 0.45 + 0.55 * Math.abs(u))
      sign = u >= 0 ? 1 : -1
    } else {
      env *= decay
    }
    const pulse = sign * env * (0.55 + 0.45 * u)
    const grit = u * u * u * 0.14
    const sample = pulse + grit
    data[i] = Math.max(-0.95, Math.min(0.95, sample))
  }
  const looped = seamlessBuffer(context, raw)
  crackleBuffers.set(context, looped)
  return looped
}

/**
 * Stateful Web Audio micro-foley voice owned by the local vehicle `Engine`.
 * Fixed node graph with zero per-frame allocations and automatic `IdlePlug` sleep.
 */
export class SurfaceMicroFoley {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly textureSource: AudioBufferSourceNode
  private readonly textureFilter: BiquadFilterNode
  private readonly textureShelf: BiquadFilterNode
  private readonly textureGain: GainNode
  private readonly grainSource: AudioBufferSourceNode
  private readonly grainFilter: BiquadFilterNode
  private readonly grainGain: GainNode
  private readonly modOsc: OscillatorNode
  private readonly modDepthGain: GainNode
  private readonly sum: GainNode
  private readonly plug: IdlePlug
  private readonly scratch: SurfaceMicroFoleyMix = newSurfaceMicroFoleyMix()

  private lastTexGain = NaN
  private lastTexHz = NaN
  private lastTexQ = NaN
  private lastShelfHz = NaN
  private lastGrainGain = NaN
  private lastGrainHz = NaN
  private lastGrainQ = NaN
  private lastGrainRate = NaN
  private lastModRate = NaN
  private lastModDepth = NaN
  private disposed = false

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    const own = <T extends AudioNode>(node: T): T => {
      this.nodes.push(node)
      return node
    }

    this.sum = own(context.createGain())
    this.sum.gain.value = 1

    // Continuous filtered noise texture branch (sand hiss, wet squelch body, snow compression).
    this.textureSource = own(context.createBufferSource())
    this.textureSource.buffer = whiteBuffer(context)
    this.textureSource.loop = true
    this.sources.push(this.textureSource)

    this.textureFilter = own(context.createBiquadFilter())
    this.textureFilter.type = 'bandpass'
    this.textureFilter.frequency.value = clampAudioHz(context, 1050, 1)
    this.textureFilter.Q.value = 1.1

    this.textureShelf = own(context.createBiquadFilter())
    this.textureShelf.type = 'lowpass'
    this.textureShelf.frequency.value = clampAudioHz(context, 4200, 1)
    this.textureShelf.Q.value = 0.6

    this.textureGain = own(context.createGain())
    this.textureGain.gain.value = 0

    // Granular micro-impulse crackle branch (snow crunch, volcanic pebbles, wet surface pops).
    this.grainSource = own(context.createBufferSource())
    this.grainSource.buffer = crackleBuffer(context)
    this.grainSource.loop = true
    this.sources.push(this.grainSource)

    this.grainFilter = own(context.createBiquadFilter())
    this.grainFilter.type = 'bandpass'
    this.grainFilter.frequency.value = clampAudioHz(context, 1950, 1)
    this.grainFilter.Q.value = 1.6

    this.grainGain = own(context.createGain())
    this.grainGain.gain.value = 0

    // Subtle modulation oscillator giving snow compression rhythm and mud squelch undulation.
    this.modOsc = own(context.createOscillator())
    this.modOsc.type = 'sine'
    this.modOsc.frequency.value = 14
    this.sources.push(this.modOsc)

    this.modDepthGain = own(context.createGain())
    this.modDepthGain.gain.value = 0
    this.modOsc.connect(this.modDepthGain).connect(this.sum.gain)

    this.textureSource.connect(this.textureFilter).connect(this.textureShelf).connect(this.textureGain).connect(this.sum)
    this.grainSource.connect(this.grainFilter).connect(this.grainGain).connect(this.sum)

    this.plug = new IdlePlug(this.sum, output, 0.9)

    kRate(
      this.textureFilter.frequency,
      this.textureFilter.Q,
      this.textureShelf.frequency,
      this.textureShelf.Q,
      this.grainFilter.frequency,
      this.grainFilter.Q,
      this.modOsc.frequency,
    )
    if (this.grainSource.playbackRate) kRate(this.grainSource.playbackRate)

    this.textureSource.start()
    this.grainSource.start()
    this.modOsc.start()
  }

  get nodeCount(): number {
    return this.disposed ? 0 : this.nodes.length
  }

  get connected(): boolean {
    return !this.disposed && this.plug.connected
  }

  update(input: SurfaceMicroFoleyInput, knownNow?: number): SurfaceMicroFoleyMix {
    const mix = surfaceMicroFoleyMix(input, this.scratch)
    if (this.disposed) return mix
    const now = knownNow ?? this.context.currentTime
    if (!Number.isFinite(now)) return mix

    const total = mix.textureGain + mix.grainGain
    this.plug.step(total, now)

    if (!(Math.abs(mix.textureGain - this.lastTexGain) <= 1e-4)) {
      this.lastTexGain = mix.textureGain
      this.textureGain.gain.setTargetAtTime(mix.textureGain, now, mix.textureGain > 0 ? 0.08 : 0.16)
    }
    if (!(Math.abs(mix.grainGain - this.lastGrainGain) <= 1e-4)) {
      this.lastGrainGain = mix.grainGain
      this.grainGain.gain.setTargetAtTime(mix.grainGain, now, mix.grainGain > 0 ? 0.06 : 0.14)
    }
    if (!(Math.abs(mix.modDepth - this.lastModDepth) <= 1e-4)) {
      this.lastModDepth = mix.modDepth
      this.modDepthGain.gain.setTargetAtTime(total > 1e-4 ? mix.modDepth : 0, now, 0.14)
    }

    if (total > 1e-4) {
      const texHz = clampAudioHz(this.context, mix.textureHz, 1)
      if (!(Math.abs(texHz - this.lastTexHz) <= 1)) {
        this.lastTexHz = texHz
        this.textureFilter.frequency.setTargetAtTime(texHz, now, 0.12)
      }
      if (!(Math.abs(mix.textureQ - this.lastTexQ) <= 0.02)) {
        this.lastTexQ = mix.textureQ
        this.textureFilter.Q.setTargetAtTime(mix.textureQ, now, 0.14)
      }
      const shelfHz = clampAudioHz(this.context, mix.shelfHz, 1)
      if (!(Math.abs(shelfHz - this.lastShelfHz) <= 2)) {
        this.lastShelfHz = shelfHz
        this.textureShelf.frequency.setTargetAtTime(shelfHz, now, 0.16)
      }
      const grainHz = clampAudioHz(this.context, mix.grainHz, 1)
      if (!(Math.abs(grainHz - this.lastGrainHz) <= 1)) {
        this.lastGrainHz = grainHz
        this.grainFilter.frequency.setTargetAtTime(grainHz, now, 0.1)
      }
      if (!(Math.abs(mix.grainQ - this.lastGrainQ) <= 0.02)) {
        this.lastGrainQ = mix.grainQ
        this.grainFilter.Q.setTargetAtTime(mix.grainQ, now, 0.14)
      }
      if (!(Math.abs(mix.grainRate - this.lastGrainRate) <= 0.01)) {
        this.lastGrainRate = mix.grainRate
        this.grainSource.playbackRate?.setTargetAtTime(mix.grainRate, now, 0.1)
      }
      if (!(Math.abs(mix.modRate - this.lastModRate) <= 0.1)) {
        this.lastModRate = mix.modRate
        this.modOsc.frequency.setTargetAtTime(mix.modRate, now, 0.14)
      }
    }

    return mix
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.plug.unplug()
    for (let i = 0; i < this.sources.length; i++) {
      try { this.sources[i].stop() } catch { /* already stopped */ }
    }
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
    this.sources.length = 0
    this.nodes.length = 0
  }
}
