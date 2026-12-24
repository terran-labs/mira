import { nearestImage } from '../../shared/wrap'
import { addThermalWindAtListener } from '../world/weather/wind'
/**
 * The wind, generated: filtered noise whose loudness and brightness follow the speed of the
 * air past the CAMERA.
 *
 * Airspeed at the camera is the wind there (src/world/weather, the same field that pushes
 * the vehicles, gusts included) minus the camera's own velocity. So a still camera on a
 * windy summit hears the gale, a chase camera behind a fast jet hears rush even in still
 * air, a headwind is louder than a tailwind, and the gusts players feel arrive as swells.
 * On an airless world it is silent: everything is scaled by world.atmosphere.
 *
 * Graph, built once when the audio context is unlocked by a gesture (iOS):
 *
 *   noise (generated, looped) -+- lowpass "body"     -> gain -+- stereo pan -> level -> output
 *                              +- bandpass "whistle" -> gain -+
 *
 * `output` is the game's master bus, so the mute, the master volume, the underwater lowpass
 * and the limiter all apply. `level` follows the existing "Wind volume" slider (audio.wind).
 * Per frame: one wind lookup and a handful of AudioParam targets, nothing allocated.
 *
 * The sole wind voice since the owner's 15 November 2026 choice. Camera motion still
 * counts at OWN_MOTION to keep driving rush restrained; weather strength is unchanged.
 */
import type * as THREE from 'three/webgpu'
import { atmosphereValue } from '../world/weather/params'
import { FULL_STRENGTH, windDrift } from '../world/weather/wind'
import { IdlePlug, seamlessBuffer, unit } from './Engine'
import { airGain } from './atmoAcoustics'
import { AirLevel } from './airLevel'
import { cavernWindAttenuation } from './CavernAcoustics'
import { windVolume } from './params'
import { atmoLive } from '../world/sky/planetaryAtmo'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import type { AlpineAscentAmbience } from './WorldAudio'

/** Airspeed (m/s) where the wind starts to be heard, and where it is at full voice. */
export const WIND_QUIET = 2
export const WIND_LOUD = 32
const INV_WIND_SPAN = 1 / (WIND_LOUD - WIND_QUIET)
const INV_FULL_STRENGTH = 1 / FULL_STRENGTH
/** Seconds the camera velocity is smoothed over, so a cut or a shake does not gust. */
const CAMERA_SMOOTH = 0.15
const INV_CAMERA_SMOOTH = 1 / CAMERA_SMOOTH
/** Faster than this between frames is a teleport or a seam crossing, not motion. */
const MAX_CAMERA_SPEED = 400
const MAX_CAMERA_SPEED_SQ = MAX_CAMERA_SPEED * MAX_CAMERA_SPEED
const INV_HALF_U32 = 1 / 2147483648
/**
 * How much of the camera's own motion counts as airspeed. Keep the restrained driving
 * mix after removing the recorded wind. At 0.35 a buggy at 30 m/s in still air adds
 * only a faint hiss here, a headwind still sounds stronger than a tailwind, and a gale on
 * the summit is unchanged because the weather itself is never scaled.
 */
export const OWN_MOTION = 0.35

/** Loudness 0..1, body cutoff and whistle frequency (Hz) and whistle level for an airspeed. */
export function windVoice(airspeed: number, air: number, out = { level: 0, body: 0, whistle: 0, whistleLevel: 0 }, atmospheric = false) {
  const airScale = 1 / (1 + Math.max(0, air - 1) * 0.25)
  if (!(airspeed > WIND_QUIET)) {
    out.level = 0
    out.body = 160 * airScale
    out.whistle = 320
    out.whistleLevel = 0
    return out
  }
  const s = unit((airspeed - WIND_QUIET) * INV_WIND_SPAN)
  const transmission = atmospheric ? airGain(air) : 1
  out.level = (atmospheric ? transmission : unit(air)) * s * Math.sqrt(s)
  out.body = (160 + 2600 * transmission * (s > 0 ? s ** 1.2 : 0)) * airScale
  out.whistle = 320 + 1300 * transmission * s
  out.whistleLevel = 0.3 * transmission * s * s
  return out
}

/**
 * Stereo pan for air arriving along `rel` (the air's velocity relative to the camera): the
 * sound comes from where the air comes from, so -rel, against the camera's right vector.
 * Kept within plus or minus 0.6 so the wind never sits in one ear.
 */
export function windPan(rel: { x: number; y: number; z: number }, right: { x: number; y: number; z: number }, knownSpeed?: number): number {
  const n = knownSpeed !== undefined ? knownSpeed : Math.sqrt(rel.x * rel.x + rel.y * rel.y + rel.z * rel.z)
  if (!(n > 1e-3)) return 0
  return Math.max(-0.6, Math.min(0.6, -0.6 * (rel.x * right.x + rel.y * right.y + rel.z * right.z) / n))
}

export class WeatherWind {
  private readonly nodes: AudioNode[] = []
  private readonly source: AudioBufferSourceNode
  private readonly body: BiquadFilterNode
  private readonly whistle: BiquadFilterNode
  private readonly whistleGain: GainNode
  private readonly pan: StereoPannerNode
  private readonly level: GainNode
  private readonly outputPlug: IdlePlug
  private readonly last = { x: 0, y: 0, z: 0, t: -1 }
  private readonly velocity = { x: 0, y: 0, z: 0 }
  private readonly wind = { x: 0, y: 0, z: 0 }
  private readonly rel = { x: 0, y: 0, z: 0 }
  private readonly right = { x: 1, y: 0, z: 0 }
  private readonly voiceScratch = { level: 0, body: 0, whistle: 0, whistleLevel: 0 }
  private readonly airLevel = new AirLevel()
  private lastBody = NaN
  private lastWhistle = NaN
  private lastWhistleGain = NaN
  private lastPan = NaN
  private disposed = false
  /** Last airspeed at the camera, m/s, for diagnostics and tests. */
  airspeed = 0
  /** Last cavern shelter multiplier applied to wind (1 outdoors down to ~0.18 deep in tunnels). */
  windAtten = 1

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    this.source = own(context.createBufferSource())
    this.source.buffer = windNoise(context)
    this.source.loop = true
    this.body = own(context.createBiquadFilter()); this.body.type = 'lowpass'; this.body.Q.value = 0.5; this.body.frequency.value = 200
    this.whistle = own(context.createBiquadFilter()); this.whistle.type = 'bandpass'; this.whistle.Q.value = 3; this.whistle.frequency.value = 400
    const bodyGain = own(context.createGain()); bodyGain.gain.value = 1
    this.whistleGain = own(context.createGain()); this.whistleGain.gain.value = 0
    this.pan = own(context.createStereoPanner())
    this.level = own(context.createGain()); this.level.gain.value = 0
    this.source.connect(this.body).connect(bodyGain).connect(this.pan)
    this.source.connect(this.whistle).connect(this.whistleGain).connect(this.pan)
    this.pan.connect(this.level)
    this.outputPlug = new IdlePlug(this.level, output, 1.25)
    this.source.start()
    // Both filters are glided by update(); computed once per quantum (kRate.ts).
    kRate(this.body.frequency, this.body.Q, this.whistle.frequency, this.whistle.Q)
  }

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }

  /**
   * Once per rendered frame with the camera's world position and rotation. Returns the wind
   * strength at the camera, 0 calm to 1 gale, for the score's `wind` input.
   */
  update(
    position: THREE.Vector3, rotation: THREE.Quaternion, now: number, enabled: boolean,
    density?: number, cavernEnclosure = 0, ascent?: AlpineAscentAmbience, worldSize = 0,
  ): number {
    if (this.disposed || !Number.isFinite(now)) return 0
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      this.airspeed = 0
      this.outputPlug.step(0, now)
      this.airLevel.update(this.level.gain, 0, now, .25, false)
      return 0
    }
    const last = this.last, v = this.velocity
    const dt = last.t < 0 ? 0 : now - last.t
    if (dt > 0) {
      const invDt = 1 / dt
      const prevX = worldSize > 0 ? nearestImage(last.x, position.x, worldSize) : last.x
      const prevZ = worldSize > 0 ? nearestImage(last.z, position.z, worldSize) : last.z
      const rx = (position.x - prevX) * invDt, ry = (position.y - last.y) * invDt, rz = (position.z - prevZ) * invDt
      if (rx * rx + ry * ry + rz * rz < MAX_CAMERA_SPEED_SQ) {
        const k = Math.min(1, dt * INV_CAMERA_SMOOTH)
        v.x += (rx - v.x) * k; v.y += (ry - v.y) * k; v.z += (rz - v.z) * k
      }
    }
    last.x = position.x; last.y = position.y; last.z = position.z; last.t = now

    const w = windDrift(position.x, position.y, position.z, this.wind)
    addThermalWindAtListener(position, w)
    const rel = this.rel
    const relX = rel.x = (Number.isFinite(w.x) ? w.x : 0) - v.x * OWN_MOTION
    const relY = rel.y = (Number.isFinite(w.y) ? w.y : 0) - v.y * OWN_MOTION
    const relZ = rel.z = (Number.isFinite(w.z) ? w.z : 0) - v.z * OWN_MOTION
    const relSq = relX * relX + relY * relY + relZ * relZ
    this.airspeed = relSq > 0 && Number.isFinite(relSq) ? Math.sqrt(relSq) : 0
    const air = density ?? (atmoLive.on ? atmoLive.air : atmosphereValue())
    const voice = windVoice(this.airspeed, air, this.voiceScratch, density !== undefined)
    const windAtten = cavernWindAttenuation(cavernEnclosure)
    this.windAtten = windAtten
    const airUnit = density === undefined ? unit(air) : airGain(air)
    const exposure = ascent?.active ? unit(ascent.exposure) : undefined
    // Quiet pockets retain some air movement. Above the lee slopes, keep a
    // restrained airy floor even when the physical wind is between gusts.
    const open = exposure ?? 0
    const summitAir = open * open * airUnit
    const mixLevel = exposure === undefined ? voice.level : unit(voice.level * (0.67 + open * 0.37) + summitAir * 0.024)
    const levelTarget = enabled ? mixLevel * windVolume.value * windAtten : 0
    this.outputPlug.step(levelTarget, now)
    this.airLevel.update(this.level.gain, levelTarget, now, .25, density !== undefined && airUnit === 0)
    // Skip filter/whistle/pan AudioParam updates when wind voice is silent.
    if (levelTarget > 1e-4) {
      // Camera right: (1, 0, 0) rotated by the camera's quaternion.
      const q = rotation
      this.right.x = 1 - 2 * (q.y * q.y + q.z * q.z)
      this.right.y = 2 * (q.x * q.y + q.w * q.z)
      this.right.z = 2 * (q.x * q.z - q.w * q.y)
      const ascentBody = exposure === undefined ? voice.body : voice.body * (0.72 + open * 0.37) + summitAir * 310
      const bodyTarget = clampAudioHz(this.context, ascentBody * (0.45 + 0.55 * windAtten), 1)
      const whistleTarget = clampAudioHz(this.context, voice.whistle, 1)
      const whistleGainTarget = voice.whistleLevel * (exposure === undefined ? 1 : 0.53 + 0.47 * open) * windAtten * windAtten
      if (!(Math.abs(bodyTarget - this.lastBody) <= 0.5)) { this.lastBody = bodyTarget; this.body.frequency.setTargetAtTime(bodyTarget, now, 0.3) }
      if (!(Math.abs(whistleTarget - this.lastWhistle) <= 0.5)) { this.lastWhistle = whistleTarget; this.whistle.frequency.setTargetAtTime(whistleTarget, now, 0.4) }
      if (!(Math.abs(whistleGainTarget - this.lastWhistleGain) <= 1e-4)) { this.lastWhistleGain = whistleGainTarget; this.whistleGain.gain.setTargetAtTime(whistleGainTarget, now, 0.3) }
      const panTarget = windPan(rel, this.right, this.airspeed)
      if (!(Math.abs(panTarget - this.lastPan) <= 1e-3)) { this.lastPan = panTarget; this.pan.pan.setTargetAtTime(panTarget, now, 0.4) }
    }
    if (airUnit <= 0 || (w.x === 0 && w.z === 0)) return 0
    return unit(Math.sqrt(w.x * w.x + w.z * w.z) * INV_FULL_STRENGTH) * airUnit * windAtten
  }

  /** Stop and release every node. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.source.onended = null
    try { this.source.stop() } catch { /* never started */ }
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
    this.nodes.length = 0
  }
}

/**
 * Four seconds of seeded pink-ish noise: white noise through a cheap three pole filter, so
 * the low rumble and the hiss are both there for the filters to shape. Seamless when looped.
 */
export function windNoise(context: BaseAudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, context.sampleRate * 4, context.sampleRate), data = buffer.getChannelData(0)
  let seed = 90210, b0 = 0, b1 = 0, b2 = 0
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const white = seed * INV_HALF_U32 - 1
    // Paul Kellet's economy pink filter.
    b0 = 0.99765 * b0 + white * 0.099046
    b1 = 0.963 * b1 + white * 0.2965164
    b2 = 0.57 * b2 + white * 1.0526913
    data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.2
  }
  return seamlessBuffer(context, buffer)
}
