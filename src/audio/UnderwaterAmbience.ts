import { depthRamp } from '../world/water/waterEffectsMath'

export interface UnderwaterLayerLevels { shrimp: number; whale: number; creak: number }

export function underwaterLayers(
  depth: number,
  clearance: number,
  descent: number,
  water: boolean,
  out: UnderwaterLayerLevels = { shrimp: 0, whale: 0, creak: 0 },
): UnderwaterLayerLevels {
  const wet = water ? depthRamp(depth, 0, .5) : 0
  if (wet === 0) { out.shrimp = 0; out.whale = 0; out.creak = 0; return out }
  out.shrimp = wet * (1 - depthRamp(depth, 6, 15)) * (1 - depthRamp(clearance, 3, 14))
  out.whale = wet * depthRamp(depth, 12, 24)
  out.creak = wet * depthRamp(depth, 7, 26) * (.22 + .78 * depthRamp(descent, 0, 5))
  return out
}

const INV_U32 = 1 / 4294967296

/** Event clocks use context time, so a suspended tab never accumulates a backlog. */
export class UnderwaterAmbience {
  private bus: GainNode
  private voices = new Map<AudioScheduledSourceNode, () => void>()
  private last = -1
  private depth = 0
  private gain = -1
  private shrimpAt = 0
  private whaleAt = Infinity
  private creakAt = 0
  private readonly layerScratch: UnderwaterLayerLevels = { shrimp: 0, whale: 0, creak: 0 }

  constructor(private ctx: AudioContext, output: AudioNode, private noise: AudioBuffer, private seed: number) {
    this.bus = ctx.createGain()
    this.bus.gain.value = 0
    this.bus.connect(output)
  }

  private random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
    return this.seed * INV_U32
  }

  update(depth: number, clearance: number, volume: number) {
    const target = depth > 0 && volume > 0 ? depthRamp(depth, 0, .5) * volume : 0
    if (target === 0 && this.gain === 0) {
      if (this.last >= 0) { this.last = -1; this.whaleAt = Infinity; this.shrimpAt = 0 }
      return
    }
    const now = this.ctx.currentTime
    if (target !== this.gain) {
      this.gain = target
      this.bus.gain.setTargetAtTime(target, now, .025)
    }
    if (!target) { this.last = -1; this.whaleAt = Infinity; this.shrimpAt = 0; return }
    if (this.last >= 0 && now - this.last < .08) return
    const descent = this.last < 0 ? 0 : (depth - this.depth) / (now - this.last)
    const layer = underwaterLayers(depth, clearance, descent, true, this.layerScratch)
    this.depth = depth
    this.last = now
    if (layer.shrimp && now >= this.shrimpAt) {
      this.note('shrimp', 1800 + this.random() * 2400, .012, .12 * layer.shrimp, now)
      const rr = this.random()
      this.shrimpAt = now + (.09 + rr * rr * 1.2) / Math.max(.2, layer.shrimp)
    }
    if (!layer.whale) this.whaleAt = Infinity
    else if (!Number.isFinite(this.whaleAt)) this.whaleAt = now + 6 + this.random() * 22
    else if (now >= this.whaleAt) {
      this.note('whale', 82 + this.random() * 66, 2.5 + this.random() * 2, .09 * layer.whale, now)
      this.whaleAt = now + 28 + this.random() * 62
    }
    if (layer.creak && now >= this.creakAt) {
      this.note('creak', 94 + this.random() * 170, .12 + this.random() * .44, .055 * layer.creak, now)
      this.creakAt = now + 1.8 + this.random() * 5
    }
  }

  private note(kind: 'shrimp' | 'whale' | 'creak', hz: number, duration: number, gain: number, t: number) {
    const ctx = this.ctx
    const filter = ctx.createBiquadFilter(), envelope = ctx.createGain()
    let source: AudioScheduledSourceNode
    if (kind === 'shrimp') {
      const click = ctx.createBufferSource()
      click.buffer = this.noise
      source = click
    } else {
      const voice = ctx.createOscillator()
      voice.type = kind === 'whale' ? 'triangle' : 'sawtooth'
      voice.frequency.setValueAtTime(hz, t)
      voice.frequency.exponentialRampToValueAtTime(hz * (kind === 'whale' ? 1.48 : .61), t + duration * .6)
      voice.frequency.exponentialRampToValueAtTime(hz * .88, t + duration)
      source = voice
    }
    source.connect(filter)
    filter.type = 'bandpass'
    filter.frequency.setValueAtTime(kind === 'shrimp' ? hz : hz * 3, t)
    filter.frequency.exponentialRampToValueAtTime(hz * 1.7, t + duration)
    filter.Q.value = kind === 'creak' ? 4 : .75
    filter.connect(envelope).connect(this.bus)
    let tail = 0
    let delay: DelayNode | null = null
    let feedback: GainNode | null = null
    if (kind === 'whale') {
      delay = ctx.createDelay(); feedback = ctx.createGain()
      delay.delayTime.value = .37
      feedback.gain.value = .35
      envelope.connect(delay).connect(feedback).connect(delay)
      feedback.connect(this.bus)
      tail = 2.6
    }
    envelope.gain.setValueAtTime(0, t)
    envelope.gain.linearRampToValueAtTime(gain, t + duration * .17)
    envelope.gain.exponentialRampToValueAtTime(.000001, t + duration)
    envelope.gain.linearRampToValueAtTime(0, t + duration + .002)
    const cleanup = () => {
      source.onended = null
      source.disconnect()
      filter.disconnect()
      envelope.disconnect()
      if (delay) delay.disconnect()
      if (feedback) feedback.disconnect()
      this.voices.delete(source)
    }
    this.voices.set(source, cleanup)
    source.onended = cleanup
    source.start(t)
    source.stop(t + duration + tail + .003)
  }

  dispose() {
    for (const [source, cleanup] of this.voices) { source.stop(); cleanup() }
    this.bus.disconnect()
  }
}
