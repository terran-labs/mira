/** The two Yeti instruments. Only an actual contact frame can start a
 * source. No lookahead, autonomous clock, looping bed or replay on entry. */
import { nearestImage } from '../../../shared/wrap'
import { TimedPlug } from '../Engine'
import { holdGain } from '../holdGain'
import { kRate } from '../kRate'
import { clampAudioHz } from '../nyquist'
import { upcoming } from './duet'
import { drumImpulse, DRUM_RATE, iceImpulse } from './drumVoice'
import { drumStage, harpStage, type HarpPart } from './harpStage'
import { songVolume } from './params'
import { songCutoff, songLevel } from './SongVoice'

const RANGE = 95
const BASE = .21

export class HarpVoice {
  private readonly mix: GainNode
  private readonly air: BiquadFilterNode
  private readonly pan: PannerNode
  private readonly plug: TimedPlug
  private readonly samples: AudioBuffer[] = []
  private readonly ringing = new Set<AudioBufferSourceNode>()
  private tuning?: readonly number[]
  private notes?: HarpPart['notes']
  private last = NaN
  private close = false
  private disposed = false

  get nearby(): boolean { return this.close }
  get nodeCount(): number { return this.disposed ? 0 : 3 + 2 * this.ringing.size }

  constructor(private readonly ctx: BaseAudioContext, output: AudioNode, private readonly stage = harpStage) {
    this.mix = ctx.createGain()
    this.mix.gain.value = 0
    this.air = ctx.createBiquadFilter()
    this.air.type = 'lowpass'
    this.pan = ctx.createPanner()
    this.pan.panningModel = 'equalpower'
    this.pan.rolloffFactor = 0
    this.pan.connect(this.air).connect(this.mix)
    this.plug = new TimedPlug(this.mix, output)
    kRate(this.mix.gain, this.air.frequency)
  }

  /** Stop tails as well when leaving camp, pausing or hiding the tab. */
  silence(): void {
    this.close = false
    if (!this.ringing.size) return
    const now = this.ctx.currentTime
    holdGain(this.mix.gain, now)
    this.mix.gain.linearRampToValueAtTime(0, now + .012)
    for (const source of this.ringing) source.stop(now + .012)
    this.ringing.clear()
  }

  private sample(blade: number, hz: number) {
    const known = this.samples[blade]
    if (known) return known
    const pcm = this.stage === drumStage ? drumImpulse(hz, blade === 1) : iceImpulse(hz)
    const sample = this.ctx.createBuffer(1, pcm.length, DRUM_RATE)
    sample.getChannelData(0).set(pcm)
    return this.samples[blade] = sample
  }

  update(listener: { x: number; y: number; z: number }, enabled: boolean, now: number,
    worldLevel = 1, transmission = 1, worldSize = 0): void {
    if (this.disposed || !Number.isFinite(now) || now < 0) return
    this.plug.step(now)
    const { part } = this.stage
    const level = worldLevel * transmission * songVolume.value
    if (!part?.notes.length || !Number.isFinite(part.time)) return this.silence()
    const { time, notes, hz } = part
    const fresh = this.notes !== notes || this.last !== time
    if (this.notes !== notes || time < this.last) this.silence()
    // Consume muted contacts too, so unmuting on a frozen pose is silent.
    this.notes = notes
    this.last = time
    if (!enabled || !(level > 0) || !Number.isFinite(level + listener.x + listener.y + listener.z)) return this.silence()
    const x = worldSize > 0 ? nearestImage(part.x, listener.x, worldSize) : part.x
    const z = worldSize > 0 ? nearestImage(part.z, listener.z, worldSize) : part.z
    const distance = Math.hypot(x - listener.x, part.y - listener.y, z - listener.z), open = songLevel(distance, RANGE)
    if (!(open > 0)) return this.silence()
    if (this.tuning !== hz) {
      this.samples.length = 0
      this.tuning = hz
    }
    this.close = distance < 32 && time > notes[0].time - 1 && time < notes[notes.length - 1].time + 1
    this.pan.positionX.value = x; this.pan.positionY.value = part.y; this.pan.positionZ.value = z
    const gain = BASE * Math.min(2, worldLevel) * Math.min(2, transmission) * songVolume.value * open
    this.air.frequency.setTargetAtTime(clampAudioHz(this.ctx, Math.max(1500, songCutoff(open))), now, .05)
    if (this.ringing.size) this.mix.gain.setTargetAtTime(gain, now, .06)
    if (!fresh) return
    const end = upcoming(notes, time)
    // Prepare one pitch on the way up, even though nothing can sound yet.
    const next = notes[end]
    if (next && notes[end - 1]?.time !== time && hz[next.blade] > 0) this.sample(next.blade, hz[next.blade])
    for (let i = end - 1; i >= 0 && notes[i].time === time; i--) {
      const { blade, force } = notes[i]
      if (!(force > 0 && hz[blade] > 0)) continue
      if (!this.ringing.size) {
        holdGain(this.mix.gain, now)
        this.mix.gain.setValueAtTime(gain, now)
      }
      const hit = this.ctx.createBufferSource(), env = this.ctx.createGain()
      hit.buffer = this.sample(blade, hz[blade])
      env.gain.value = force
      hit.connect(env).connect(this.pan)
      hit.onended = () => {
        this.ringing.delete(hit)
        hit.disconnect()
        env.disconnect()
      }
      this.ringing.add(hit)
      this.plug.wake(now + hit.buffer.duration + .1)
      hit.start(now)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.silence()
    this.disposed = true
    this.plug.step(Infinity)
    this.pan.disconnect(); this.air.disconnect(); this.mix.disconnect()
  }
}
