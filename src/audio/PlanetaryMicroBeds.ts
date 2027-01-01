/**
 * Seeded procedural planetary ambient micro-beds (#1355).
 *
 * Pure Web Audio DSP (zero recorded samples, deterministic PRNG from world seed):
 *  1. Seeded procedural wind gusts: low-CPU resonant stereo-drifting gust layer modulated
 *     by local weather wind strength, atmospheric density, and cavern shelter.
 *  2. Distant glacial ice creaks (`ice`, `alpine`): occasional low-frequency structural
 *     groan + narrow brittle stress crackle with soft envelope and bounded concurrency.
 *  3. Subtle hearth / lava ember crackle (`volcanic`, `obsidian`, or near lava): warm
 *     high-band spark pops modulated by lava proximity and wind.
 *
 * Routed on `worldBus` so Master mute, Master volume, World ambience volume, speech ducking,
 * atmospheric attenuation, and underwater submersion all apply cleanly, while Music mute
 * leaves planetary world ambience alive. Every scheduled one-shot voice is tracked and torn
 * down on `onended` and `dispose()` for zero AudioNode leaks.
 */
import { IdlePlug, unit, whiteBuffer } from './Engine'
import { buildCombustionLoopBuffer, type CombustionProfile } from './CombustionDsp'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import { combustionVolume, muted, planetaryAmbienceDensity, planetaryAmbienceVolume } from './params'
import type { SoundscapeTarget } from './score/soundscapes'

export interface PlanetaryMicroBedInput {
  biome: SoundscapeTarget
  /** Normalized wind strength 0..1 from WeatherWind. */
  wind: number
  /** Lava proximity 0..1 from terrain lavaProximity(). */
  lavaProximity: number
  /** Campfire / Yeti hearth proximity 0..1 from burning songStage circles (#1577). */
  hearthProximity?: number
  /** Camera submersion depth in metres (>0 underwater). */
  submerged: number
  /** Atmospheric sound transmission 0..1 (0 in vacuum). */
  transmission?: number
  /** Cavern shelter factor 0..1 (1 outdoors, lower deep underground). */
  windAtten?: number
  enabled: boolean
  level?: number
  density?: number
  /** Procedural fire/lava combustion gain multiplier (defaults to audio.combustion, #1577). */
  combustionLevel?: number
}

export interface PlanetaryMicroBedMix {
  gustGain: number
  gustHz: number
  gustQ: number
  gustRate: number
  /** Expected glacial ice creak rate (events/second, 0 when inactive). */
  iceCreakRate: number
  iceCreakGain: number
  /** Expected lava/hearth ember crackle rate (events/second, 0 when inactive). */
  emberRate: number
  emberGain: number
  /** Procedural dQ/dt combustion whump + roar + hiss bed gain (0 when out of range, #1577). */
  combustionGain: number
  /** Distance-scaled HF air-absorption lowpass cutoff in Hz for the combustion bed. */
  combustionCutHz: number
  /** Active combustion timbre profile ('hearth' for campfires, 'volcanic' for lava). */
  combustionProfile: CombustionProfile
}

export function newPlanetaryMicroBedMix(): PlanetaryMicroBedMix {
  return {
    gustGain: 0,
    gustHz: 260,
    gustQ: 1.5,
    gustRate: 0.18,
    iceCreakRate: 0,
    iceCreakGain: 0,
    emberRate: 0,
    emberGain: 0,
    combustionGain: 0,
    combustionCutHz: 2200,
    combustionProfile: 'hearth',
  }
}

const finite = (v: number | undefined, fallback = 0): number => (v !== undefined && Number.isFinite(v) ? v : fallback)

/** Deterministic fast Mulberry32 PRNG step (returns [nextState, float in [0, 1)]). */
export function nextSeededUnit(state: number): [number, number] {
  let t = (state + 0x6d2b79f5) | 0
  const next = t
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  const out = ((t ^ (t >>> 14)) >>> 0) / 4294967296
  return [next, out]
}

/** Pure bounded mix calculation for planetary ambient micro-beds. */
export function planetaryMicroBedMix(
  input: PlanetaryMicroBedInput,
  out: PlanetaryMicroBedMix = newPlanetaryMicroBedMix(),
): PlanetaryMicroBedMix {
  const level = Math.max(0, Math.min(2, finite(input.level, planetaryAmbienceVolume.value)))
  const density = Math.max(0, Math.min(2, finite(input.density, planetaryAmbienceDensity.value)))
  const submerged = Math.max(0, finite(input.submerged, 0))
  const wind = unit(finite(input.wind, 0))
  const lava = unit(finite(input.lavaProximity, 0))
  const hearth = unit(finite(input.hearthProximity, 0))
  const combustionLvl = Math.max(0, Math.min(2, finite(input.combustionLevel, combustionVolume.value)))
  const transmission = unit(finite(input.transmission, input.biome === 'moon' ? 0.015 : 1))
  const shelter = unit(finite(input.windAtten, 1))

  if (!input.enabled || muted.value || input.biome === 'lobby' || !(level > 0) || submerged > 0.25) {
    out.gustGain = 0
    out.gustHz = 260
    out.gustQ = 1.5
    out.gustRate = 0.18
    out.iceCreakRate = 0
    out.iceCreakGain = 0
    out.emberRate = 0
    out.emberGain = 0
    out.combustionGain = 0
    out.combustionCutHz = 2200
    out.combustionProfile = 'hearth'
    return out
  }

  const wetFade = Math.max(0, 1 - submerged * 4)
  const air = transmission * wetFade

  // 1. Seeded wind gusts: swell with weather wind, muted in vacuum or deep shelter.
  const biomeGustBase =
    input.biome === 'ice' || input.biome === 'alpine' ? 0.068
      : input.biome === 'desert' || input.biome === 'badlands' || input.biome === 'ares' ? 0.062
        : input.biome === 'volcanic' || input.biome === 'obsidian' ? 0.052
          : input.biome === 'moon' ? 0
            : 0.048
  const gustEnergy = (0.18 + 0.82 * Math.sqrt(wind)) * shelter * air
  out.gustGain = Math.min(0.14, biomeGustBase * level * gustEnergy)
  out.gustHz = (input.biome === 'ice' || input.biome === 'alpine' ? 320 : 230) + 340 * wind
  out.gustQ = 1.4 + 1.4 * wind
  out.gustRate = 0.12 + 0.34 * wind

  // 2. Distant glacial ice creaks on Ice and Alpine biomes.
  const isGlacial = input.biome === 'ice' || input.biome === 'alpine'
  if (isGlacial && density > 0 && air > 0.05) {
    const iceWeight = input.biome === 'ice' ? 1.0 : 0.62
    out.iceCreakRate = (0.14 + 0.22 * wind) * iceWeight * density
    out.iceCreakGain = Math.min(0.14, 0.092 * iceWeight * level * air * (0.65 + 0.35 * wind))
  } else {
    out.iceCreakRate = 0
    out.iceCreakGain = 0
  }

  // 3. Subtle hearth / lava ember crackle on Volcanic/Obsidian biomes, near lava pools, or near burning Yeti campfires.
  const thermalBiome = input.biome === 'volcanic' ? 0.45 : input.biome === 'obsidian' ? 0.25 : 0
  const thermal = Math.max(thermalBiome, lava, hearth * 0.95)
  if (thermal > 0.04 && density > 0 && wetFade > 0) {
    // Near lava or hearth, embers remain softly audible even in thin air via thermal convection.
    const emberAir = Math.max(air, Math.max(lava, hearth) * 0.35 * wetFade)
    out.emberRate = (0.55 + 2.4 * thermal + 0.9 * wind) * density
    out.emberGain = Math.min(0.14, 0.088 * level * (0.35 + 0.65 * thermal) * emberAir)
  } else {
    out.emberRate = 0
    out.emberGain = 0
  }

  // 4. Distance-attenuated dQ/dt thermal whump + heat-release roar bed (#1577) for campfires and lava proximity.
  const combProx = Math.max(lava, hearth)
  if (combProx > 0.04 && combustionLvl > 0 && wetFade > 0) {
    const isHearth = hearth >= lava
    const combAir = Math.max(air, combProx * 0.4 * wetFade)
    out.combustionProfile = isHearth ? 'hearth' : 'volcanic'
    out.combustionGain = Math.min(0.16, (isHearth ? 0.135 : 0.125) * level * combustionLvl * (0.25 + 0.75 * combProx) * combAir)
    out.combustionCutHz = 950 + 7800 * combProx * combProx
  } else {
    out.combustionGain = 0
    out.combustionCutHz = 2200
    out.combustionProfile = 'hearth'
  }

  return out
}

const MAX_ACTIVE_EVENTS = 4

/**
 * Synthesize one distant glacial ice creak (pitch-bent sub-groan + brittle resonant crackle).
 * Returns an idempotent stop/disconnect handle and auto-cleans up on `onended`.
 */
export function synthGlacialIceCreak(
  context: BaseAudioContext,
  output: AudioNode,
  noise: AudioBuffer,
  level: number,
  seed: number,
  onEnd: () => void = () => {},
): () => void {
  const safeLevel = Math.max(0, Math.min(0.18, finite(level, 0.08)))
  if (!(safeLevel > 1e-4)) {
    onEnd()
    return () => {}
  }
  const [s1, u1] = nextSeededUnit(seed)
  const [s2, u2] = nextSeededUnit(s1)
  const [, u3] = nextSeededUnit(s2)

  const at = context.currentTime
  const dur = 0.85 + u1 * 0.85
  const end = at + dur + 0.04
  const baseHz = 92 + u2 * 78
  const crackHz = clampAudioHz(context, 780 + u3 * 720, 1)
  const panPos = (u3 - 0.5) * 1.1

  const nodes: AudioNode[] = []
  const sources: AudioScheduledSourceNode[] = []
  const own = <T extends AudioNode>(n: T): T => { nodes.push(n); return n }

  let ended = false
  const stop = () => {
    if (ended) return
    ended = true
    for (let i = 0; i < sources.length; i++) {
      try { sources[i].stop() } catch { /* already ended */ }
    }
    for (let i = 0; i < nodes.length; i++) nodes[i].disconnect()
    nodes.length = 0
    sources.length = 0
    onEnd()
  }

  const panner = typeof context.createStereoPanner === 'function' ? own(context.createStereoPanner()) : null
  if (panner) {
    panner.pan.value = Math.max(-0.7, Math.min(0.7, panPos))
    panner.connect(output)
  }
  const dest = panner ?? output

  // Structural ice groan: slow downward pitch bend through warm bandpass.
  const osc = own(context.createOscillator())
  osc.type = 'triangle'
  osc.frequency.setValueAtTime(baseHz * 1.18, at)
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, baseHz * 0.72), at + dur)
  sources.push(osc)

  const groanFilter = own(context.createBiquadFilter())
  groanFilter.type = 'lowpass'
  groanFilter.frequency.value = clampAudioHz(context, baseHz * 3.4, 1)
  groanFilter.Q.value = 1.6

  const groanGain = own(context.createGain())
  groanGain.gain.setValueAtTime(0, at)
  groanGain.gain.linearRampToValueAtTime(safeLevel * 0.85, at + dur * 0.24)
  groanGain.gain.exponentialRampToValueAtTime(0.0001, at + dur)

  osc.connect(groanFilter).connect(groanGain).connect(dest)

  // Brittle ice fracture stress tick partway through the groan.
  const burstStart = at + dur * (0.18 + u2 * 0.28)
  const burstDur = 0.085 + u1 * 0.06
  const src = own(context.createBufferSource())
  src.buffer = noise
  src.loop = true
  sources.push(src)

  const crackFilter = own(context.createBiquadFilter())
  crackFilter.type = 'bandpass'
  crackFilter.frequency.setValueAtTime(crackHz, burstStart)
  crackFilter.frequency.exponentialRampToValueAtTime(clampAudioHz(context, crackHz * 0.55, 1), burstStart + burstDur)
  crackFilter.Q.value = 4.2

  const crackGain = own(context.createGain())
  crackGain.gain.setValueAtTime(0, at)
  crackGain.gain.setValueAtTime(0, burstStart)
  crackGain.gain.linearRampToValueAtTime(safeLevel * 0.65, burstStart + 0.008)
  crackGain.gain.exponentialRampToValueAtTime(0.0001, burstStart + burstDur)

  src.connect(crackFilter).connect(crackGain).connect(dest)

  osc.onended = stop
  osc.start(at)
  osc.stop(end)
  src.start(burstStart)
  src.stop(burstStart + burstDur + 0.02)
  return stop
}

/**
 * Synthesize one subtle hearth / lava ember crackle pop + faint warm glow transient.
 * Returns an idempotent stop/disconnect handle and auto-cleans up on `onended`.
 */
export function synthEmberCrackle(
  context: BaseAudioContext,
  output: AudioNode,
  noise: AudioBuffer,
  level: number,
  seed: number,
  onEnd: () => void = () => {},
): () => void {
  const safeLevel = Math.max(0, Math.min(0.18, finite(level, 0.07)))
  if (!(safeLevel > 1e-4)) {
    onEnd()
    return () => {}
  }
  const [s1, u1] = nextSeededUnit(seed)
  const [s2, u2] = nextSeededUnit(s1)
  const [, u3] = nextSeededUnit(s2)

  const at = context.currentTime
  const popDur = 0.022 + u1 * 0.038
  const tailDur = 0.14 + u2 * 0.12
  const end = at + tailDur + 0.03
  const popHz = clampAudioHz(context, 1850 + u2 * 2450, 1)
  const panPos = (u3 - 0.5) * 1.15

  const nodes: AudioNode[] = []
  const sources: AudioScheduledSourceNode[] = []
  const own = <T extends AudioNode>(n: T): T => { nodes.push(n); return n }

  let ended = false
  const stop = () => {
    if (ended) return
    ended = true
    for (let i = 0; i < sources.length; i++) {
      try { sources[i].stop() } catch { /* already ended */ }
    }
    for (let i = 0; i < nodes.length; i++) nodes[i].disconnect()
    nodes.length = 0
    sources.length = 0
    onEnd()
  }

  const panner = typeof context.createStereoPanner === 'function' ? own(context.createStereoPanner()) : null
  if (panner) {
    panner.pan.value = Math.max(-0.7, Math.min(0.7, panPos))
    panner.connect(output)
  }
  const dest = panner ?? output

  const src = own(context.createBufferSource())
  src.buffer = noise
  src.loop = true
  sources.push(src)

  const popFilter = own(context.createBiquadFilter())
  popFilter.type = 'bandpass'
  popFilter.frequency.value = popHz
  popFilter.Q.value = 3.2

  const popGain = own(context.createGain())
  popGain.gain.setValueAtTime(0, at)
  popGain.gain.linearRampToValueAtTime(safeLevel * (0.7 + 0.3 * u1), at + 0.003)
  popGain.gain.exponentialRampToValueAtTime(0.0001, at + popDur)
  // Clustered double-snap burst (#1577): ~65% of crackles fire a tight micro-snap echo 16..46 ms later.
  if (u3 > 0.35) {
    const echoAt = at + 0.016 + u2 * 0.03
    const echoDur = 0.014 + u1 * 0.022
    popGain.gain.setValueAtTime(0.0001, echoAt)
    popGain.gain.linearRampToValueAtTime(safeLevel * (0.45 + 0.3 * u2), echoAt + 0.0025)
    popGain.gain.exponentialRampToValueAtTime(0.0001, echoAt + echoDur)
  }

  src.connect(popFilter).connect(popGain).connect(dest)

  // Warm soft hearth sizzle tail.
  const warmthFilter = own(context.createBiquadFilter())
  warmthFilter.type = 'bandpass'
  warmthFilter.frequency.value = clampAudioHz(context, 520 + u3 * 360, 1)
  warmthFilter.Q.value = 1.4

  const warmthGain = own(context.createGain())
  warmthGain.gain.setValueAtTime(0, at)
  warmthGain.gain.linearRampToValueAtTime(safeLevel * 0.28, at + 0.015)
  warmthGain.gain.exponentialRampToValueAtTime(0.0001, at + tailDur)

  src.connect(warmthFilter).connect(warmthGain).connect(dest)

  src.onended = stop
  src.start(at)
  src.stop(end)
  return stop
}

/**
 * Stateful planetary micro-bed voice manager: continuous seeded wind gusts +
 * deterministic periodic glacial ice creaks and volcanic ember crackles.
 */
export class PlanetaryMicroBeds {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly activeEvents = new Set<() => void>()
  private readonly gustSource: AudioBufferSourceNode
  private readonly gustFilter: BiquadFilterNode
  private readonly gustGain: GainNode
  private readonly gustLfo: OscillatorNode
  private readonly gustLfoDepth: GainNode
  private readonly gustPan: StereoPannerNode | null
  private readonly panLfo: OscillatorNode | null
  private readonly panLfoDepth: GainNode | null
  private readonly sum: GainNode
  private readonly eventBus: GainNode
  private readonly plug: IdlePlug
  private readonly white: AudioBuffer
  private readonly scratch: PlanetaryMicroBedMix = newPlanetaryMicroBedMix()
  // Lazy zero-worklet-latency procedural CombustionDsp bed (#1577), sleeping at 0% CPU via IdlePlug.
  private combustion?: {
    source: AudioBufferSourceNode
    filter: BiquadFilterNode
    gain: GainNode
    plug: IdlePlug
    profile: CombustionProfile
  }
  private readonly combustionBuffers: Partial<Record<CombustionProfile, AudioBuffer>> = {}
  private lastCombustionGain = NaN
  private lastCombustionCutHz = NaN

  private rngState: number
  private nextIceAt = NaN
  private nextEmberAt = NaN
  private lastGustGain = NaN
  private lastGustHz = NaN
  private lastGustQ = NaN
  private lastGustRate = NaN
  private lastLfoDepth = NaN
  private disposed = false

  constructor(
    private readonly context: BaseAudioContext,
    private readonly output: AudioNode,
    private readonly noise: AudioBuffer,
    seed = 1355,
  ) {
    this.rngState = (seed | 0) ^ 0x2c1b3c6d
    this.white = whiteBuffer(context)

    const own = <T extends AudioNode>(n: T): T => { this.nodes.push(n); return n }

    this.sum = own(context.createGain())
    this.sum.gain.value = 1

    this.gustSource = own(context.createBufferSource())
    this.gustSource.buffer = this.noise
    this.gustSource.loop = true
    this.sources.push(this.gustSource)

    this.gustFilter = own(context.createBiquadFilter())
    this.gustFilter.type = 'bandpass'
    this.gustFilter.frequency.value = clampAudioHz(context, 260, 1)
    this.gustFilter.Q.value = 1.5

    this.gustGain = own(context.createGain())
    this.gustGain.gain.value = 0

    this.gustLfo = own(context.createOscillator())
    this.gustLfo.type = 'sine'
    this.gustLfo.frequency.value = 0.18
    this.sources.push(this.gustLfo)

    this.gustLfoDepth = own(context.createGain())
    this.gustLfoDepth.gain.value = 0
    this.gustLfo.connect(this.gustLfoDepth).connect(this.sum.gain)

    if (typeof context.createStereoPanner === 'function') {
      this.gustPan = own(context.createStereoPanner())
      this.gustPan.pan.value = 0
      this.panLfo = own(context.createOscillator())
      this.panLfo.type = 'sine'
      this.panLfo.frequency.value = 0.07
      this.sources.push(this.panLfo)
      this.panLfoDepth = own(context.createGain())
      this.panLfoDepth.gain.value = 0.38
      this.panLfo.connect(this.panLfoDepth).connect(this.gustPan.pan)
      this.gustSource.connect(this.gustFilter).connect(this.gustGain).connect(this.gustPan).connect(this.sum)
      this.panLfo.start()
      kRate(this.panLfo.frequency)
    } else {
      this.gustPan = null
      this.panLfo = null
      this.panLfoDepth = null
      this.gustSource.connect(this.gustFilter).connect(this.gustGain).connect(this.sum)
    }

    this.eventBus = own(context.createGain())
    this.eventBus.gain.value = 1
    this.eventBus.connect(this.output)

    this.plug = new IdlePlug(this.sum, this.output, 1.8)
    kRate(this.gustFilter.frequency, this.gustFilter.Q, this.gustLfo.frequency)

    this.gustSource.start()
    this.gustLfo.start()
  }

  get nodeCount(): number {
    return this.disposed ? 0 : this.nodes.length
  }

  get activeEventCount(): number {
    return this.activeEvents.size
  }

  get connected(): boolean {
    return !this.disposed && (this.plug.connected || (this.combustion?.plug.connected ?? false))
  }

  get combustionConnected(): boolean {
    return !this.disposed && (this.combustion?.plug.connected ?? false)
  }

  private ensureCombustion(profile: CombustionProfile): void {
    if (this.combustion && this.combustion.profile === profile) return
    if (this.combustion) {
      this.combustion.plug.unplug()
      try { this.combustion.source.stop() } catch { /* already stopped */ }
      this.combustion.source.disconnect()
      this.combustion.filter.disconnect()
      this.combustion.gain.disconnect()
      this.combustion = undefined
    }
    let buffer = this.combustionBuffers[profile]
    if (!buffer) {
      buffer = buildCombustionLoopBuffer(this.context, profile, 4.5, (this.rngState ^ 0x1577) | 0)
      this.combustionBuffers[profile] = buffer
    }
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.loop = true
    const filter = this.context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = clampAudioHz(this.context, 2200, 1)
    filter.Q.value = 0.7
    const gain = this.context.createGain()
    gain.gain.value = 0
    source.connect(filter).connect(gain)
    const plug = new IdlePlug(gain, this.output, 1.6)
    kRate(filter.frequency, filter.Q)
    source.start()
    this.combustion = { source, filter, gain, plug, profile }
    this.lastCombustionGain = NaN
    this.lastCombustionCutHz = NaN
  }

  /** Reset deterministic sequence and silence in-flight one-shots when entering a new world. */
  reseed(seed: number): void {
    this.rngState = (seed | 0) ^ 0x2c1b3c6d
    this.nextIceAt = NaN
    this.nextEmberAt = NaN
    this.stopActiveEvents()
  }

  private rand(): number {
    const [next, u] = nextSeededUnit(this.rngState)
    this.rngState = next
    return u
  }

  private stopActiveEvents(): void {
    if (this.activeEvents.size === 0) return
    for (const stop of [...this.activeEvents]) stop()
    this.activeEvents.clear()
  }

  update(input: PlanetaryMicroBedInput, knownNow?: number): PlanetaryMicroBedMix {
    const mix = planetaryMicroBedMix(input, this.scratch)
    if (this.disposed) return mix
    const now = knownNow ?? this.context.currentTime
    if (!Number.isFinite(now)) return mix

    this.plug.step(mix.gustGain, now)

    if (mix.combustionGain > 1e-4) {
      this.ensureCombustion(mix.combustionProfile)
    }
    if (this.combustion) {
      this.combustion.plug.step(mix.combustionGain, now)
      if (!(Math.abs(mix.combustionGain - this.lastCombustionGain) <= 1e-4)) {
        this.lastCombustionGain = mix.combustionGain
        this.combustion.gain.gain.setTargetAtTime(mix.combustionGain, now, mix.combustionGain > 0 ? 0.35 : 0.25)
      }
      if (mix.combustionGain > 1e-4) {
        const cutHz = clampAudioHz(this.context, mix.combustionCutHz, 1)
        if (!(Math.abs(cutHz - this.lastCombustionCutHz) <= 10)) {
          this.lastCombustionCutHz = cutHz
          this.combustion.filter.frequency.setTargetAtTime(cutHz, now, 0.3)
        }
      }
    }

    if (!(Math.abs(mix.gustGain - this.lastGustGain) <= 1e-4)) {
      this.lastGustGain = mix.gustGain
      this.gustGain.gain.setTargetAtTime(mix.gustGain, now, mix.gustGain > 0 ? 0.45 : 0.3)
    }
    const lfoTarget = mix.gustGain > 1e-4 ? 0.35 : 0
    if (!(Math.abs(lfoTarget - this.lastLfoDepth) <= 1e-4)) {
      this.lastLfoDepth = lfoTarget
      this.gustLfoDepth.gain.setTargetAtTime(lfoTarget, now, 0.5)
    }
    if (mix.gustGain > 1e-4) {
      const hz = clampAudioHz(this.context, mix.gustHz, 1)
      if (!(Math.abs(hz - this.lastGustHz) <= 0.5)) {
        this.lastGustHz = hz
        this.gustFilter.frequency.setTargetAtTime(hz, now, 0.5)
      }
      if (!(Math.abs(mix.gustQ - this.lastGustQ) <= 0.02)) {
        this.lastGustQ = mix.gustQ
        this.gustFilter.Q.setTargetAtTime(mix.gustQ, now, 0.5)
      }
      if (!(Math.abs(mix.gustRate - this.lastGustRate) <= 0.01)) {
        this.lastGustRate = mix.gustRate
        this.gustLfo.frequency.setTargetAtTime(mix.gustRate, now, 0.6)
      }
    }

    // Silence in-flight one-shot ambient events immediately when muted, disabled, or submerged.
    if (!input.enabled || muted.value || mix.iceCreakGain + mix.emberGain <= 1e-4) {
      this.stopActiveEvents()
      this.nextIceAt = NaN
      this.nextEmberAt = NaN
      return mix
    }

    // Seeded distant glacial ice creak scheduling.
    if (mix.iceCreakRate > 0 && mix.iceCreakGain > 1e-4) {
      if (!Number.isFinite(this.nextIceAt)) {
        this.nextIceAt = now + (0.35 + this.rand() * 0.9) / mix.iceCreakRate
      } else if (now >= this.nextIceAt) {
        this.nextIceAt = now + (0.55 + this.rand() * 1.1) / mix.iceCreakRate
        if (this.activeEvents.size < MAX_ACTIVE_EVENTS) {
          const eventSeed = this.rngState
          this.rand()
          let stopHandle: () => void = () => {}
          stopHandle = synthGlacialIceCreak(this.context, this.eventBus, this.white, mix.iceCreakGain, eventSeed, () => {
            this.activeEvents.delete(stopHandle)
          })
          this.activeEvents.add(stopHandle)
        }
      }
    } else {
      this.nextIceAt = NaN
    }

    // Seeded hearth / lava ember crackle scheduling.
    if (mix.emberRate > 0 && mix.emberGain > 1e-4) {
      if (!Number.isFinite(this.nextEmberAt)) {
        this.nextEmberAt = now + (0.2 + this.rand() * 0.65) / mix.emberRate
      } else if (now >= this.nextEmberAt) {
        this.nextEmberAt = now + (0.4 + this.rand() * 1.15) / mix.emberRate
        if (this.activeEvents.size < MAX_ACTIVE_EVENTS) {
          const eventSeed = this.rngState
          this.rand()
          let stopHandle: () => void = () => {}
          stopHandle = synthEmberCrackle(this.context, this.eventBus, this.white, mix.emberGain, eventSeed, () => {
            this.activeEvents.delete(stopHandle)
          })
          this.activeEvents.add(stopHandle)
        }
      }
    } else {
      this.nextEmberAt = NaN
    }

    return mix
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopActiveEvents()
    this.plug.unplug()
    if (this.combustion) {
      this.combustion.plug.unplug()
      try { this.combustion.source.stop() } catch { /* already stopped */ }
      this.combustion.source.disconnect()
      this.combustion.filter.disconnect()
      this.combustion.gain.disconnect()
      this.combustion = undefined
    }
    for (let i = 0; i < this.sources.length; i++) {
      try { this.sources[i].stop() } catch { /* already stopped */ }
    }
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
    this.sources.length = 0
    this.nodes.length = 0
  }
}
