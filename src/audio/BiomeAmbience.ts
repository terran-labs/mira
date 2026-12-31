/**
 * Procedural per-biome environmental atmosphere bed (zero audio files, zero per-frame allocations).
 *
 * Adds subtle character underneath the adaptive score and wind layer: rolling surf on Archipelago,
 * caldera undertone on Volcanic, resonant glass harmonics on Obsidian, crisp glacial shimmer on Ice,
 * warm wetland air on Mire, dusty thin air on Mars, and near-zero external air on the vacuum Moon.
 * Sleeps via IdlePlug when silent, in the lobby, or while submerged.
 */
import { CoastalSurf } from './CoastalSurf'
import { IdlePlug, unit } from './Engine'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import type { SoundscapeTarget } from './score/soundscapes'

export interface BiomeAmbienceMix {
  bedGain: number
  bodyHz: number
  bodyQ: number
  shimmerHz: number
  shimmerQ: number
  shimmerGain: number
  pulseRate: number
  pulseDepth: number
  airTransmission: number
}

interface BiomeCharacter {
  baseGain: number
  bodyHz: number
  bodyQ: number
  shimmerHz: number
  shimmerQ: number
  shimmerShare: number
  pulseRate: number
  pulseShare: number
  airTransmission: number
}

const CHARACTERS: Record<SoundscapeTarget, BiomeCharacter> = {
  lobby: { baseGain: 0, bodyHz: 240, bodyQ: 0.7, shimmerHz: 800, shimmerQ: 1.5, shimmerShare: 0, pulseRate: 0.2, pulseShare: 0, airTransmission: 0 },
  volcanic: { baseGain: 0.085, bodyHz: 78, bodyQ: 1.4, shimmerHz: 420, shimmerQ: 2.0, shimmerShare: 0.35, pulseRate: 0.38, pulseShare: 0.45, airTransmission: 1 },
  desert: { baseGain: 0.06, bodyHz: 390, bodyQ: 1.1, shimmerHz: 1120, shimmerQ: 3.2, shimmerShare: 0.28, pulseRate: 0.21, pulseShare: 0.35, airTransmission: 1 },
  alpine: { baseGain: 0.065, bodyHz: 540, bodyQ: 0.9, shimmerHz: 1480, shimmerQ: 2.6, shimmerShare: 0.32, pulseRate: 0.26, pulseShare: 0.3, airTransmission: 1 },
  archipelago: { baseGain: 0.08, bodyHz: 280, bodyQ: 0.85, shimmerHz: 940, shimmerQ: 1.4, shimmerShare: 0.38, pulseRate: 0.16, pulseShare: 0.65, airTransmission: 1 },
  ice: { baseGain: 0.06, bodyHz: 460, bodyQ: 1.5, shimmerHz: 1860, shimmerQ: 5.5, shimmerShare: 0.44, pulseRate: 0.19, pulseShare: 0.35, airTransmission: 1 },
  obsidian: { baseGain: 0.075, bodyHz: 185, bodyQ: 1.8, shimmerHz: 1280, shimmerQ: 4.8, shimmerShare: 0.4, pulseRate: 0.24, pulseShare: 0.4, airTransmission: 1.1 },
  badlands: { baseGain: 0.065, bodyHz: 430, bodyQ: 1.25, shimmerHz: 1020, shimmerQ: 2.8, shimmerShare: 0.3, pulseRate: 0.22, pulseShare: 0.38, airTransmission: 1 },
  moon: { baseGain: 0.008, bodyHz: 140, bodyQ: 1.0, shimmerHz: 640, shimmerQ: 2.0, shimmerShare: 0.1, pulseRate: 0.12, pulseShare: 0.1, airTransmission: 0.015 },
  swamp: { baseGain: 0.08, bodyHz: 215, bodyQ: 1.05, shimmerHz: 860, shimmerQ: 2.4, shimmerShare: 0.42, pulseRate: 0.31, pulseShare: 0.42, airTransmission: 1.15 },
  ares: { baseGain: 0.048, bodyHz: 510, bodyQ: 1.35, shimmerHz: 1360, shimmerQ: 3.4, shimmerShare: 0.26, pulseRate: 0.28, pulseShare: 0.4, airTransmission: 0.32 },
}

const finite = (v: number, fallback = 0) => (Number.isFinite(v) ? v : fallback)

/** Compute pure bounded environmental mix values for a biome and physical state. */
export function biomeAmbienceMix(
  biome: SoundscapeTarget,
  altitude: number,
  submerged: number,
  wind: number,
  enabled: boolean,
  level = 1,
  out: BiomeAmbienceMix = {
    bedGain: 0, bodyHz: 240, bodyQ: 0.7, shimmerHz: 800, shimmerQ: 1.5,
    shimmerGain: 0, pulseRate: 0.2, pulseDepth: 0, airTransmission: 0,
  },
): BiomeAmbienceMix {
  const char = CHARACTERS[biome] ?? CHARACTERS.lobby
  if (!enabled || biome === 'lobby' || !(level > 0)) {
    out.bedGain = 0
    out.bodyHz = char.bodyHz
    out.bodyQ = char.bodyQ
    out.shimmerHz = char.shimmerHz
    out.shimmerQ = char.shimmerQ
    out.shimmerGain = 0
    out.pulseRate = char.pulseRate
    out.pulseDepth = 0
    out.airTransmission = biome === 'lobby' ? 0 : Math.min(1, char.airTransmission)
    return out
  }
  const safeAlt = Math.max(0, finite(altitude))
  const safeSub = Math.max(0, finite(submerged))
  const safeWind = unit(wind)
  const safeLvl = Math.max(0, Math.min(2, finite(level, 1)))
  // High altitude thins atmospheric roar; submersion crossfades to UnderwaterAmbience cleanly.
  const altFade = Math.exp(-safeAlt / 480)
  const wetFade = Math.max(0, 1 - safeSub * 1.4)
  const motionBoost = 0.72 + 0.55 * safeWind
  const gain = char.baseGain * safeLvl * (0.2 + 0.8 * altFade) * wetFade * motionBoost
  out.bedGain = Number.isFinite(gain) ? gain : 0
  out.bodyHz = char.bodyHz * (1 + 0.22 * safeWind)
  out.bodyQ = char.bodyQ
  out.shimmerHz = char.shimmerHz * (1 + 0.18 * safeWind)
  out.shimmerQ = char.shimmerQ
  out.shimmerGain = out.bedGain * char.shimmerShare * (0.45 + 0.55 * altFade)
  out.pulseRate = char.pulseRate * (1 + 0.5 * safeWind)
  out.pulseDepth = out.bedGain * char.pulseShare
  out.airTransmission = Math.min(1, char.airTransmission * (0.25 + 0.75 * altFade) * wetFade)
  return out
}

export class BiomeAmbience {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly bodyFilter: BiquadFilterNode
  private readonly shimmerFilter: BiquadFilterNode
  private readonly bodyGain: GainNode
  private readonly shimmerGain: GainNode
  private readonly sum: GainNode
  private readonly lfo: OscillatorNode
  private readonly lfoDepth: GainNode
  private readonly plug: IdlePlug
  private readonly mixScratch: BiomeAmbienceMix = {
    bedGain: 0, bodyHz: 240, bodyQ: 0.7, shimmerHz: 800, shimmerQ: 1.5,
    shimmerGain: 0, pulseRate: 0.2, pulseDepth: 0, airTransmission: 0,
  }
  private lastGain = NaN
  private lastBodyHz = NaN
  private lastBodyQ = NaN
  private lastShimmerHz = NaN
  private lastShimmerQ = NaN
  private lastShimmerGain = NaN
  private lastRate = NaN
  private lastDepth = NaN
  private disposed = false
  private spatial = false
  private surf?: CoastalSurf

  // Like the reef, this voice has its own immersion filter. Route around the
  // global dive filter so the measured underwater attenuation applies once.
  updateSurf(master: AudioNode, now: number, x: number, z: number, shore: number, depth: number, volume: number, underwater: number) {
    this.spatial = true
    if (shore && volume > 0) this.surf ??= new CoastalSurf(this.context, master)
    this.surf?.update(now, x, z, shore, depth, volume, underwater)
  }

  constructor(private readonly context: BaseAudioContext, output: AudioNode, noise: AudioBuffer) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const src = own(context.createBufferSource())
    src.buffer = noise
    src.loop = true
    this.sources.push(src)

    this.bodyFilter = own(context.createBiquadFilter())
    this.bodyFilter.type = 'bandpass'
    this.bodyFilter.frequency.value = 240
    this.bodyFilter.Q.value = 0.9

    this.shimmerFilter = own(context.createBiquadFilter())
    this.shimmerFilter.type = 'bandpass'
    this.shimmerFilter.frequency.value = 960
    this.shimmerFilter.Q.value = 2.4

    this.bodyGain = own(context.createGain())
    this.bodyGain.gain.value = 0
    this.shimmerGain = own(context.createGain())
    this.shimmerGain.gain.value = 0
    this.sum = own(context.createGain())
    this.sum.gain.value = 1

    this.lfo = own(context.createOscillator())
    this.lfo.type = 'sine'
    this.lfo.frequency.value = 0.22
    this.sources.push(this.lfo)
    this.lfoDepth = own(context.createGain())
    this.lfoDepth.gain.value = 0
    this.lfo.connect(this.lfoDepth).connect(this.sum.gain)

    src.connect(this.bodyFilter).connect(this.bodyGain).connect(this.sum)
    src.connect(this.shimmerFilter).connect(this.shimmerGain).connect(this.sum)

    this.plug = new IdlePlug(this.sum, output, 2.2)
    kRate(
      this.bodyFilter.frequency, this.bodyFilter.Q,
      this.shimmerFilter.frequency, this.shimmerFilter.Q,
      this.lfo.frequency,
    )
    src.start()
    this.lfo.start()
  }

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }

  update(
    biome: SoundscapeTarget,
    altitude: number,
    submerged: number,
    wind: number,
    enabled: boolean,
    level = 1,
    knownNow?: number,
  ): BiomeAmbienceMix {
    const mix = biomeAmbienceMix(biome, altitude, submerged, wind, enabled, level, this.mixScratch)
    if (this.disposed) return mix
    if (biome === 'lobby' || !enabled) this.surf?.update(knownNow ?? this.context.currentTime, 0, 0, 0, 0, 0, 0)
    // The game uses spatial surf instead of the old global island oscillator.
    if (biome === 'archipelago' && this.spatial) mix.bedGain = mix.shimmerGain = mix.pulseDepth = 0
    const now = knownNow ?? this.context.currentTime
    const totalLevel = mix.bedGain + mix.shimmerGain
    this.plug.step(totalLevel, now)
    if (!(Math.abs(mix.bedGain - this.lastGain) <= 1e-4)) {
      this.lastGain = mix.bedGain
      this.bodyGain.gain.setTargetAtTime(mix.bedGain, now, 0.35)
    }
    if (!(Math.abs(mix.shimmerGain - this.lastShimmerGain) <= 1e-4)) {
      this.lastShimmerGain = mix.shimmerGain
      this.shimmerGain.gain.setTargetAtTime(mix.shimmerGain, now, 0.35)
    }
    if (!(Math.abs(mix.pulseDepth - this.lastDepth) <= 1e-4)) {
      this.lastDepth = mix.pulseDepth
      this.lfoDepth.gain.setTargetAtTime(mix.bedGain > 1e-4 ? Math.min(0.45, mix.pulseDepth / Math.max(1e-4, mix.bedGain)) : 0, now, 0.4)
    }
    if (totalLevel > 1e-4) {
      const bodyHz = clampAudioHz(this.context, mix.bodyHz, 1)
      if (!(Math.abs(bodyHz - this.lastBodyHz) <= 0.5)) {
        this.lastBodyHz = bodyHz
        this.bodyFilter.frequency.setTargetAtTime(bodyHz, now, 0.4)
      }
      if (!(Math.abs(mix.bodyQ - this.lastBodyQ) <= 0.02)) {
        this.lastBodyQ = mix.bodyQ
        this.bodyFilter.Q.setTargetAtTime(mix.bodyQ, now, 0.4)
      }
      const shimmerHz = clampAudioHz(this.context, mix.shimmerHz, 1)
      if (!(Math.abs(shimmerHz - this.lastShimmerHz) <= 0.5)) {
        this.lastShimmerHz = shimmerHz
        this.shimmerFilter.frequency.setTargetAtTime(shimmerHz, now, 0.4)
      }
      if (!(Math.abs(mix.shimmerQ - this.lastShimmerQ) <= 0.02)) {
        this.lastShimmerQ = mix.shimmerQ
        this.shimmerFilter.Q.setTargetAtTime(mix.shimmerQ, now, 0.4)
      }
      if (!(Math.abs(mix.pulseRate - this.lastRate) <= 0.01)) {
        this.lastRate = mix.pulseRate
        this.lfo.frequency.setTargetAtTime(mix.pulseRate, now, 0.5)
      }
    }
    return mix
  }

  dispose(): void {
    if (this.disposed) return
    this.surf?.dispose()
    this.disposed = true
    for (let i = 0; i < this.sources.length; i++) {
      try { this.sources[i].stop() } catch { /* never started */ }
    }
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
    this.nodes.length = 0
  }
}
