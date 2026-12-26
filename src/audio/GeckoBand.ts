import { loop, mouth, rate, score, voiceKey } from './geckoJam'
import { nearestImage } from '../../shared/wrap'

type Point = { x: number; y: number; z: number }

/** One source per hit, scheduled ahead on the audio clock. No oscillator,
 * timer or streaming work outside earshot. */
export class GeckoBand {
  private readonly samples = new Map<string, AudioBuffer>()
  private readonly gain: GainNode
  private readonly filter: BiquadFilterNode
  private readonly pan: StereoPannerNode
  private through = 0
  private cheerUntil = -1
  private cheeringFrom = Infinity
  constructor(readonly context: BaseAudioContext, output: AudioNode) {
    this.gain = context.createGain()
    this.gain.gain.value = 0
    this.filter = context.createBiquadFilter()
    this.pan = context.createStereoPanner()
    this.filter.connect(this.pan).connect(this.gain).connect(output)
  }
  cheering(t: number) { return t >= this.cheeringFrom && t < this.cheerUntil }
  cheer(seconds = loop / 2) {
    const start = Math.max(this.through, this.context.currentTime)
    if (start > this.cheerUntil) this.cheeringFrom = start
    this.cheerUntil = Math.max(this.cheerUntil, start + seconds)
  }
  mix(near: number, pan: number, until: number) {
    const ctx = this.context, now = ctx.currentTime
    // Allow the answering trio to land on top of a kick without clipping.
    this.gain.gain.setTargetAtTime(.73 * near, now, .08)
    if (!near) return
    this.pan.pan.setTargetAtTime(pan, now, .065)
    this.filter.frequency.setTargetAtTime(Math.min(ctx.sampleRate * .45, 380 + near ** 2 * 10200), now, .09)
    // Skip the missed notes after a stall. Never replay a backlog of clicks.
    const from = Math.max(now, this.through)
    for (let start = Math.floor(from / loop) * loop; start < until; start += loop) {
      for (const h of score) {
        const at = start + h.at
        if (at < from || at >= until || (h.fill && !this.cheering(at))) continue
        const key = voiceKey(h)
        let buffer = this.samples.get(key)
        if (!buffer) {
          const channels = mouth(h)
          buffer = ctx.createBuffer(2, channels[0].length, rate)
          channels.forEach((v, i) => buffer!.getChannelData(i).set(v))
          this.samples.set(key, buffer)
        }
        const source = ctx.createBufferSource(), level = ctx.createGain()
        source.buffer = buffer
        level.gain.value = h.level
        source.connect(level).connect(this.filter)
        source.start(at)
      }
    }
    this.through = until
  }
  dispose() {
    this.gain.disconnect()
    this.pan.disconnect()
    this.filter.disconnect()
    this.samples.clear()
  }
}

/** Owned by one Mire grove. Keep dancing even without an unlocked audio context. */
export class GeckoConcert {
  private band?: GeckoBand
  private distance = Infinity
  private silentTime = 0
  private vehicle?: Point
  constructor(private sites: readonly Point[], private size: number) {}
  get target() { return this.vehicle }
  clock(dt: number) {
    const ctx = this.band?.context
    this.silentTime = ctx?.state === 'running' ? ctx.currentTime : this.silentTime + dt
    return { seconds: this.silentTime, cheering: !!this.band?.cheering(this.silentTime) }
  }
  honk() { if (this.distance < 42) this.band?.cheer() }
  listen(ctx: AudioContext, music: GainNode, eye: Point, rightX: number, rightZ: number, driver?: Point, parked = false) {
    this.vehicle = driver
    let d = Infinity, pan = 0
    for (const p of this.sites) {
      const dx = nearestImage(p.x, eye.x, this.size) - eye.x
      const dz = nearestImage(p.z, eye.z, this.size) - eye.z
      const r = Math.hypot(dx, p.y - eye.y, dz)
      if (r < d) {
        d = r
        pan = .79 * (dx * rightX + dz * rightZ) / Math.max(8, r)
      }
    }
    this.distance = d
    const near = Math.max(0, Math.min(1, (76 - d) / 65)) ** 2
    if (this.band && this.band.context !== ctx) this.dispose()
    if (near && !this.band) this.band = new GeckoBand(ctx, music)
    if (parked && d < 18) this.band?.cheer(.4)
    this.band?.mix(near, pan, ctx.currentTime + .17)
    return near
  }
  dispose() { this.band?.dispose(); this.band = undefined }
}
