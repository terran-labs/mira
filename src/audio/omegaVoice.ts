/**
 * The Omega's voice (issues 451 & 500): a deep resonant electric space-vehicle drive, entirely
 * synthesised. No recordings, no audio files, no raw sawtooth buzz.
 *
 * Standalone: it knows nothing of the engine mix (Engine.ts) or of the vehicle. Whoever wires
 * it gives it an output node and, once a frame, what the truck is doing:
 *
 *   const voice = new OmegaVoice(context, vehicleBus)
 *   voice.update({ speed, throttle, grounded, submerged, roofOpen, crab }, dt, playing)
 *   voice.dispose()
 *
 * Graph, built once and driven only by k-rate AudioParam targets afterwards:
 *
 *   sub sine (1.0x, 0.45) -------------------+
 *   2 body triangles (1.0x, ±3.5c, 0.22 ea) -+-> hum lowpass (Q ~ 1.9, 135..560 Hz) -> hum gain --+
 *   fifth sine (1.5x, +2.5c, 0.24) ----------+                                                    |
 *   2 shimmer sines (4x and 6x, +4c upper) ----> whine gain --------------------------------------+-> water lowpass -> out
 *   roof triangle -> roof gain -------------------------------------------------------------------+
 *   latch square -> latch gain (a scheduled click) -----------------------------------------------+
 *   2 servo sines -> servo gain ------------------------------------------------------------------+
 *
 * The whole graph is unplugged at its output while it is silent (Engine.ts IdlePlug), and Web
 * Audio computes only what the destination pulls: a truck that is parked and quiet, or not in
 * play, costs the audio thread nothing.
 */
import { IdlePlug, unit } from './Engine'
import { kRate } from './kRate'
import { engineVolume, omegaAirWhine, omegaBaseHz, omegaResonance, omegaShimmer, omegaSpanHz } from './params'

/** What the truck is doing this frame. */
export interface OmegaMotion {
  /** Speed over the ground, m/s. */
  speed: number
  /** -1 full reverse to 1 full ahead. */
  throttle: number
  /** At least one wheel on the ground. */
  grounded: boolean
  /** 0 in air to 1 with the cabin under water. */
  submerged: number
  /** 0 the roof on to 1 off (Omega.roofOpen). */
  roofOpen: number
  /** -1 to 1: how far the wheels are turned for crab steer. */
  crab: number
  /** The build's top speed, m/s. Left out: 42. */
  topSpeed?: number
  /** Peak unloaded wheel rim speed (m/s) while airborne, driving free-rev pitch (#555). */
  wheelSpeed?: number
  /** Drivetrain spin-up envelope (0..1) from AirGyroState while airborne (#555). */
  airSpool?: number
}

export interface OmegaMix {
  /** The hum: its gain, its fundamental (Hz), its lowpass cutoff (Hz), and its resonance Q. */
  hum: number; pitch: number; humCutoff: number; humQ: number
  /** The turbine shimmer: its gain and the frequency of its lower tone (Hz). */
  whine: number; whinePitch: number
  /** The roof's whir: its gain and pitch (Hz). */
  roof: number; roofPitch: number
  /** The crab steer servos: their gain. */
  servo: number
  /** The lowpass everything passes through (Hz): wide open in air, dull under water. */
  cutoff: number
}

/** Fallback hum fundamental at rest and span, Hz (live-tunable via audio.omegaBaseHz / audio.omegaSpanHz). */
const HUM_BASE_DEFAULT = 36, HUM_SPAN_DEFAULT = 60
/** The shimmer's lower tone is this harmonic of the hum; its upper one WHINE_UPPER times that (4x and 6x). */
const WHINE_HARMONIC = 4, WHINE_UPPER = 1.5
/** Consonant core sub-mix gains before the resonant hum filter. */
const SUB_GAIN = 0.45, BODY_GAIN = 0.22, FIFTH_GAIN = 0.24
/** Levels on the bus at engine volume 1. */
const HUM = 0.42, ROOF = 0.1, SERVO = 0.035, LATCH = 0.16
/** The roof's whir, Hz, opening and closing ends. */
const ROOF_LOW = 190, ROOF_HIGH = 330
/** The servos' two tones, Hz. */
const SERVO_TONES = [412, 618] as const
/** The water lowpass: open, and fully under. */
const OPEN_HZ = 16000, WET_HZ = 620
/** A roof moving slower than this (per second) is not moving. */
const ROOF_STILL = 0.02

const num = (v: number, fallback = 0): number => Number.isFinite(v) ? v : fallback

/**
 * The mix for a moment. `roofRate` is how fast the roof is moving, per second (signed: opening
 * is positive). Pure, and finite whatever it is given.
 *   - The deep resonant hum carries whenever the truck moves or pulls, fuller under load and
 *     silent parked, and its pitch follows speed alone, so lifting off keeps a clean electric glide.
 *   - The silky turbine shimmer needs torque: it is silent coasting, and stays well below harsh
 *     1 to 4 kHz frequencies at cruising speed.
 *   - Off the ground coasting the hum thins; under throttle or reverse, the unloaded wheels
 *     spool pitch, inverter shimmer and filter resonance smoothly up toward free-rev RPM (#555),
 *     dropping cleanly back to loaded ground pitch on touchdown.
 */
export function omegaMix(m: OmegaMotion, roofRate: number, enabled: boolean, level = 1, out: OmegaMix = { hum: 0, pitch: HUM_BASE_DEFAULT, humCutoff: 135, humQ: 1.9, whine: 0, whinePitch: HUM_BASE_DEFAULT * WHINE_HARMONIC, roof: 0, roofPitch: ROOF_LOW, servo: 0, cutoff: OPEN_HZ }): OmegaMix {
  const top = Math.max(5, num(m.topSpeed ?? 42, 42))
  const pace = unit(Math.abs(num(m.speed)) / top), torque = unit(Math.abs(num(m.throttle)))
  const wet = unit(num(m.submerged)), volume = enabled ? Math.max(0, num(engineVolume.value)) * Math.max(0, num(level, 1)) : 0
  const baseHz = Math.max(12, Math.min(200, num(omegaBaseHz.value, HUM_BASE_DEFAULT)))
  const spanHz = Math.max(10, Math.min(400, num(omegaSpanHz.value, HUM_SPAN_DEFAULT)))
  const shimmer = Math.max(0, Math.min(1, num(omegaShimmer.value, 0.055)))
  const baseQ = Math.max(0.5, Math.min(6, num(omegaResonance.value, 1.9)))
  const airWhineScale = Math.max(0, Math.min(2, num(omegaAirWhine.value, 0)))
  // Airborne unloaded drivetrain spool (#555, re-voiced warmly for #670): strictly 0 when
  // grounded or coasting, ramps smoothly into a deep electric-spacecraft turbine swell under
  // throttle/reverse while keeping Q, shimmer pitch, and airborne loudness noticeably gentler
  // than loaded ground drive.
  let airRev = 0
  let effectivePace = pace
  if (!m.grounded && torque > 0 && airWhineScale > 0) {
    const rawSpool = m.airSpool !== undefined ? unit(num(m.airSpool)) : 0
    const spoolSmooth = rawSpool * rawSpool * (3 - 2 * rawSpool)
    const wheelPace = m.wheelSpeed !== undefined ? unit(Math.abs(num(m.wheelSpeed)) / top) : 0
    const envelope = m.airSpool !== undefined
      ? spoolSmooth * (0.45 + 0.55 * Math.max(wheelPace, torque))
      : wheelPace * torque
    airRev = unit(envelope * torque)
    const freeRevPace = Math.max(pace, Math.min(1.05, wheelPace * 0.92), 0.72 + 0.23 * torque)
    effectivePace = pace + (freeRevPace - pace) * airRev * Math.min(1, airWhineScale)
  }
  // Heavier electric glide (pace^0.78): cruises around ~70 Hz instead of a 133 Hz insect buzz.
  const glide = Math.pow(Math.max(0, effectivePace), 0.78)
  out.pitch = Math.min(480, baseHz + spanHz * glide)
  const rawHumCutoff = 135 + 245 * glide + 180 * torque + 95 * airRev * airWhineScale
  out.humCutoff = !m.grounded && airRev > 0 ? Math.min(720, rawHumCutoff) : Math.min(2400, rawHumCutoff)
  out.humQ = Math.min(6, baseQ + 0.55 * airRev * airWhineScale)
  // Standing still with the pedal up it is silent, as an electric truck is: the hum comes in over the first metre a second.
  const live = unit(Math.abs(num(m.speed)) / 1.5 + torque * 4)
  const airHumScale = m.grounded ? 1 : 0.44 + 0.14 * airRev * Math.min(1, airWhineScale)
  out.hum = volume * HUM * (0.16 * live + 0.34 * pace + 0.5 * torque) * airHumScale
  const rawWhinePitch = out.pitch * WHINE_HARMONIC * (1 + 0.06 * airRev * Math.min(1, airWhineScale))
  out.whinePitch = !m.grounded && airWhineScale > 0
    ? Math.min(360, rawWhinePitch)
    : Math.min(2600, rawWhinePitch)
  const airWhineGainScale = m.grounded ? 1 : 0.32 + 0.18 * airRev * Math.min(1, airWhineScale)
  out.whine = volume * shimmer * torque * (0.15 + 0.85 * Math.min(1.35, effectivePace)) * airWhineGainScale
  const moving = Math.abs(num(roofRate)) > ROOF_STILL ? 1 : 0, travel = unit(num(m.roofOpen))
  out.roofPitch = ROOF_LOW + (ROOF_HIGH - ROOF_LOW) * (num(roofRate) >= 0 ? travel : 1 - travel)
  out.roof = volume * ROOF * moving
  out.servo = volume * SERVO * unit(Math.abs(num(m.crab)))
  // Under water the highs go: an exponential fall, as the ear hears pitch.
  out.cutoff = OPEN_HZ * Math.pow(WET_HZ / OPEN_HZ, wet)
  return out
}

/** Schedule the latch's click on its gain: up in a few milliseconds, gone in a tenth of a second. Returns when it ends. */
export function scheduleLatch(gain: AudioParam, now: number, level: number): number {
  const peak = Math.max(0, num(level))
  gain.cancelScheduledValues(now)
  gain.setValueAtTime(0, now)
  if (peak > 0) {
    gain.linearRampToValueAtTime(peak, now + 0.004)
    gain.exponentialRampToValueAtTime(Math.max(1e-4, peak * 0.01), now + 0.09)
  }
  gain.setValueAtTime(0, now + 0.1)
  return now + 0.1
}

export class OmegaVoice {
  private readonly nodes: AudioNode[] = []
  private readonly sources: OscillatorNode[] = []
  private readonly subOsc: OscillatorNode
  private readonly bodyOscs: OscillatorNode[] = []
  private readonly fifthOsc: OscillatorNode
  private readonly whines: OscillatorNode[] = []
  private readonly roofTone: OscillatorNode
  private readonly humFilter: BiquadFilterNode
  private readonly whineFilter: BiquadFilterNode
  private readonly humGain: GainNode
  private readonly whineGain: GainNode
  private readonly roofGain: GainNode
  private readonly latchGain: GainNode
  private readonly servoGain: GainNode
  private readonly water: BiquadFilterNode
  private readonly plug: IdlePlug
  private lastRoof = NaN
  private latchUntil = -1
  private disposed = false
  /** The last mix, for diagnostics and tests. */
  readonly last: OmegaMix = omegaMix({ speed: 0, throttle: 0, grounded: true, submerged: 0, roofOpen: 0, crab: 0 }, 0, false)

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const osc = (type: OscillatorType, hz: number): OscillatorNode => {
      const o = own(context.createOscillator()); o.type = type; o.frequency.value = hz
      this.sources.push(o); return o
    }
    const gain = (initial = 0): GainNode => { const g = own(context.createGain()); g.gain.value = initial; return g }
    const baseHz = Math.max(12, num(omegaBaseHz.value, HUM_BASE_DEFAULT))
    const q = Math.max(0.5, num(omegaResonance.value, 1.9))
    this.water = own(context.createBiquadFilter()); this.water.type = 'lowpass'; this.water.Q.value = 0.5; this.water.frequency.value = OPEN_HZ
    this.humFilter = own(context.createBiquadFilter()); this.humFilter.type = 'lowpass'; this.humFilter.Q.value = q; this.humFilter.frequency.value = 135
    // Warm lowpass on the turbine shimmer tones (~780 Hz) so airborne/high-speed shimmer never turns piercing (#670).
    this.whineFilter = own(context.createBiquadFilter()); this.whineFilter.type = 'lowpass'; this.whineFilter.Q.value = 0.7; this.whineFilter.frequency.value = 780
    this.humGain = gain(); this.whineGain = gain(); this.roofGain = gain(); this.latchGain = gain(); this.servoGain = gain()

    // 4-oscillator consonant resonant core: zero raw sawtooth buzz.
    const subMix = gain(SUB_GAIN)
    this.subOsc = osc('sine', baseHz)
    this.subOsc.connect(subMix).connect(this.humFilter)

    const bodyMix = gain(BODY_GAIN)
    for (const cents of [-3.5, 3.5]) {
      const o = osc('triangle', baseHz)
      o.detune.value = cents
      o.connect(bodyMix)
      this.bodyOscs.push(o)
    }
    bodyMix.connect(this.humFilter)

    const fifthMix = gain(FIFTH_GAIN)
    this.fifthOsc = osc('sine', baseHz * 1.5)
    this.fifthOsc.detune.value = 2.5
    this.fifthOsc.connect(fifthMix).connect(this.humFilter)

    this.humFilter.connect(this.humGain).connect(this.water)

    // Silky futuristic turbine shimmer at 4x and 6x fundamental (+4 cents upper detune).
    const shimmerLow = osc('sine', baseHz * WHINE_HARMONIC)
    const shimmerHigh = osc('sine', baseHz * WHINE_HARMONIC * WHINE_UPPER)
    shimmerHigh.detune.value = 4
    shimmerLow.connect(this.whineGain)
    shimmerHigh.connect(this.whineGain)
    this.whines.push(shimmerLow, shimmerHigh)
    this.whineGain.connect(this.whineFilter).connect(this.water)

    this.roofTone = osc('triangle', ROOF_LOW)
    this.roofTone.connect(this.roofGain).connect(this.water)
    osc('square', 96).connect(this.latchGain).connect(this.water)
    for (const hz of SERVO_TONES) osc('sine', hz).connect(this.servoGain)
    this.servoGain.connect(this.water)

    kRate(
      this.subOsc.frequency,
      this.bodyOscs[0].frequency,
      this.bodyOscs[1].frequency,
      this.fifthOsc.frequency,
      this.whines[0].frequency,
      this.whines[1].frequency,
      this.roofTone.frequency,
      this.humFilter.frequency,
      this.humFilter.Q,
      this.whineFilter.frequency,
      this.whineFilter.Q,
      this.water.frequency,
    )

    // Unplugged until it has something to say; 0.6 s covers every fade below.
    this.plug = new IdlePlug(this.water, output, 0.6)
    for (const o of this.sources) o.start()
  }

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }
  /** Whether the graph is plugged into its output: false whenever it has been silent for a moment. */
  get connected(): boolean { return this.plug.connected }

  /**
   * Once a frame. `enabled` is false outside play (the lobby, a pause) and for a vehicle that is
   * not an Omega. `level` is whatever else scales it (distance, the mix).
   */
  update(motion: OmegaMotion, dt: number, enabled: boolean, knownNow?: number, level = 1): OmegaMix {
    if (this.disposed) return this.last
    const now = knownNow ?? this.context.currentTime
    const roof = unit(num(motion.roofOpen))
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0
    const roofRate = step > 0 && Number.isFinite(this.lastRoof) ? (roof - this.lastRoof) / step : 0
    const mix = omegaMix(motion, roofRate, enabled, level, this.last)
    // The panels seat: a latch, the moment the roof arrives fully on or fully off.
    if (enabled && Number.isFinite(this.lastRoof) && roof !== this.lastRoof && (roof === 0 || roof === 1)) {
      this.latchUntil = scheduleLatch(this.latchGain.gain, now, LATCH * Math.max(0, num(engineVolume.value)) * Math.max(0, num(level, 1)))
    }
    this.lastRoof = roof
    const aim = (p: AudioParam, value: number, time: number) => p.setTargetAtTime(value, now, time)
    aim(this.humGain.gain, mix.hum, 0.1)
    aim(this.humFilter.frequency, mix.humCutoff, 0.12)
    aim(this.humFilter.Q, mix.humQ, 0.1)
    aim(this.subOsc.frequency, mix.pitch, 0.09)
    for (const o of this.bodyOscs) aim(o.frequency, mix.pitch, 0.09)
    aim(this.fifthOsc.frequency, mix.pitch * 1.5, 0.09)
    aim(this.whineGain.gain, mix.whine, 0.09)
    aim(this.whines[0].frequency, mix.whinePitch, 0.09)
    aim(this.whines[1].frequency, mix.whinePitch * WHINE_UPPER, 0.09)
    aim(this.roofGain.gain, mix.roof, 0.04)
    aim(this.roofTone.frequency, mix.roofPitch, 0.05)
    aim(this.servoGain.gain, mix.servo, 0.08)
    aim(this.water.frequency, mix.cutoff, 0.15)
    this.plug.step(mix.hum + mix.whine + mix.roof + mix.servo + (now < this.latchUntil ? 1 : 0), now)
    return mix
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.plug.unplug()
    for (const o of this.sources) { try { o.stop() } catch { /* never started, or already stopped */ } }
    for (const node of this.nodes) { try { node.disconnect() } catch { /* already disconnected */ } }
    this.nodes.length = 0; this.sources.length = 0
  }
}
