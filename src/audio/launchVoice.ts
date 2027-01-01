/**
 * The launch note (issue 922): the sound of a truck arming and leaving a standing start,
 * entirely synthesised. No recordings, no audio files.
 *
 * Three moments, one instrument:
 *   - Armed (the brake double tapped and held): a low standby hum with a slow throb, so the
 *     player hears the truck is waiting before touching the throttle.
 *   - Spin-up (the throttle touched): the motor winds up against the brakes. The tone and its
 *     fifth climb, the throb quickens, and a turbine partial three times higher comes in late.
 *   - Launch (the brake released): the same tone keeps climbing and fades as the surge spends
 *     itself, so the launch is one continuous gesture and not a separate effect.
 *
 * Standalone, like omegaVoice.ts: it knows nothing of the engine mix or of the vehicle.
 *
 *   const voice = new LaunchVoice(context, vehicleBus)
 *   voice.update(armed, spin, surge, playing, now, level)
 *   voice.dispose()
 *
 * Graph, built once and driven only by k-rate AudioParam targets afterwards:
 *
 *   sub triangle (0.5x) ---------+
 *   core sine (1x) --------------+-> lowpass -> gain -> out
 *   core sine (1x, + beat cents) +
 *   fifth sine (1.5x) -----------+
 *   turbine sine (3x) -> turbine gain -+
 *
 * Engine.ts makes one only when a truck first arms, and it is unplugged at its output whenever
 * it is silent (IdlePlug), so a vehicle that never launches costs the audio thread nothing.
 */
import { IdlePlug, unit } from './Engine'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import { engineVolume, launchBaseHz, launchRise, launchVolume } from './params'

export interface LaunchMix {
  /** The note's gain on the bus. */
  gain: number
  /** Its fundamental, Hz. */
  pitch: number
  /** The lowpass over it, Hz. */
  cutoff: number
  /** Detune of the second core partial, cents: the throb. */
  beat: number
  /** The turbine partial's own gain, 0 to 1, before the note's. */
  turbine: number
}

/** Level on the bus at engine volume 1 and launch volume 1. */
const LEVEL = 0.3
const SUB_GAIN = 0.5, CORE_GAIN = 0.34, FIFTH_GAIN = 0.2, TURBINE_GAIN = 0.16

const num = (v: number, fallback = 0): number => Number.isFinite(v) ? v : fallback

/** The standby hum's share of the full note. */
const STANDBY = 0.2

/**
 * The mix for a moment. `armed` is the standby, `spin` is 0 to 1 as the motor winds up, `surge`
 * is the launch's strength falling to 0. Pure, and finite whatever it is given.
 */
export function launchMix(armed: boolean, spin: number, surge: number, enabled: boolean, level = 1, out: LaunchMix = { gain: 0, pitch: 120, cutoff: 600, beat: 0, turbine: 0 }): LaunchMix {
  const c = armed ? unit(num(spin)) : 0, s = unit(num(surge))
  const volume = enabled ? Math.max(0, num(engineVolume.value)) * Math.max(0, num(launchVolume.value)) * Math.max(0, num(level, 1)) : 0
  const base = Math.max(40, Math.min(400, num(launchBaseHz.value, 120)))
  const rise = Math.max(0, Math.min(3, num(launchRise.value, 1.5)))
  // Spinning up climbs `rise` octaves; the surge carries on up half an octave more as it fades.
  const octaves = s > 0 ? rise + 0.5 * (1 - s) : rise * c
  out.pitch = Math.min(1800, base * Math.pow(2, octaves))
  // A quiet standby once armed, full when spun up, and through the first half of the surge.
  const body = s > 0 ? Math.sqrt(s) : armed ? STANDBY + (1 - STANDBY) * Math.pow(c, 1.2) : 0
  out.gain = volume * LEVEL * body
  out.cutoff = Math.min(6000, out.pitch * (2.2 + 2.3 * Math.max(c, s)))
  out.beat = s > 0 ? 6 : 6 + 14 * c
  out.turbine = s > 0 ? 0.6 * s : c * c * 0.6
  return out
}

export class LaunchVoice {
  private readonly nodes: AudioNode[] = []
  private readonly sources: OscillatorNode[] = []
  private readonly sub: OscillatorNode
  private readonly core: OscillatorNode
  private readonly beat: OscillatorNode
  private readonly fifth: OscillatorNode
  private readonly turbine: OscillatorNode
  private readonly turbineGain: GainNode
  private readonly filter: BiquadFilterNode
  private readonly gain: GainNode
  private readonly plug: IdlePlug
  private disposed = false
  /** The last mix, for diagnostics and tests. */
  readonly last: LaunchMix = launchMix(false, 0, 0, false)

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const tone = (type: OscillatorType, hz: number, level: number): [OscillatorNode, GainNode] => {
      const o = own(context.createOscillator()); o.type = type; o.frequency.value = hz
      const g = own(context.createGain()); g.gain.value = level
      o.connect(g).connect(this.filter)
      this.sources.push(o); return [o, g]
    }
    const osc = (type: OscillatorType, hz: number, level: number): OscillatorNode => tone(type, hz, level)[0]
    this.filter = own(context.createBiquadFilter()); this.filter.type = 'lowpass'; this.filter.Q.value = 0.9; this.filter.frequency.value = 600
    this.gain = own(context.createGain()); this.gain.gain.value = 0
    const base = this.last.pitch
    this.sub = osc('triangle', base * 0.5, SUB_GAIN)
    this.core = osc('sine', base, CORE_GAIN)
    this.beat = osc('sine', base, CORE_GAIN)
    this.fifth = osc('sine', base * 1.5, FIFTH_GAIN)
    const turbine = tone('sine', base * 3, 0)
    this.turbine = turbine[0]; this.turbineGain = turbine[1]
    this.filter.connect(this.gain)
    kRate(this.sub.frequency, this.core.frequency, this.beat.frequency, this.beat.detune, this.fifth.frequency, this.turbine.frequency, this.filter.frequency, this.filter.Q)
    // Unplugged until it has something to say; 0.5 s covers the fade below.
    this.plug = new IdlePlug(this.gain, output, 0.5)
    for (const o of this.sources) o.start()
  }

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }
  /** Whether the graph is plugged into its output: false whenever it has been silent for a moment. */
  get connected(): boolean { return this.plug.connected }

  /** Once a frame. `enabled` is false outside play, in a Zorb and for a vehicle with no launch mode. */
  update(armed: boolean, spin: number, surge: number, enabled: boolean, knownNow?: number, level = 1): LaunchMix {
    if (this.disposed) return this.last
    const now = knownNow ?? this.context.currentTime
    const mix = launchMix(armed, spin, surge, enabled, level, this.last)
    const aim = (p: AudioParam, value: number, time: number) => p.setTargetAtTime(value, now, time)
    aim(this.gain.gain, mix.gain, mix.gain > 0 ? 0.05 : 0.09)
    aim(this.sub.frequency, mix.pitch * 0.5, 0.06)
    aim(this.core.frequency, mix.pitch, 0.06)
    aim(this.beat.frequency, mix.pitch, 0.06)
    aim(this.beat.detune, mix.beat, 0.1)
    aim(this.fifth.frequency, mix.pitch * 1.5, 0.06)
    aim(this.turbine.frequency, mix.pitch * 3, 0.06)
    aim(this.turbineGain.gain, mix.turbine * TURBINE_GAIN, 0.08)
    aim(this.filter.frequency, clampAudioHz(this.context, mix.cutoff, 1), 0.08)
    this.plug.step(mix.gain, now)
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
