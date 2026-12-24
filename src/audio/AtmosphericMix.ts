import { airCutoff, airGain } from './atmoAcoustics'
import { holdGain } from './holdGain'
import { kRate } from './kRate'

/** One filter and gain for sound reaching the listener through the environment. At Nyquist the low-pass is unity. */
export class AtmosphericMix {
  readonly filter: BiquadFilterNode
  readonly gain: GainNode
  private lastGain = 1
  private lastCutoff: number
  private disposed = false

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    this.filter = context.createBiquadFilter()
    this.filter.type = 'lowpass'
    this.filter.Q.value = -3.01 // Butterworth, no resonance as the cutoff sweeps through a voice.
    this.filter.frequency.value = this.lastCutoff = context.sampleRate / 2
    kRate(this.filter.frequency, this.filter.Q)
    this.gain = context.createGain()
    this.filter.connect(this.gain).connect(output)
  }

  update(density: number | undefined, now: number): void {
    if (this.disposed || !Number.isFinite(now)) return
    const gain = density === undefined ? 1 : airGain(density)
    const nyquist = this.context.sampleRate / 2
    const cutoff = density === undefined ? nyquist : Math.min(nyquist, airCutoff(gain))
    if (Math.abs(gain - this.lastGain) > 1e-4 || (gain === 0 && this.lastGain !== 0) || (gain === 1 && this.lastGain !== 1)) {
      this.lastGain = gain
      holdGain(this.gain.gain, now)
      this.gain.gain.linearRampToValueAtTime(gain, now + .08)
    }
    if (Math.abs(cutoff - this.lastCutoff) > .5 || (cutoff === nyquist && this.lastCutoff !== nyquist)) {
      this.lastCutoff = cutoff
      this.filter.frequency.setTargetAtTime(cutoff, now, .05)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.filter.disconnect()
    this.gain.disconnect()
  }
}
