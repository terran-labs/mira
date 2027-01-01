import type { SurfaceKind } from '../world/terrain/surface'
import { holdGain } from './holdGain'
import { hullRoarCutoff, hullRoarShare } from './atmoAcoustics'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import { dirtVolume, engineIdle, engineRange, engineVolume, slipVolume, windVolume } from './params'
import { OmegaVoice, type OmegaMotion } from './omegaVoice'
import { SurfaceMicroFoley, type SurfaceMicroFoleyInput } from './SurfaceMicroFoley'
import { LaunchVoice } from './launchVoice'

interface GasJets { belly: number; boost: number; retro: number; pitch: number; yaw: number; roll: number }

/** Light valves cut through the low roar of the four main bells. Bias the
 * stereo image toward the firing side or the nearer, rear yaw nozzle. */
export function gasVoice(jets: GasJets | undefined, load: number, out = { hz: 0, pan: 0, sharp: false }) {
  const main = jets ? Math.max(jets.boost, jets.belly) : load
  out.sharp = main <= 0
  out.hz = out.sharp ? 3200 + 1500 * load : 540 + 540 * load
  out.pan = jets ? Math.max(-0.7, Math.min(0.7, jets.roll * 0.65 - jets.yaw * 0.5)) : 0
  return out
}

export function repulsorHumGain(load = 0): number { return unit(load) * .27 * engineVolume.value }

export interface MotionAudio { repulsorLoad?: number; repulsorBurst?: number; thrusterLoad?: number; thrusterJets?: GasJets; speed: number; throttle: number; airborne: boolean; grounded?: boolean; submerged?: number; roofOpen?: number; crab?: number; topSpeed?: number; wheelSpeed?: number; airSpool?: number; /** Launch mode (#922): armed, squatting on its brakes. */ launchArmed?: boolean; /** Launch mode (#922): 0 to 1 as the armed truck's motor spins up. */ launchCharge?: number; /** Launch mode (#922): 1 falling to 0 through the surge. */ launchSurge?: number; /** Accepted local Buggy air throttle magnitude (0..1), independent of motor spool. */ airDrive?: number; kind?: string; wings?: boolean; slip?: number; altitude?: number; clearance?: number; zorbed?: boolean; /** Fraction of reported wheels or track pods carrying the vehicle on dry ground. */ rollingContact?: number; /** Sampled dry surface for local rolling, independent of scrub. */ rollingSurface?: SurfaceKind; /** Metres per second the body moves sideways (along its right axis) with at least two wheels down: a slide. */ slide?: number; /** The ground under a sliding vehicle (src/world/terrain/surface.ts), read only while it slides. */ surface?: string }
export const unit = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))
const INV_55 = 1 / 55
const INV_600 = 1 / 600
const INV_30 = 1 / 30
const INV_25 = 1 / 25
/** Shape the motor spool with the same smooth ramp as the wheel gyro. */
export function airMotorLoad(spool = 0): number {
  const s = unit(spool)
  return s * s * (3 - 2 * s)
}
function throttleLoad(m: MotionAudio): number {
  if (m.airborne && m.airSpool !== undefined) return airMotorLoad(m.airSpool)
  return m.kind === 'jet' ? unit(m.throttle) : unit(Math.abs(m.throttle))
}
function buggyAirDrive(m: MotionAudio): number {
  return m.airborne && !m.wings && !m.zorbed && (m.kind === 'buggy' || m.kind === 'buggy-syn3h') ? unit(m.airDrive ?? 0) : 0
}
export interface MotionMixOut { pitch: number; engine: number; dirt: number; wind: number }
export function motionMix(motion: MotionAudio, out: MotionMixOut = { pitch: 0, engine: 0, dirt: 0, wind: 0 }, transmission = 1): MotionMixOut {
  const speed = unit(Math.abs(motion.speed) * INV_55), load = throttleLoad(motion)
  out.pitch = engineIdle.value + engineRange.value * (speed * .72 + load * .28)
  // Power is audible as soon as the gyro accepts the pedal. The pitch still
  // follows the slower wheel spin, including its decay after release.
  const power = Math.max(load, buggyAirDrive(motion))
  out.engine = motion.kind === 'jet'
    ? engineVolume.value * (0.05 + load * 0.67 + speed * 0.28 * load)
    : engineVolume.value * (.22 + power * .5 + speed * .28)
  // Keep the hull's residual road vibration in vacuum. Remote voices use
  // the neutral default here and already pass through the atmospheric bus.
  out.dirt = motion.airborne ? 0 : dirtVolume.value * Math.sqrt(speed) * hullRoarShare(transmission)
  out.wind = windVolume.value * unit(speed * speed + (motion.airborne ? .25 : 0) + unit((motion.altitude ?? 0) * INV_600) * .3)
  return out
}
/** Blend a circular overlap so decoded loops and generated noise have no boundary jump. */
export function seamlessBuffer(context: BaseAudioContext, input: AudioBuffer): AudioBuffer {
  const overlap = Math.min(Math.floor(context.sampleRate * .08), Math.floor(input.length / 4)), length = input.length - overlap
  const out = context.createBuffer(input.numberOfChannels, length, input.sampleRate)
  for (let c = 0; c < input.numberOfChannels; c++) {
    const src = input.getChannelData(c), dst = out.getChannelData(c)
    dst.set(src.subarray(overlap))
    for (let i = 0; i < overlap; i++) { const t = i / overlap; dst[length - overlap + i] = src[input.length - overlap + i] * (1 - t) + src[i] * t }
  }
  return out
}
const INV_2P31 = 1 / 2147483648
const INV_1035 = 1 / 1.035
export function noiseBuffer(context: BaseAudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, context.sampleRate * 3, context.sampleRate), data = buffer.getChannelData(0)
  let last = 0, seed = 1777
  for (let i = 0; i < data.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; last = (last + (seed * INV_2P31 - 1) * .035) * INV_1035; data[i] = last * 5 }
  return seamlessBuffer(context, buffer)
}
/**
 * The tyre squeal this replaced (16 November 2026), kept for the before and after report: a
 * triangle tone of 700 to 1150 Hz, heard whenever a grounded wheel's lateral slip passed 2 m/s.
 * At 100 m/s that is a slip angle of about one degree, so it sounded in ordinary fast driving,
 * and the triangle's odd harmonics put a narrow tone at 2.1 to 5.8 kHz.
 */
export const LEGACY_SLIP = (slip: number, airborne: boolean) => airborne ? 0 : unit((slip - 2) / 14)

/**
 * The scrub follows the body sliding sideways, not the wheels' contact slip: a bump or a landing
 * kicks single wheels sideways at up to 150 m/s for a frame or two (measured on rough ground),
 * while the body barely moves sideways (under 3 m/s). A real slide moves the whole vehicle.
 * SLIP_ALLOW (m/s) plus SLIP_ALLOW_PER_MS per m/s of speed is the sideways speed allowed before
 * the scrub starts: about 4.5 degrees of slip angle at 50 m/s, 3 at 100.
 */
export const SLIP_ALLOW = 2.5
export const SLIP_ALLOW_PER_MS = 0.03
/** Sideways speed beyond the allowance over which the scrub rises to full, growing with speed. */
const SLIP_SPAN = 4, SLIP_SPAN_PER_MS = 0.04
/**
 * How each ground colours the scrub: `centre` (Hz) of its noise band at full slide, `body`
 * the share of low rumble under it, `grit` the depth of its roughness and `rate` (Hz) how
 * coarse that roughness is. Loose ground hisses; rock is coarse; ice is smooth and quiet.
 */
const SCRUB: Record<string, { centre: number; body: number; grit: number; rate: number; level: number }> = {
  sand: { centre: 1150, body: 0.25, grit: 0.25, rate: 31, level: 0.8 },
  dust: { centre: 1050, body: 0.3, grit: 0.3, rate: 27, level: 0.85 },
  regolith: { centre: 1000, body: 0.35, grit: 0.35, rate: 23, level: 0.85 },
  snow: { centre: 900, body: 0.3, grit: 0.15, rate: 19, level: 0.6 },
  ice: { centre: 800, body: 0.15, grit: 0.1, rate: 15, level: 0.45 },
  rock: { centre: 650, body: 0.6, grit: 0.6, rate: 13, level: 1 },
  road: { centre: 700, body: 0.5, grit: 0.45, rate: 17, level: 0.9 },
  glass: { centre: 750, body: 0.4, grit: 0.5, rate: 15, level: 0.9 },
  mud: { centre: 450, body: 0.8, grit: 0.4, rate: 9, level: 0.85 },
  grass: { centre: 700, body: 0.5, grit: 0.3, rate: 21, level: 0.8 },
  soil: { centre: 650, body: 0.55, grit: 0.4, rate: 17, level: 0.9 },
  track: { centre: 650, body: 0.55, grit: 0.4, rate: 17, level: 0.9 },
}
/** Bend the existing dirt filter around its normal center, without adding gain. */
const ROLLING_SHIFT: Partial<Record<SurfaceKind, number>> = {
  sand: 190, dust: 145, regolith: 120, glass: 95, track: 70, rock: 40,
  road: -55, grass: -75, ice: -105, snow: -125, mud: -145,
}

const SCRUB_GENERAL = { centre: 750, body: 0.5, grit: 0.4, rate: 17, level: 0.9 }

/** Light tyre or track texture in the dirt bed. Let the distinct scrub take over in a slide. */
export function rollingDetail(m: MotionAudio): number {
  if (m.airborne || m.grounded === false || m.zorbed || (m.submerged ?? 0) > 0) return 0
  const speed = unit((Math.abs(m.speed) - 2) / 20)
  const sliding = unit(((m.slide ?? 0) - SLIP_ALLOW) / 5)
  return unit(m.rollingContact ?? 0) * speed * (1 - sliding) * (1 - .4 * unit((m.slip ?? 0) / 8))
}
/**
 * The tyre scrub for a motion: `level` 0..1 before the Tyre slip volume, the band `centre` in
 * Hz (never above 1.5 kHz), and the surface's body and grit. Silent until the lateral slip
 * passes the allowance for this speed, then eased in, so a slide never switches on.
 */
export interface SlipVoiceOut { level: number; centre: number; body: number; grit: number; rate: number }
export function slipVoice(
  m: Pick<MotionAudio, 'speed' | 'slide' | 'airborne' | 'surface'>,
  out: SlipVoiceOut = { level: 0, centre: 0, body: 0, grit: 0, rate: 0 },
): SlipVoiceOut {
  const speed = Number.isFinite(m.speed) ? Math.abs(m.speed) : 0, slip = m.airborne ? 0 : Math.max(0, Number.isFinite(m.slide ?? 0) ? m.slide ?? 0 : 0)
  const allowance = SLIP_ALLOW + SLIP_ALLOW_PER_MS * speed
  const a = unit((slip - allowance) / (SLIP_SPAN + SLIP_SPAN_PER_MS * speed)), amount = a * a * (3 - 2 * a)
  const ground = SCRUB[m.surface ?? ''] ?? SCRUB_GENERAL
  // Brighter the harder and faster the tyres slide, within the band below the most sensitive part of hearing.
  out.level = amount * ground.level
  out.centre = Math.min(1500, ground.centre * (0.55 + 0.45 * amount) * (0.85 + 0.3 * unit(slip * INV_30)))
  out.body = ground.body
  out.grit = ground.grit
  out.rate = ground.rate * (0.7 + 0.6 * unit(slip * INV_25))
  return out
}
/** Seconds for the heard slide to rise and to fall: brief kicks are smoothed away, a held slide comes through. */
export const SLIDE_ATTACK = 0.15, SLIDE_RELEASE = 0.1
const INV_SLIDE_ATTACK = 1 / SLIDE_ATTACK, INV_SLIDE_RELEASE = 1 / SLIDE_RELEASE
export const followSlide = (held: number, slip: number, dt: number) => {
  if (held === slip || dt <= 0) return held
  const next = held + (slip - held) * (1 - Math.exp(-dt * (slip > held ? INV_SLIDE_ATTACK : INV_SLIDE_RELEASE)))
  return Math.abs(next - slip) < 1e-4 ? slip : next
}
/** The scrub's gain for a `slipVoice` level: on the Tyre slip volume alone, never the Engine volume. */
export const scrubGain = (level: number) => unit(level) * slipVolume.value * 0.25
/** White noise for the scrub and the dive's whoosh (DescentWhoosh.ts), one buffer per context: the engine's noise is red and has little above 500 Hz. */
const whiteBuffers = new WeakMap<BaseAudioContext, AudioBuffer>()
export function whiteBuffer(context: BaseAudioContext): AudioBuffer {
  let buffer = whiteBuffers.get(context)
  if (buffer) return buffer
  buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate)
  const data = buffer.getChannelData(0)
  let seed = 90210
  for (let i = 0; i < data.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; data[i] = seed * INV_2P31 - 1 }
  whiteBuffers.set(context, buffer = seamlessBuffer(context, buffer))
  return buffer
}

export interface VoiceProfileOut { pitch: number; tone: number; toneCutoff: number; roar: number; cutoff: number; pulse: number; depth: number; airPulseDepth: number }
export function voiceProfile(
  m: MotionAudio,
  out: VoiceProfileOut = { pitch: 0, tone: 0, toneCutoff: 820, roar: 0, cutoff: 0, pulse: 0, depth: 0, airPulseDepth: 0 },
  airOverride?: number,
): VoiceProfileOut {
  const speed = unit(Math.abs(m.speed) * INV_55), load = throttleLoad(m), flight = m.wings ? 1 : 0
  const air = unit(airOverride ?? (m.airborne ? 1 : 0))
  const wheelSpeed = unit(Math.abs(m.wheelSpeed ?? 0) * INV_55)
  // Wheel speed adds to the glide pitch. Keep a little wheel-dependent headroom
  // at the body speed cap, where the measured rims may still be catching up.
  const spin = m.airborne && m.airSpool !== undefined
    ? speed + (Math.max(0, wheelSpeed - speed) + .1 * speed * wheelSpeed) * load
    : speed
  const mix = (a: number, b: number) => a + (b - a) * air
  switch (m.kind) {
    case 'jet':
      out.pitch = 58 + load * 86 + speed * 25 * (0.2 + 0.8 * load)
      out.tone = mix(.5 - flight * .3, .34 - flight * .16)
      out.toneCutoff = 280 + load * 100
      out.roar = .05 + load * (.48 + flight * .8)
      out.cutoff = 280 + load * (2370 + flight * 1200)
      out.pulse = 24
      out.depth = .04
      out.airPulseDepth = 0
      return out
    case 'hovercraft':
      // The jump cue supplies the repulsor pulse; ordinary travel has a steady motor and duct rush.
      out.pitch = mix(62 + load * 44 + speed * 20, 56 + load * 36 + speed * 16)
      out.tone = mix(.65, .39)
      out.toneCutoff = mix(620 + speed * 180, 320 + load * 100)
      out.roar = mix(.35 + load * .25 + .25 * (1 - unit((m.clearance ?? 2) * 0.125)), .38 + load * .24 + speed * .14)
      out.cutoff = mix(500 + speed * 850, 350 + load * 220 + speed * 180)
      out.pulse = 0
      out.depth = 0
      out.airPulseDepth = 0
      return out
    case 'tank':
      out.pitch = 27 + load * 18 + speed * 22
      out.tone = mix(1.4, .72)
      out.toneCutoff = mix(480 + load * 140, 360 + load * 80)
      out.roar = .65
      out.cutoff = 210 + load * 170
      out.pulse = 12 + speed * 36
      out.depth = .55
      out.airPulseDepth = 0
      return out
    case 'buggy-classic': {
      const groundPitch = engineIdle.value + engineRange.value * (speed * .72 + load * .28)
      const freePitch = engineIdle.value + engineRange.value * (spin * .72 + load * .28)
      out.pitch = mix(groundPitch, Math.min(freePitch * .86, 78 + load * 75 + spin * 42))
      out.tone = mix(1, .46)
      out.toneCutoff = mix(760 + speed * 240, 420 + load * 100)
      out.roar = mix(.45, .24 + load * .14)
      out.cutoff = mix(300 + load * 450 + speed * 400, 420 + load * 240 + speed * 160)
      out.pulse = mix(16 + speed * 25, 14 + load * 8)
      out.depth = .2
      out.airPulseDepth = air * .05 * (.25 + .75 * load)
      return out
    }
    case 'cyber':
      // Deeper airborne turbine/servo hum (~60..165 Hz) with warm lowpass rolloff (#670).
      out.pitch = mix(72 + load * 95 + speed * 165, 60 + load * 65 + spin * 40)
      out.tone = mix(.82, .37)
      out.toneCutoff = mix(740 + speed * 240, 360 + load * 120)
      out.roar = mix(.16 + speed * .14, .20 + load * .14 + speed * .10)
      out.cutoff = mix(520 + speed * 1400, 380 + load * 220 + speed * 180)
      out.pulse = mix(11, 16 + load * 10)
      out.depth = .08
      out.airPulseDepth = air * .045 * (.3 + .7 * load)
      return out
    case 'rey':
      // Gentle airy maglev hum only when gliding at speed; zero combustion roar on foot.
      out.pitch = 140 + speed * 90; out.tone = .38; out.toneCutoff = 480; out.roar = .04 + speed * .08
      out.cutoff = 420 + speed * 900; out.pulse = 6; out.depth = .03; out.airPulseDepth = 0
      return out
    default: {
      // Buggy airborne (wings folded): warm lower fundamental (~80..210 Hz), gentle flywheel wobble + air rush (#670).
      const drive = buggyAirDrive(m)
      out.pitch = mix(95 + load * 110 + speed * 210, 80 + load * 85 + spin * 45)
      out.tone = mix(.75, .34 + .14 * drive)
      out.toneCutoff = mix(820 + speed * 260, 420 + load * 100)
      out.roar = mix(.14 + speed * .15, .18 + Math.max(load, drive) * .14 + speed * .12)
      out.cutoff = mix(600 + speed * 1700, 450 + load * 220 + speed * 180)
      out.pulse = mix(9, 14 + load * 8)
      out.depth = .06
      out.airPulseDepth = air * .055 * (.25 + .75 * load)
      return out
    }
  }
}
/**
 * How much of its motor a vehicle is heard to run, 0 to 1. A buggy with its wings out is
 * gliding: the hub motors are off, and what is left is the wind and the hum of the wing
 * fields. The jet's engines are what keep it up, so its wings change nothing here.
 */
export function motorLevel(m: MotionAudio): number {
  return (m.wings && m.kind?.startsWith('buggy')) || m.kind === 'omega' || m.kind === 'rey' ? 0 : 1
}
/**
 * A sub-voice that is unplugged at its source while its gain is silent. Web Audio computes only
 * what the destination pulls, so an unplugged chain (its noise, filters and oscillators) costs
 * nothing. It is plugged in the same update that schedules its gain to rise from zero, and
 * unplugged only once the gain has been aimed at zero for `settle` seconds, long enough for the
 * fade to finish, so nothing is cut while it can be heard.
 */
export class IdlePlug {
  private plugged = false
  private quietAt = NaN
  constructor(private readonly from: AudioNode, private readonly to: AudioNode, private readonly settle: number) {}
  get connected(): boolean { return this.plugged }
  /** Disconnect immediately and mark unplugged, e.g. when a fallback voice is retired. */
  unplug(): void {
    this.quietAt = NaN
    if (!this.plugged) return
    this.plugged = false
    try { this.from.disconnect(this.to) } catch { /* already disconnected */ }
  }
  /** `target` is the level the gain was last aimed at (NaN before the first). */
  step(target: number, now: number): void {
    if (target > 1e-4) {
      this.quietAt = NaN
      if (!this.plugged) { this.from.connect(this.to); this.plugged = true }
    } else if (this.plugged) {
      if (Number.isNaN(this.quietAt)) this.quietAt = now
      else if (now - this.quietAt >= this.settle) {
        this.plugged = false
        try { this.from.disconnect(this.to) } catch { /* already disconnected */ }
      }
    }
  }
}
/**
 * A note-triggered sub-voice that connects only while a scheduled note or its tail is sounding.
 * `wake(until)` connects immediately and extends the disconnect deadline; `step(now)` disconnects
 * once `now > until`.
 */
export class TimedPlug {
  private plugged = false
  private until = -1
  constructor(private readonly from: AudioNode, private readonly to: AudioNode) {}
  get connected(): boolean { return this.plugged }
  wake(until: number): void {
    if (!this.plugged) { this.from.connect(this.to); this.plugged = true }
    if (until > this.until) this.until = until
  }
  step(now: number): void {
    if (this.plugged && now > this.until) {
      this.plugged = false
      this.until = -1
      try { this.from.disconnect(this.to) } catch { /* already disconnected */ }
    }
  }
}
/** A fixed graph avoids allocating or clicking when a respawn changes vehicle kind. */
export class Engine {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly tone: GainNode
  private readonly toneFilter: BiquadFilterNode
  private readonly roar: GainNode
  private readonly dirt: GainNode
  private readonly wind: GainNode
  private readonly field: GainNode
  private readonly fieldOsc: OscillatorNode
  /** The tyre scrub: band-passed noise with a low body and a rough grit, on its own volume. */
  private readonly scrub: GainNode
  private readonly scrubBand: BiquadFilterNode
  private readonly scrubBody: GainNode
  /** Silent sub-voices unplugged while quiet (IdlePlug). */
  private readonly scrubPlug: IdlePlug
  private readonly fieldPlug: IdlePlug
  private readonly dirtPlug: IdlePlug
  private readonly thrusterGain: GainNode
  private readonly thrusterBand: BiquadFilterNode
  private readonly gasScratch = { hz: 0, pan: 0, sharp: false }
  private readonly gasPan?: StereoPannerNode
  private readonly thrusterPlug: IdlePlug
  readonly omega: OmegaVoice
  readonly microFoley?: SurfaceMicroFoley
  private readonly foleyInput: SurfaceMicroFoleyInput = { speed: 0, slide: 0, rollingContact: 0, airborne: false, submerged: 0, zorbed: false, transmission: 1, enabled: true }
  private readonly omegaMotion: OmegaMotion = { speed: 0, throttle: 0, grounded: true, submerged: 0, roofOpen: 0, crab: 0, topSpeed: 42 }
  private omegaAt = NaN
  /** The launch note (#922, launchVoice.ts): made the first time a truck arms, so no other vehicle pays for it. */
  launchVoice?: LaunchVoice
  private airGlide = 0
  private windPlug?: IdlePlug
  private readonly grit: OscillatorNode
  private readonly gritDepth: GainNode
  private readonly filter: BiquadFilterNode
  private readonly dirtFilter: BiquadFilterNode
  private readonly oscillators: OscillatorNode[] = []
  private readonly pulse: OscillatorNode
  private readonly pulseDepth: GainNode
  private windSource?: AudioBufferSourceNode
  private readonly vehicleGain: GainNode
  private zorbed = false
  /** The sideways speed heard, smoothed (followSlide), and when it was last updated. */
  private slide = 0
  private slideAt = -1
  private readonly scrubInput: Pick<MotionAudio, 'speed' | 'slide' | 'airborne' | 'surface'> = { speed: 0, slide: 0, airborne: false, surface: undefined }
  private readonly mixScratch: MotionMixOut = { pitch: 0, engine: 0, dirt: 0, wind: 0 }
  private readonly profileScratch: VoiceProfileOut = { pitch: 0, tone: 0, toneCutoff: 820, roar: 0, cutoff: 0, pulse: 0, depth: 0, airPulseDepth: 0 }
  private readonly slipScratch: SlipVoiceOut = { level: 0, centre: 0, body: 0, grit: 0, rate: 0 }
  private readonly paramVal = new Float64Array(21).fill(NaN)
  private readonly paramTime = new Float64Array(21).fill(NaN)
  private lastScrubTarget = 0
  private disposed = false
  constructor(private readonly context: BaseAudioContext, output: AudioNode, readonly noise = noiseBuffer(context), withMicroFoley = true) {
    const own = <T extends AudioNode>(node:T):T => { this.nodes.push(node); return node }
    const gain = (destination:AudioNode) => { const g=own(context.createGain());g.gain.value=0;g.connect(destination);return g }
    // One bus fades every vehicle voice together, including modulation and road noise.
    this.vehicleGain = own(context.createGain()); this.vehicleGain.connect(output)
    output = this.vehicleGain
    this.tone=gain(output);this.roar=gain(output);this.dirt=gain(output);this.wind=gain(output);this.field=gain(output);this.scrub=gain(output)
    // Dedicated warm lowpass on the triangle motor oscillators so 1 to 3 kHz odd harmonics roll off smoothly (#670).
    this.toneFilter=own(context.createBiquadFilter());this.toneFilter.type='lowpass';this.toneFilter.frequency.value=820;this.toneFilter.Q.value=.7;this.toneFilter.connect(this.tone)
    this.filter=own(context.createBiquadFilter());this.filter.type='lowpass';this.filter.Q.value=.6;this.filter.connect(this.roar)
    for (const ratio of [1,2.003]) { const o=own(context.createOscillator());o.type='triangle';o.frequency.value=36*ratio;const g=own(context.createGain());g.gain.value=ratio===1?.4:.1;o.connect(g).connect(this.toneFilter);o.start();this.sources.push(o);this.oscillators.push(o) }
    const n=own(context.createBufferSource());n.buffer=noise;n.loop=true;n.connect(this.filter)
    this.dirtFilter=own(context.createBiquadFilter());this.dirtFilter.type='bandpass';this.dirtFilter.frequency.value=180;this.dirtFilter.Q.value=.6;n.connect(this.dirtFilter);this.dirtPlug=new IdlePlug(this.dirtFilter,this.dirt,.8);n.start();this.sources.push(n)
    this.pulse=own(context.createOscillator());this.pulseDepth=own(context.createGain());this.pulseDepth.gain.value=0;this.pulseDepth.connect(this.tone.gain);this.pulse.connect(this.pulseDepth).connect(this.dirt.gain);this.pulse.start();this.sources.push(this.pulse)
    // The wing/repulsor field sounds only for a jet or open wings; unplugged otherwise (IdlePlug).
    // Lowpassed so Jet's harmonic-tracked sub-hum (0.5x turbine fundamental) sits warmly beneath the roar (#670).
    this.fieldOsc=own(context.createOscillator());this.fieldOsc.type='sine';this.fieldOsc.frequency.value=147;this.fieldOsc.start();this.sources.push(this.fieldOsc)
    const fieldFilter=own(context.createBiquadFilter());fieldFilter.type='lowpass';fieldFilter.frequency.value=260;fieldFilter.Q.value=.6
    this.fieldOsc.connect(fieldFilter)
    this.fieldPlug=new IdlePlug(fieldFilter,this.field,1)
    // Tyre scrub: white noise through a wide band (Q 0.8) and a lowpass at 1.8 kHz, with a low
    // body under it, its level roughened by a slow sawtooth so it grinds instead of hissing evenly.
    const white=own(context.createBufferSource());white.buffer=whiteBuffer(context);white.loop=true;white.start();this.sources.push(white)
    this.scrubBand=own(context.createBiquadFilter());this.scrubBand.type='bandpass';this.scrubBand.frequency.value=700;this.scrubBand.Q.value=.8
    const shelf=own(context.createBiquadFilter());shelf.type='lowpass';shelf.frequency.value=1800;shelf.Q.value=.5
    // Unplugged until a slide (IdlePlug): the white noise, three filters and the grit oscillator
    // are about half of a voice's nodes, and a vehicle slides only now and then.
    const scrubIn=own(context.createGain());scrubIn.gain.value=1;this.scrubPlug=new IdlePlug(scrubIn,this.scrub,1.25)
    white.connect(this.scrubBand).connect(shelf).connect(scrubIn)
    const bodyFilter=own(context.createBiquadFilter());bodyFilter.type='lowpass';bodyFilter.frequency.value=240;bodyFilter.Q.value=.6
    this.scrubBody=own(context.createGain());this.scrubBody.gain.value=0;n.connect(bodyFilter).connect(this.scrubBody).connect(scrubIn)
    this.grit=own(context.createOscillator());this.grit.type='sawtooth';this.grit.frequency.value=17
    this.gritDepth=own(context.createGain());this.gritDepth.gain.value=0;this.grit.connect(this.gritDepth).connect(scrubIn.gain);this.grit.start();this.sources.push(this.grit)
    // Reuse the white noise source and unplug the valve filters while idle.
    if (context.createStereoPanner) {
      this.gasPan = own(context.createStereoPanner())
      this.gasPan.connect(output)
    }
    this.thrusterGain=gain(this.gasPan ?? output)
    this.thrusterBand=own(context.createBiquadFilter());this.thrusterBand.type='bandpass';this.thrusterBand.frequency.value=1100;this.thrusterBand.Q.value=.85
    const thrusterHiss=own(context.createBiquadFilter());thrusterHiss.type='lowpass';thrusterHiss.frequency.value=2100;thrusterHiss.Q.value=.5
    const thrusterHissGain=own(context.createGain());thrusterHissGain.gain.value=.35
    const thrusterIn=own(context.createGain());thrusterIn.gain.value=1
    white.connect(this.thrusterBand).connect(thrusterIn)
    white.connect(thrusterHiss).connect(thrusterHissGain).connect(thrusterIn)
    this.thrusterPlug=new IdlePlug(thrusterIn,this.thrusterGain,.5)
    // Omega EV voice (omegaVoice.ts): unplugged at its output via IdlePlug whenever not driving an Omega.
    this.omega=new OmegaVoice(context,this.vehicleGain)
    // Generic surface-reactive tyre/ground micro-foley (#1355): local vehicle only; sleeps via IdlePlug when idle.
    if (withMicroFoley) this.microFoley = new SurfaceMicroFoley(context, this.vehicleGain)
    // The params update() glides each frame, computed once per quantum (kRate.ts). The gains
    // stay a-rate: the pulse and grit oscillators modulate them at audio rate.
    kRate(...this.oscillators.map(o=>o.frequency),this.toneFilter.frequency,this.toneFilter.Q,this.filter.frequency,this.filter.Q,this.dirtFilter.frequency,this.dirtFilter.Q,this.pulse.frequency,
      this.scrubBand.frequency,this.scrubBand.Q,shelf.frequency,shelf.Q,bodyFilter.frequency,bodyFilter.Q,this.grit.frequency,this.fieldOsc.frequency,fieldFilter.frequency,fieldFilter.Q,
      this.thrusterBand.frequency,this.thrusterBand.Q,thrusterHiss.frequency,thrusterHiss.Q)
  }
  get nodeCount():number {return this.disposed?0:this.nodes.length}
  setWind(buffer: AudioBuffer): void {
    if(this.windSource || this.disposed)return
    const s=this.context.createBufferSource(),f=this.context.createBiquadFilter();s.buffer=seamlessBuffer(this.context,buffer);s.loop=true;f.type='lowpass';f.frequency.value=1600;s.connect(f);this.windPlug=new IdlePlug(f,this.wind,1.8);s.start();this.windSource=s;this.sources.push(s);this.nodes.push(s,f)
  }
  private setTarget(slot: number, param: AudioParam, value: number, now: number, time = 0.12, relEps = 0): void {
    if (!Number.isFinite(value) || !Number.isFinite(now)) return
    const pv = this.paramVal[slot]
    const eps = relEps > 0 ? Math.max(1e-4, Math.abs(pv) * relEps) : 1e-4
    if (Math.abs(value - pv) <= eps && time === this.paramTime[slot]) return
    this.paramVal[slot] = value
    this.paramTime[slot] = time
    param.setTargetAtTime(value, now, time)
  }
  private silentSettled = false
  update(motion: MotionAudio, enabled = true, knownNow?: number, transmission = 1): void {
    if(this.disposed)return
    const now = knownNow ?? this.context.currentTime
    const firstTick = !Number.isFinite(this.omegaAt)
    const omegaDt = firstTick ? 0.016 : Math.max(0, Math.min(0.1, now - this.omegaAt))
    this.omegaAt = now
    const zorbed = Boolean(motion.zorbed)
    if (zorbed !== this.zorbed) {
      this.zorbed = zorbed
      holdGain(this.vehicleGain.gain, now)
      this.vehicleGain.gain.linearRampToValueAtTime(this.zorbed ? 0 : 1, now + .2)
    }
    if (!enabled) {
      this.omega.update(this.omegaMotion, omegaDt, false, now, 0)
      if (this.microFoley) {
        const fi = this.foleyInput
        fi.enabled = false; fi.speed = 0; fi.slide = 0; fi.rollingContact = 0
        this.microFoley.update(fi, now)
      }
      this.launchVoice?.update(false, 0, 0, false, now, 0)
      this.scrubPlug.step(this.paramVal[11], now); this.fieldPlug.step(this.paramVal[10], now)
      this.dirtPlug.step(this.paramVal[5], now); this.windPlug?.step(this.paramVal[9], now)
      this.thrusterPlug.step(this.paramVal[16], now)
      if (this.silentSettled) return
      this.setTarget(3, this.tone.gain, 0, now)
      this.setTarget(4, this.roar.gain, 0, now)
      this.setTarget(5, this.dirt.gain, 0, now)
      this.setTarget(7, this.pulseDepth.gain, 0, now)
      this.setTarget(9, this.wind.gain, 0, now, .3)
      this.setTarget(10, this.field.gain, 0, now, .2)
      this.setTarget(11, this.scrub.gain, 0, now, .25)
      this.setTarget(16, this.thrusterGain.gain, 0, now, .08)
      this.slide = 0; this.slideAt = now; this.lastScrubTarget = 0; this.airGlide = 0
      this.silentSettled = true
      return
    }
    this.silentSettled = false
    // Smoothly glide grounded <-> airborne state (~0.14 s) so pitch, tone warmth, and pulse never snap (#670).
    const airTarget = motion.airborne ? 1 : 0
    if (firstTick) {
      this.airGlide = airTarget
    } else if (omegaDt > 0) {
      this.airGlide += (airTarget - this.airGlide) * (1 - Math.exp(-omegaDt / 0.14))
      if (Math.abs(this.airGlide - airTarget) < 1e-4) this.airGlide = airTarget
    }
    const m=motionMix(motion, this.mixScratch, transmission),p=voiceProfile(motion, this.profileScratch, this.airGlide)
    const motor=motorLevel(motion)
    const oscs=this.oscillators
    this.setTarget(0,oscs[0].frequency,p.pitch,now,.18,5e-4)
    this.setTarget(1,oscs[1].frequency,p.pitch*2.003,now,.18,5e-4)
    this.setTarget(18,this.toneFilter.frequency,clampAudioHz(this.context,hullRoarCutoff(transmission,p.toneCutoff),1),now,.14,5e-4)
    const burst = Number.isFinite(motion.repulsorBurst) && motion.repulsorBurst! > 0 ? Math.min(4, motion.repulsorBurst!) : 0
    const thruster = unit(motion.thrusterLoad ?? 0)
    const gas = gasVoice(motion.thrusterJets, thruster, this.gasScratch)
    const engagement = (burst > 0 ? burst * engineVolume.value : 0) + (thruster > 0 && !gas.sharp ? thruster * 0.35 * engineVolume.value : 0)
    const cutoff = thruster > 0 ? Math.max(p.cutoff, 850 + thruster * 750) : p.cutoff
    const motorAttack = buggyAirDrive(motion) > 0 ? .035 : .12
    const toneGain = m.engine * p.tone * motor
    this.setTarget(2,this.filter.frequency,clampAudioHz(this.context,hullRoarCutoff(transmission,cutoff),1),now,.12,5e-4)
    this.setTarget(3,this.tone.gain,toneGain,now,motorAttack)
    this.setTarget(4,this.roar.gain,(m.engine*p.roar + engagement)*motor*hullRoarShare(transmission),now,engagement > 0 ? .025 : motorAttack)
    const thrusterLevel = thruster * engineVolume.value * (gas.sharp ? 0.32 : 0.26) * transmission
    this.setTarget(16, this.thrusterGain.gain, thrusterLevel, now, thruster > 0 ? (gas.sharp ? .008 : .035) : .055)
    if (thruster > 0) {
      this.setTarget(17, this.thrusterBand.frequency, clampAudioHz(this.context, gas.hz, 1), now, .015, 5e-4)
      if (this.gasPan) this.setTarget(20, this.gasPan.pan, gas.pan, now, .012)
    }
    const rolling = rollingDetail(motion)
    const ground=m.dirt*(motion.kind==='tank'?1.35:1)
    const dirtActive=ground>1e-4||this.paramVal[5]>1e-4
    // The ground pulse modulates both the dirt and motor tone gains. Follow
    // the attenuated bed so the pulse cannot overwhelm it in thin air.
    const pulseAmp=ground*p.depth*motor + toneGain*p.airPulseDepth
    const pulseActive=pulseAmp>1e-4||this.paramVal[7]>1e-4
    this.setTarget(5,this.dirt.gain,ground,now)
    if(dirtActive){
      const centre = motion.kind === 'tank' ? 330 : 180 + unit(Math.abs(motion.speed) * INV_55) * 400
      const shift = motion.rollingSurface ? ROLLING_SHIFT[motion.rollingSurface] ?? 0 : 0
      this.setTarget(8,this.dirtFilter.frequency,clampAudioHz(this.context,centre+rolling*shift,1),now,.12,5e-4)
    }
    if(pulseActive){
      this.setTarget(6,this.pulse.frequency,p.pulse,now,.12,5e-4)
      this.setTarget(7,this.pulseDepth.gain,pulseAmp,now,.14)
    }else if(Number.isNaN(this.paramVal[7])){
      this.setTarget(7,this.pulseDepth.gain,0,now,.14)
    }
    this.setTarget(9,this.wind.gain,m.wind*transmission,now,.3)
    const isJet = motion.kind === 'jet'
    const fieldFreq = isJet ? Math.max(45, Math.min(95, p.pitch * 0.5)) : 147
    this.setTarget(19,this.fieldOsc.frequency,fieldFreq,now,.12,5e-4)
    this.setTarget(10,this.field.gain,isJet ? repulsorHumGain(motion.repulsorLoad) : motion.wings ? .025 : 0,now,isJet ? .06 : .2)
    // Tyre scrub, on its own slider. Soft onset and release (0.12 s and 0.25 s) so it never clicks or whistles on and off.
    const rawSlide = motion.airborne ? 0 : motion.slide ?? 0
    if (this.slide === 0 && !(rawSlide > 0)) {
      this.slideAt = now
      this.lastScrubTarget = 0
      if (this.paramVal[11] > 1e-4 || Number.isNaN(this.paramVal[11])) this.setTarget(11, this.scrub.gain, 0, now, .25)
    } else {
      this.slide=followSlide(this.slide,rawSlide,this.slideAt<0?0:now-this.slideAt);this.slideAt=now
      const si=this.scrubInput
      si.speed=motion.speed;si.slide=this.slide;si.airborne=motion.airborne;si.surface=motion.surface
      const scrub=slipVoice(si, this.slipScratch),scrubLevel=scrubGain(scrub.level)
      const scrubRate = scrubLevel > this.lastScrubTarget ? .12 : .25
      this.lastScrubTarget = scrubLevel
      const scrubActive = scrubLevel > 1e-4 || this.paramVal[11] > 1e-4
      this.setTarget(11,this.scrub.gain,scrubLevel,now,scrubRate)
      if (scrubActive) {
        this.setTarget(12,this.scrubBand.frequency,scrub.centre,now,.15,5e-4);this.setTarget(13,this.scrubBody.gain,scrub.body*2,now,.2)
        this.setTarget(14,this.gritDepth.gain,scrub.grit*.8,now,.2);this.setTarget(15,this.grit.frequency,scrub.rate,now,.2,5e-4)
      }
    }
    if (motion.kind === 'omega') {
      const om = this.omegaMotion
      om.speed = motion.speed
      om.throttle = motion.throttle
      om.grounded = motion.grounded ?? !motion.airborne
      om.submerged = motion.submerged ?? 0
      om.roofOpen = motion.roofOpen ?? 0
      om.crab = motion.crab ?? 0
      om.topSpeed = motion.topSpeed ?? 42
      om.wheelSpeed = motion.wheelSpeed ?? 0
      om.airSpool = motion.airSpool
      this.omega.update(om, omegaDt, !this.zorbed, now, transmission)
    } else if (this.omega.connected) {
      this.omega.update(this.omegaMotion, omegaDt, false, now, 0)
    }
    if (this.microFoley) {
      const fi = this.foleyInput
      fi.surface = this.slide > SLIP_ALLOW ? (motion.surface ?? motion.rollingSurface) : (motion.rollingSurface ?? motion.surface)
      fi.speed = motion.speed
      fi.slide = this.slide
      fi.rollingContact = motion.rollingContact
      fi.airborne = motion.airborne || motion.grounded === false
      fi.submerged = motion.submerged ?? 0
      fi.zorbed = this.zorbed
      fi.transmission = transmission
      fi.enabled = enabled
      this.microFoley.update(fi, now)
    }
    const launchCharge = unit(motion.launchCharge ?? 0), launchSurge = unit(motion.launchSurge ?? 0)
    if (this.launchVoice || motion.launchArmed || launchCharge > 0 || launchSurge > 0) {
      (this.launchVoice ??= new LaunchVoice(this.context, this.vehicleGain)).update(Boolean(motion.launchArmed), launchCharge, launchSurge, !this.zorbed, now, transmission)
    }
    this.scrubPlug.step(this.paramVal[11], now); this.fieldPlug.step(this.paramVal[10], now)
    this.dirtPlug.step(this.paramVal[5], now); this.windPlug?.step(this.paramVal[9], now)
    this.thrusterPlug.step(this.paramVal[16], now)
  }
  /** Fade before stopping sources; all intermediate nodes are explicitly disconnected. */
  dispose(immediate = false): void {
    if(this.disposed)return;this.disposed=true
    this.omega.dispose()
    this.microFoley?.dispose()
    this.launchVoice?.dispose()
    if(immediate){for(const source of this.sources){source.onended=null;try{source.stop()}catch{/* already stopped */}}for(const node of this.nodes)node.disconnect();this.sources.length=0;this.nodes.length=0;return}
    const now=this.context.currentTime
    for(const g of [this.tone,this.roar,this.dirt,this.wind,this.field,this.scrub,this.pulseDepth,this.thrusterGain]){holdGain(g.gain, now);g.gain.linearRampToValueAtTime(0,now+.04)}
    for(const source of this.sources){try{source.stop(now+.05)}catch{/* already stopped */}}
    if(this.sources.length>0)this.sources[0].onended=()=>{for(const node of this.nodes)node.disconnect()}
  }
}
