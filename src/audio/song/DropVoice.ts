import { nearestImage } from '../../../shared/wrap'
import { dropStage, duration, rate, strokes } from './sevenDrops'
import { songLevel } from './SongVoice'

// The study is mastered at -22 LUFS. Keep the level heard on the
// high dune in denser air too, leaving room for both volume sliders.
const BASE = 1.11
const CLOSE = 4, RANGE = 80

type Position = { x: number; y: number; z: number }

/** Preserve the stereo image and the returns from the sand beside the
 * circle. Across the dune the same take loses volume and treble. */
export function dropLevel(distance: number) {
  return songLevel(distance - CLOSE, RANGE - CLOSE)
}

export class DropVoice {
  private worker?: Worker
  private sound?: AudioBuffer
  private source?: AudioBufferSourceNode
  private air?: BiquadFilterNode
  private mix?: GainNode
  private origin = 0
  private failed = -Infinity
  nearby = false

  constructor(private readonly ctx: BaseAudioContext, private readonly output: AudioNode) {}

  get nodeCount() { return this.source ? 3 : 0 }

  private prepare(start: number) {
    if (this.worker || this.failed === start) return
    try {
      const worker = this.worker = new Worker(new URL('./stoneWorker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }: MessageEvent<Float32Array<ArrayBuffer>[]>) => {
        if (worker !== this.worker) return
        this.sound = this.ctx.createBuffer(2, data[0].length, rate)
        this.sound.copyToChannel(data[0], 0)
        this.sound.copyToChannel(data[1], 1)
        worker.terminate()
        this.worker = undefined
      }
      worker.onerror = () => {
        if (worker !== this.worker) return
        this.failed = start
        this.dispose()
      }
      worker.postMessage(strokes)
    } catch {
      this.failed = start
      this.dispose()
    }
  }

  update(listener: Position, level: number, room: number, size: number, transmission = 1) {
    const circle = dropStage.circle
    const voice = Math.min(BASE, 3.55 * transmission) * level
    if (!circle || !(voice > 0) || !Number.isFinite(voice + room)) return this.dispose()
    const x = size > 0 ? nearestImage(circle.x, listener.x, size) : circle.x
    const z = size > 0 ? nearestImage(circle.z, listener.z, size) : circle.z
    const distance = Math.hypot(x - listener.x, circle.y - listener.y, z - listener.z)
    const elapsed = room - circle.start
    if (!(distance < RANGE + 48) || elapsed >= duration || elapsed < -10) return this.dispose()
    if (!this.sound) return this.prepare(circle.start)

    const ctx = this.ctx, now = ctx.currentTime
    // Subtracting a Unix time can leave a fraction of a sample.
    // Schedule on the device grid so Web Audio need not interpolate
    // every stroke when the device and the score both run at 48 kHz.
    const origin = Math.round((now - elapsed) * ctx.sampleRate) / ctx.sampleRate
    // Recover from a suspended context or a room clock correction. Join
    // at the current sample, including the tails of earlier strokes.
    if (this.source && Math.abs(origin - this.origin) > .06) this.stop()
    // The score takes two seconds to recede for a stopped listener.
    // Start that fade before booking the first pair of strokes.
    this.nearby = distance < 32 && elapsed >= -3
    if (elapsed < -.5) return
    const open = dropLevel(distance)
    // The loudest unison peaks at -2.6 dBTP. Leave room before the
    // shared limiter even with both volume controls at maximum.
    const gain = Math.min(1.2, voice) * open
    const cutoff = ctx.sampleRate * .5
    const hz = Math.min(cutoff, 900 + open * (cutoff - 900))
    if (!this.source) {
      if (!open) return
      this.source = ctx.createBufferSource()
      this.source.buffer = this.sound
      this.air = ctx.createBiquadFilter()
      this.air.type = 'lowpass'
      this.air.Q.value = -3
      this.air.frequency.value = hz
      this.mix = ctx.createGain()
      this.mix.gain.value = elapsed > 0 ? 0 : gain
      this.source.connect(this.air).connect(this.mix).connect(this.output)
      this.origin = origin
      this.source.start(Math.max(now, origin), Math.max(0, Math.round(elapsed * rate) / rate))
    }
    this.air!.frequency.setTargetAtTime(hz, now, .04)
    this.mix!.gain.setTargetAtTime(gain, now, .025)
  }

  private stop() {
    this.source?.stop()
    this.source?.disconnect()
    this.air?.disconnect()
    this.mix?.disconnect()
    this.source = this.air = this.mix = undefined
    this.nearby = false
  }

  dispose() {
    this.stop()
    this.worker?.terminate()
    this.worker = this.sound = undefined
  }
}
