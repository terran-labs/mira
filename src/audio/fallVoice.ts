/**
 * The sound of what falls from the sky (#954): snow's hush, rain, dry ash, ice crystals and glass rain.
 *
 * All generated. Two layers, set by the world's row in src/world/weather/fall/looks.ts:
 *
 *   noise, looped            -> band-pass -> gain -+
 *   sparse seeded clicks     -> band-pass -> gain -+-> level -> output
 *
 * The clicks ring at the band-pass's own pitch, so a narrow band makes them glass and a wide one makes
 * them drops. It is as loud as what is drawn falling at the camera (fallNow.ts), which is
 * already nothing in a cave, under water or above the clouds. Built as soon as the mesh is (behind the cover
 * of the entry or of the settings veil, never at the first flake in play), and never with `weather.fall` at 0
 * or at a graphics level that draws none of it: what is not seen is not heard.
 */
import { fallNow } from '../world/weather/fall/fallNow'
import type { FallLook } from '../world/weather/fall/looks'
import { fallVolume } from '../world/weather/fall/params'
import { IdlePlug } from './Engine'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import { worldVolume } from './params'
import { windNoise } from './weatherWind'

/** Seconds of clicks before they repeat, and how many in each. An odd length, so they never fall in step with the wash. */
const GRAIN_SECONDS = 7, GRAINS_A_SECOND = 46

/** Clicks at seeded moments and of seeded loudness, most of them soft. Silent at both ends, so the loop has no seam. */
export function fallGrains(context: BaseAudioContext): AudioBuffer {
  const rate = context.sampleRate, buffer = context.createBuffer(1, Math.round(rate * GRAIN_SECONDS), rate), data = buffer.getChannelData(0)
  let s = 40961
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
  const tail = Math.round(rate * 0.003)
  for (let i = 0; i < GRAIN_SECONDS * GRAINS_A_SECOND; i++) {
    const at = Math.floor(next() * (data.length - tail)), loud = 0.12 + 0.88 * next() ** 4, sign = next() < 0.5 ? -1 : 1
    for (let k = 0; k < tail; k++) data[at + k] += sign * loud * Math.exp(-6 * k / tail) * (k % 2 ? -0.6 : 1)
  }
  for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, data[i]))
  return buffer
}

export class FallVoice {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioBufferSourceNode[] = []
  private readonly washBand: BiquadFilterNode
  private readonly washGain: GainNode
  private readonly grainBand: BiquadFilterNode
  private readonly grainGain: GainNode
  private readonly level: GainNode
  private readonly plug: IdlePlug
  private look: FallLook | null = null
  private last = NaN
  private disposed = false

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    this.level = own(context.createGain()); this.level.gain.value = 0
    const layer = (buffer: AudioBuffer): [BiquadFilterNode, GainNode] => {
      const source = own(context.createBufferSource()), band = own(context.createBiquadFilter()), gain = own(context.createGain())
      source.buffer = buffer; source.loop = true
      band.type = 'bandpass'; gain.gain.value = 0
      source.connect(band).connect(gain).connect(this.level)
      this.sources.push(source)
      return [band, gain]
    }
    ;[this.washBand, this.washGain] = layer(windNoise(context))
    ;[this.grainBand, this.grainGain] = layer(fallGrains(context))
    kRate(this.washBand.frequency, this.washBand.Q, this.grainBand.frequency, this.grainBand.Q)
    this.plug = new IdlePlug(this.level, output, 2)
    for (const source of this.sources) source.start()
  }

  /** Once a mixed frame: as loud as what falls at the camera, or silent where it cannot be heard. */
  update(heard: boolean, now: number): void {
    const { amount, look } = fallNow
    if (this.disposed || !Number.isFinite(now)) return
    if (look && look !== this.look) {
      this.look = look
      const { washHz, washQ, wash, grainsHz, grainsQ, grains } = look.sound
      this.washBand.frequency.setTargetAtTime(clampAudioHz(this.context, washHz, 1), now, 0.2)
      this.washBand.Q.setTargetAtTime(washQ, now, 0.2)
      this.grainBand.frequency.setTargetAtTime(clampAudioHz(this.context, grainsHz, 1), now, 0.2)
      this.grainBand.Q.setTargetAtTime(grainsQ, now, 0.2)
      this.washGain.gain.setTargetAtTime(wash, now, 0.4)
      // A narrow band passes less of a click, so a glassier grain is turned up to sound as loud.
      this.grainGain.gain.setTargetAtTime(grains * Math.sqrt(1 + grainsQ) * 1.6, now, 0.4)
    }
    const hard = heard && look && Number.isFinite(amount) ? Math.min(1, Math.max(0, amount)) : 0
    const target = Math.pow(hard, 0.8) * fallVolume.value * worldVolume.value
    this.plug.step(target, now)
    if (Math.abs(target - this.last) <= 1e-4) return
    this.last = target
    this.level.gain.setTargetAtTime(target, now, 0.5)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const source of this.sources) { try { source.stop() } catch { /* never started */ } }
    for (const node of this.nodes) node.disconnect()
    this.nodes.length = this.sources.length = 0
  }
}

/**
 * Makes the voice when there is something to draw and drops it when that is gone. The mixer calls it on every
 * frame, the covered ones of an entry and a settings change too, so the noise is never made in play.
 */
export function keepFallVoice(voice: FallVoice | undefined, context: BaseAudioContext, output: AudioNode): FallVoice | undefined {
  if (fallNow.built) return voice ?? new FallVoice(context, output)
  voice?.dispose()
  return undefined
}
