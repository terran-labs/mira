import { HOPPER_RATE, PORT_RATE, type PortEngine, type PortSound } from '../world/spaceport/portSound'
import { clampAudioHz } from './nyquist'

function smooth(t: number) {
  t = Math.max(0, Math.min(1, t))
  return t * t * (3 - 2 * t)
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
  private owner?: PortSound
  private ship?: Channel
  private hopper?: Channel

  constructor(private context: AudioContext, private bus: AudioNode) {}

  get nodeCount() { return (this.ship?.nodeCount ?? 0) + (this.hopper?.nodeCount ?? 0) }

  update(state: PortSound, position: Point, rotation: Rotation, enabled: boolean, now: number) {
    if (this.owner && (this.owner !== state || !state.present)) this.dispose()
    if (!state.present) return
    if (!enabled || this.context.state !== 'running') {
      this.ship?.stop()
      this.hopper?.stop()
      return
    }
    if (!this.buffer) {
      const samples = state.samples
      if (!samples) return
      this.owner = state
      this.buffer = this.context.createBuffer(1, samples.length, PORT_RATE)
      this.buffer.getChannelData(0).set(samples)
      state.samples = undefined
      this.ship = new Channel(this.context, this.bus)
      this.hopper = new Channel(this.context, this.bus)
    }
    this.ship?.update(state.ship, position, rotation, now, this.buffer)
    this.hopper?.update(state.hopper, position, rotation, now, this.buffer)
  }

  dispose() {
    this.ship?.dispose()
    this.hopper?.dispose()
    this.ship = this.hopper = this.buffer = this.owner = undefined
  }
}
