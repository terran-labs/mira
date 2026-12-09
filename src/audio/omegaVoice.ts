/**
 * The Omega's voice (issue 451): an electric truck, entirely synthesised. No recordings, no
 * audio files. It is nothing like the buggy's motor: a smooth low hum that rises with speed, a
 * thin inverter whine above it that comes in with torque and glides up the harmonics, a short
 * mechanical whir while the roof panels move with a latch as they seat, and a faint servo hum
 * while every wheel is turned for crab steer. Under water all of it goes dull.
 *
 * Standalone: it knows nothing of the engine mix (Engine.ts) or of the vehicle. Whoever wires
 * it gives it an output node and, once a frame, what the truck is doing:
 *
 *   const voice = new OmegaVoice(context, vehicleBus)
 *   voice.update({ speed, throttle, grounded, submerged, roofOpen, crab }, dt, playing)
 *   voice.dispose()
 *
 * Graph, built once and driven only by AudioParam targets afterwards:
 *
 *   2 hum saws (a few cents apart) -> hum lowpass -> hum gain ---+
 *   2 whine sines (5th and 7.5th harmonic) -> whine gain --------+-> water lowpass -> out
 *   roof triangle -> roof gain ----------------------------------+
 *   latch square -> latch gain (a scheduled click) --------------+
 *   2 servo sines -> servo gain ---------------------------------+
 *
 * The whole graph is unplugged at its output while it is silent (Engine.ts IdlePlug), and Web
 * Audio computes only what the destination pulls: a truck that is parked and quiet, or not in
 * play, costs the audio thread nothing.
 */
import { IdlePlug, unit } from './Engine'
import { engineVolume } from './params'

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
}

export interface OmegaMix {
  /** The hum: its gain, its fundamental (Hz) and its lowpass (Hz). */
  hum: number; pitch: number; humCutoff: number
  /** The inverter whine: its gain and the frequency of its lower tone (Hz). */
  whine: number; whinePitch: number
  /** The roof's whir: its gain and pitch (Hz). */
  roof: number; roofPitch: number
  /** The crab steer servos: their gain. */
  servo: number
  /** The lowpass everything passes through (Hz): wide open in air, dull under water. */
  cutoff: number
}

/** The hum's fundamental at rest and at top speed, Hz. */
const HUM_LOW = 46, HUM_HIGH = 172
/** The whine's lower tone is this harmonic of the hum; its upper one WHINE_UPPER times that. */
const WHINE_HARMONIC = 5, WHINE_UPPER = 1.5
/** Levels on the bus at engine volume 1. */
const HUM = 0.32, WHINE = 0.11, ROOF = 0.1, SERVO = 0.035, LATCH = 0.16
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
 *   - The hum is there whenever the truck moves or pulls, fuller under load and silent parked,
 *     and its pitch follows speed alone, so lifting off does not drop the note as a gas engine's does.
 *   - The whine needs torque: it is silent coasting, and climbs the harmonics with speed.
 *   - Off the ground the wheels spin free: the hum thins and the whine keeps going.
 */
export function omegaMix(m: OmegaMotion, roofRate: number, enabled: boolean, level = 1, out: OmegaMix = { hum: 0, pitch: HUM_LOW, humCutoff: 400, whine: 0, whinePitch: HUM_LOW * WHINE_HARMONIC, roof: 0, roofPitch: ROOF_LOW, servo: 0, cutoff: OPEN_HZ }): OmegaMix {
  const top = Math.max(5, num(m.topSpeed ?? 42, 42))
  const pace = unit(Math.abs(num(m.speed)) / top), torque = unit(Math.abs(num(m.throttle)))
  const wet = unit(num(m.submerged)), volume = enabled ? Math.max(0, num(engineVolume.value)) * Math.max(0, num(level, 1)) : 0
  // A little faster than linear at the bottom, so pulling away is heard at once.
  const glide = Math.sqrt(pace)
  out.pitch = HUM_LOW + (HUM_HIGH - HUM_LOW) * glide
  out.humCutoff = 260 + 1900 * unit(0.25 * pace + 0.75 * torque)
  // Standing still with the pedal up it is silent, as an electric truck is: the hum comes in over the first metre a second.
  const live = unit(Math.abs(num(m.speed)) / 1.5 + torque * 4)
  out.hum = volume * HUM * (0.16 * live + 0.34 * pace + 0.5 * torque) * (m.grounded ? 1 : 0.6)
  out.whinePitch = out.pitch * WHINE_HARMONIC
  out.whine = volume * WHINE * torque * (0.35 + 0.65 * glide)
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
  private readonly hums: OscillatorNode[] = []
  private readonly whines: OscillatorNode[] = []
  private readonly roofTone: OscillatorNode
  private readonly humFilter: BiquadFilterNode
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
    const gain = (): GainNode => { const g = own(context.createGain()); g.gain.value = 0; return g }
    this.water = own(context.createBiquadFilter()); this.water.type = 'lowpass'; this.water.Q.value = 0.5; this.water.frequency.value = OPEN_HZ
    this.humFilter = own(context.createBiquadFilter()); this.humFilter.type = 'lowpass'; this.humFilter.Q.value = 0.7; this.humFilter.frequency.value = 400
    this.humGain = gain(); this.whineGain = gain(); this.roofGain = gain(); this.latchGain = gain(); this.servoGain = gain()
    // The hum: two saws a few cents apart, so it is wide and slowly moving, never a buzz.
    for (const cents of [-6, 6]) { const o = osc('sawtooth', HUM_LOW); o.detune.value = cents; o.connect(this.humFilter); this.hums.push(o) }
    this.humFilter.connect(this.humGain).connect(this.water)
    for (let i = 0; i < 2; i++) { const o = osc('sine', HUM_LOW * WHINE_HARMONIC); o.connect(this.whineGain); this.whines.push(o) }
    this.whineGain.connect(this.water)
    this.roofTone = osc('triangle', ROOF_LOW)
    this.roofTone.connect(this.roofGain).connect(this.water)
    osc('square', 96).connect(this.latchGain).connect(this.water)
    for (const hz of SERVO_TONES) osc('sine', hz).connect(this.servoGain)
    this.servoGain.connect(this.water)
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
    aim(this.humGain.gain, mix.hum, 0.08)
    aim(this.humFilter.frequency, mix.humCutoff, 0.1)
    for (const o of this.hums) aim(o.frequency, mix.pitch, 0.07)
    aim(this.whineGain.gain, mix.whine, 0.06)
    aim(this.whines[0].frequency, mix.whinePitch, 0.07)
    aim(this.whines[1].frequency, mix.whinePitch * WHINE_UPPER, 0.07)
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
