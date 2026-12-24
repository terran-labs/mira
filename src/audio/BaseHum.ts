/**
 * The space bases hum (#850): a low machine tone as you come up to a base, entirely synthesised.
 * Out in the open it is a dull drone with a breath of ventilation; under a dome the shell holds
 * it in, so the drone opens up, a resonance rings and the air handling is closer.
 *
 * Where the bases are comes from the base system itself (src/world/architecture/baseHum.ts),
 * sampled on the audio's existing 0.2 s spatial tick. Desert sanctuaries have no machinery and
 * stay quiet, and a world without bases never connects this graph.
 *
 * Graph, built once when the audio unlocks and driven only by AudioParam targets afterwards:
 *
 *   2 saws a ninth of a hertz apart + a quiet fifth -> lowpass -> ring (peaking) -> body -+
 *   noise loop -> bandpass (ventilation) -> vent ----------------------------------------+-> pan -> output
 *   slow sine -> depth -> body.gain  (the machinery never sits perfectly still)
 *
 * It follows World volume, master volume, mute, thin air and the underwater lowpass, and sits
 * well under the motor and the score.
 */
import type { BaseHumSample } from '../world/architecture/baseHum'
import { IdlePlug, unit } from './Engine'
import { clampAudioHz } from './nyquist'
import { baseHumVolume } from './params'

/** The drone's pitch (Hz): A1, with most of what a phone plays coming from its saw overtones. */
const DRONE_HZ = 55
/**
 * Level of the drone on the world bus inside a base at volume 1. Tuned by ear on 23 December
 * 2026 over a minute standing under a dome: the first version (0.05, half as loud again under
 * a dome, a sharp resonance and an 8% slow swell) read as a second motor revving every few
 * seconds. This one is about 6 dB quieter indoors and holds steady, like a fan.
 */
const BASE = 0.043
/** How much louder the drone is under a dome. */
const DOME_LIFT = 0.12
/** Level of the ventilation against the drone, in the open and under a dome. */
const VENT_OPEN = 0.25
const VENT_DOME = 0.47
/** The slow swell's depth, as a share of the drone. */
const WOBBLE = 0.018

export interface BaseHumMix {
  /** The drone's gain. */
  gain: number
  /** Its lowpass cutoff (Hz): dull at a distance, open close in and under a dome. */
  cutoff: number
  /** The ventilation's gain. */
  vent: number
  /** The dome resonance's boost (dB). */
  ring: number
  /** Stereo pan, -0.5..0.5: toward the base from outside, centred once you are in it. */
  pan: number
}

/**
 * What the hum should do for a sample, the listener's right vector and the levels. Pure and
 * always finite; silent when `enabled` is false, out of earshot or with no air to carry it.
 */
export function baseHumMix(
  s: BaseHumSample, lx: number, lz: number, right: { x: number; z: number },
  enabled: boolean, level: number, out: BaseHumMix = { gain: 0, cutoff: 180, vent: 0, ring: 0, pan: 0 },
): BaseHumMix {
  const near = unit(s.near), dome = unit(s.dome)
  const volume = Number.isFinite(level) ? Math.max(0, Math.min(4, level)) : 0
  if (!enabled || !(near > 0) || !(volume > 0)) { out.gain = 0; out.cutoff = 180; out.vent = 0; out.ring = 0; out.pan = 0; return out }
  // Loudness opens faster than distance closes: faint for most of the approach, present at the gate.
  const open = near * near
  out.gain = BASE * volume * open * (1 + DOME_LIFT * dome)
  out.cutoff = 180 + 300 * near + 185 * dome
  out.vent = out.gain * (VENT_OPEN + (VENT_DOME - VENT_OPEN) * dome)
  out.ring = 2.2 * dome
  const dx = s.x - lx, dz = s.z - lz, d = Math.sqrt(dx * dx + dz * dz)
  const side = d > 1e-3 ? (dx * right.x + dz * right.z) / d : 0
  out.pan = Number.isFinite(side) ? Math.max(-0.5, Math.min(0.5, 0.5 * side * (1 - near))) : 0
  return out
}

export class BaseHumVoice {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly filter: BiquadFilterNode
  private readonly ring: BiquadFilterNode
  private readonly body: GainNode
  private readonly vent: GainNode
  private readonly pan: StereoPannerNode
  private readonly plug: IdlePlug
  private readonly right = { x: 1, z: 0 }
  private lastGain = 0
  private lastCutoff = NaN
  private lastVent = 0
  private lastRing = NaN
  private lastPan = NaN
  private disposed = false
  /** The last mix, for diagnostics and tests. */
  readonly last: BaseHumMix = { gain: 0, cutoff: 180, vent: 0, ring: 0, pan: 0 }

  constructor(private readonly context: BaseAudioContext, output: AudioNode, noise: AudioBuffer) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const osc = (type: OscillatorType, hz: number, level: number, to: AudioNode): void => {
      const o = own(context.createOscillator()), g = own(context.createGain())
      o.type = type; o.frequency.value = clampAudioHz(context, hz, 1); g.gain.value = level
      o.connect(g).connect(to); this.sources.push(o)
    }
    this.filter = own(context.createBiquadFilter()); this.filter.type = 'lowpass'; this.filter.Q.value = 0.7; this.filter.frequency.value = 180
    this.ring = own(context.createBiquadFilter()); this.ring.type = 'peaking'; this.ring.frequency.value = DRONE_HZ * 4; this.ring.Q.value = 2; this.ring.gain.value = 0
    this.body = own(context.createGain()); this.body.gain.value = 0
    this.vent = own(context.createGain()); this.vent.gain.value = 0
    this.pan = own(context.createStereoPanner())
    // One saw carries the drone; a much quieter one a ninth of a hertz off keeps it from sitting dead still.
    osc('sawtooth', DRONE_HZ, 0.49, this.filter)
    osc('sawtooth', DRONE_HZ + 0.11, 0.055, this.filter)
    osc('sine', DRONE_HZ * 3, 0.048, this.filter)
    const wobble = own(context.createGain()); wobble.gain.value = 0
    this.wobble = wobble
    const slow = own(context.createOscillator()); slow.type = 'sine'; slow.frequency.value = 0.23
    slow.connect(wobble).connect(this.body.gain); this.sources.push(slow)
    const air = own(context.createBufferSource()); air.buffer = noise; air.loop = true
    const band = own(context.createBiquadFilter()); band.type = 'bandpass'; band.frequency.value = 710; band.Q.value = 0.85
    air.connect(band).connect(this.vent); this.sources.push(air)
    this.filter.connect(this.ring).connect(this.body).connect(this.pan)
    this.vent.connect(this.pan)
    this.plug = new IdlePlug(this.pan, output, 1.5)
    for (const source of this.sources) source.start()
  }
  private readonly wobble: GainNode

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }

  /**
   * Once per rendered frame with the latest sample, the listener's position and rotation,
   * whether the game is in play, and the levels the air and the player's settings allow.
   */
  update(s: BaseHumSample, position: { x: number; z: number }, rotation: { x: number; y: number; z: number; w: number }, enabled: boolean, now: number, worldLevel = 1, transmission = 1): BaseHumMix {
    if (this.disposed || !Number.isFinite(now)) return this.last
    if ((!enabled || !(s.near > 0)) && this.lastGain === 0) {
      if (this.plug.connected) this.plug.step(0, now)
      return this.last
    }
    const q = rotation
    this.right.x = 1 - 2 * (q.y * q.y + q.z * q.z)
    this.right.z = 2 * (q.x * q.z - q.w * q.y)
    const level = baseHumVolume.value * (Number.isFinite(worldLevel) ? worldLevel : 0) * unit(transmission)
    const mix = baseHumMix(s, position.x, position.z, this.right, enabled, level, this.last)
    if (mix.gain !== this.lastGain) {
      this.body.gain.setTargetAtTime(mix.gain, now, 0.35)
      this.wobble.gain.setTargetAtTime(mix.gain * WOBBLE, now, 0.35)
      this.lastGain = mix.gain
    }
    if (mix.vent !== this.lastVent) { this.vent.gain.setTargetAtTime(mix.vent, now, 0.35); this.lastVent = mix.vent }
    if (mix.cutoff !== this.lastCutoff) { this.filter.frequency.setTargetAtTime(clampAudioHz(this.context, mix.cutoff, 1), now, 0.3); this.lastCutoff = mix.cutoff }
    if (mix.ring !== this.lastRing) { this.ring.gain.setTargetAtTime(mix.ring, now, 0.3); this.lastRing = mix.ring }
    if (!(Math.abs(mix.pan - this.lastPan) <= 1e-3)) { this.pan.pan.setTargetAtTime(mix.pan, now, 0.2); this.lastPan = mix.pan }
    this.plug.step(mix.gain, now)
    return mix
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const source of this.sources) { try { source.stop() } catch { /* never started or already stopped */ } }
    this.plug.unplug()
    for (const node of this.nodes) node.disconnect()
  }
}
