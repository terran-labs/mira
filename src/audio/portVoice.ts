import { HOPPER_RATE, type PortEngine, type PortSound } from '../world/spaceport/portSound'
import { clampAudioHz } from './nyquist'

const RATE = 44100
const N = 20 * RATE

function low(hz: number) {
  const k = 1 - Math.exp(-2 * Math.PI * hz / RATE)
  let y = 0
  return (x: number) => (y += k * (x - y))
}

function band(a: number, b: number) {
  const high = low(a), lo = low(b), roll = low(b)
  const gain = Math.sqrt(RATE / (b - a))
  return (x: number) => {
    const u = roll(lo(x))
    return (u - high(u)) * gain
  }
}

function smooth(t: number) {
  t = Math.max(0, Math.min(1, t))
  return t * t * (3 - 2 * t)
}

/** The 37 m listening sample. Write the reversed launch in the other half
 * of the same mono buffer. Keep the filters alive across small work slices. */
export function engineRenderer(data: Float32Array) {
  let seed = 102488, i = 0
  function noise() {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return seed / 2147483648
  }
  const body = band(38, 95), wash = band(86, 231), edge = band(187, 693), air = band(400, 1430)
  const roll = low(5), rise = low(2), hill = low(44), canyon = low(137)
  return () => {
    const end = Math.min(i + 4096, N)
    for (; i < end; i++) {
      const t = i / RATE, remain = 17 - t
      const y = 16 + 206 * (Math.max(0, remain) / 40) ** 2
      const d = Math.hypot(37, y - 1.7)
      const gain = smooth(t / 3) * smooth(remain / 4.9) * 48 / (28 + d)
      const ripples = 1 + .21 * Math.tanh(roll(noise()) * 54) + .13 * Math.tanh(rise(noise()) * 72)
      const dry = gain * ripples * (.56 * body(noise()) + .28 * wash(noise()) + .118 * edge(noise()) + .046 * air(noise()))
      const early = hill((data[i - 10538] ?? 0) * .25 + (data[i - 19401] ?? 0) * .19)
      const late = canyon((data[i - 27107] ?? 0) * .13 + (data[i - 35623] ?? 0) * .09)
      data[2 * N - 1 - i] = data[i] = (.39 * Math.tanh(dry) + early + late) * smooth((20 - t) / 1.8)
    }
    return i === N
  }
}

interface Point { x: number; y: number; z: number }
interface Rotation extends Point { w: number }

class Channel {
  private source?: AudioBufferSourceNode
  private start = 0
  private launch = false
  private readonly level: GainNode
  private readonly air: BiquadFilterNode
  private readonly pan: StereoPannerNode

  constructor(private context: AudioContext, bus: AudioNode) {
    this.level = context.createGain()
    this.level.gain.value = 0
    this.air = context.createBiquadFilter()
    this.air.type = 'lowpass'
    this.air.Q.value = -3
    this.pan = context.createStereoPanner()
    this.air.connect(this.level).connect(this.pan).connect(bus)
  }

  get nodeCount() { return this.source ? 4 : 3 }

  stop() {
    if (!this.source) return
    this.source.stop()
    this.source.disconnect()
    this.source = undefined
  }

  update(e: PortEngine, p: Point, q: Rotation, now: number, buffer: AudioBuffer) {
    if (!e.active) return this.stop()
    const x = e.x - p.x, y = e.y - p.y, z = e.z - p.z
    const d = Math.hypot(x, y, z)
    const small = e.kind === 'hopper'
    const range = small ? 260 : 940
    if (!(d < range)) return this.stop()
    const rate = small ? HOPPER_RATE : 1
    const start = now - e.offset / rate
    // Jump only for a seek, never to chase the changing propagation delay.
    if (this.source && (e.launch !== this.launch || Math.abs(start - this.start) > 3)) this.stop()
    if (!this.source) {
      this.launch = e.launch
      this.start = start
      const source = this.source = this.context.createBufferSource()
      source.buffer = buffer
      source.playbackRate.value = rate
      source.connect(this.air)
      this.level.gain.cancelScheduledValues(now)
      this.level.gain.setValueAtTime(0, now)
      source.start(now, (e.launch ? 20 : 0) + e.offset, 20 - e.offset)
    }
    const far = Math.max(0, d - 60) / (small ? 52 : 180)
    const gain = (small ? .19 : 1) * e.burn * smooth((range - d) / (.2 * range)) / (1 + far * far)
    const right = x * (1 - 2 * (q.y * q.y + q.z * q.z)) +
      2 * (y * (q.x * q.y + q.w * q.z) + z * (q.x * q.z - q.w * q.y))
    // Equal-power panning sends a centred mono signal to each ear at -3 dB.
    this.level.gain.setTargetAtTime(gain * Math.SQRT2, now, .045)
    this.pan.pan.setTargetAtTime(.48 * right / Math.max(1, d), now, .09)
    this.air.frequency.setTargetAtTime(clampAudioHz(this.context, 100 + 15400 / (1 + 14 * far * far)), now, .09)
  }

  dispose() {
    this.stop()
    this.level.disconnect()
    this.air.disconnect()
    this.pan.disconnect()
  }
}

/** One mixer per unlocked context. No source runs between burns. */
export class PortVoice {
  private buffer?: AudioBuffer
  private preparing?: ReturnType<typeof setTimeout>
  private ship?: Channel
  private hopper?: Channel

  constructor(private context: AudioContext, private bus: AudioNode) {}

  get nodeCount() { return (this.ship?.nodeCount ?? 0) + (this.hopper?.nodeCount ?? 0) }

  update(state: PortSound, position: Point, rotation: Rotation, enabled: boolean, now: number) {
    if (!state.present) {
      if (this.buffer) this.dispose()
      return
    }
    if (!enabled || this.context.state !== 'running') {
      this.ship?.stop()
      this.hopper?.stop()
      return
    }
    if (!this.buffer) {
      this.buffer = this.context.createBuffer(1, N * 2, RATE)
      this.ship = new Channel(this.context, this.bus)
      this.hopper = new Channel(this.context, this.bus)
      // A late arrival should not have to wait 216 frames for the first burn.
      // Yield between small batches, independently of the game's frame rate.
      const render = engineRenderer(this.buffer.getChannelData(0))
      const prepare = () => {
        const deadline = performance.now() + 1
        do {
          if (render()) { this.preparing = undefined; return }
        } while (performance.now() < deadline)
        this.preparing = setTimeout(prepare, 0)
      }
      this.preparing = setTimeout(prepare, 0)
    }
    if (this.preparing !== undefined) return
    this.ship?.update(state.ship, position, rotation, now, this.buffer)
    this.hopper?.update(state.hopper, position, rotation, now, this.buffer)
  }

  dispose() {
    this.ship?.dispose()
    this.hopper?.dispose()
    clearTimeout(this.preparing)
    this.ship = this.hopper = this.buffer = this.preparing = undefined
  }
}
