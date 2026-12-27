import { kRate } from './kRate'
import { mouth, rate, voiceKey, type Score } from './geckoJam'
import { LateJob } from '../core/sliced'
import { nearestImage } from '../../shared/wrap'

/** AudioBuffers can be made before the user unlocks the context. */
function* prepareVoices(score: Score, bank: Map<string, AudioBuffer>) {
  if (typeof AudioBuffer !== 'undefined') for (const h of score.notes) {
    const key = voiceKey(h)
    if (bank.has(key)) continue
    const channels = mouth(h)
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: channels[0].length, sampleRate: rate })
    channels.forEach((v, i) => buffer.getChannelData(i).set(v))
    bank.set(key, buffer)
    yield
  }
}

type Point = { x: number; y: number; z: number }

/** One source per hit, scheduled ahead on the audio clock. No oscillator,
 * timer or streaming work outside earshot. */
export class GeckoBand {
  private scheduledRoom = -Infinity
  private readonly gain: GainNode
  private readonly filter: BiquadFilterNode
  private readonly pan: StereoPannerNode
  private lastNear = 0
  private lastPan = 0
  private through = 0
  private cheerUntil = -1
  private cheeringFrom = Infinity
  constructor(readonly context: BaseAudioContext, output: AudioNode, private samples: ReadonlyMap<string, AudioBuffer>, readonly score: Score) {
    this.gain = context.createGain()
    this.gain.gain.value = 0
    this.filter = context.createBiquadFilter()
    this.pan = context.createStereoPanner()
    kRate(this.gain.gain, this.pan.pan, this.filter.frequency, this.filter.detune, this.filter.Q, this.filter.gain)
    this.filter.connect(this.pan).connect(this.gain).connect(output)
  }
  cheering(t: number) { return t >= this.cheeringFrom && t < this.cheerUntil }
  cheer(seconds = this.score.loop / 2) {
    const start = Math.max(this.through, this.context.currentTime)
    if (start > this.cheerUntil) this.cheeringFrom = start
    this.cheerUntil = Math.max(this.cheerUntil, start + seconds)
  }
  mix(near: number, pan: number, until: number, room = this.context.currentTime) {
    const ctx = this.context, now = ctx.currentTime
    // Allow the answering trio to land on top of a kick without clipping.
    if (Math.abs(near - this.lastNear) > .001 || !!near !== !!this.lastNear) {
      this.lastNear = near
      this.gain.gain.setTargetAtTime(.73 * near, now, .08)
      this.filter.frequency.setTargetAtTime(Math.min(ctx.sampleRate * .45, 380 + near ** 2 * 10200), now, .09)
    }
    if (!near) return
    if (Math.abs(pan - this.lastPan) > .001) {
      this.lastPan = pan
      this.pan.pan.setTargetAtTime(pan, now, .065)
    }
    // Skip the missed notes after a stall. Never replay a backlog of clicks.
    // Carry the horizon in room seconds so small clock corrections cannot double a note.
    const { loop, notes, gain } = this.score
    const end = room + (until - now)
    const from = this.scheduledRoom > end ? room : Math.max(room, this.scheduledRoom)
    for (let start = Math.floor(from / loop) * loop; start < end; start += loop) {
      for (const h of notes) {
        const note = start + h.at
        const at = now + (note - room)
        if (note < from || note >= end || (h.fill && !this.cheering(at))) continue
        const buffer = this.samples.get(voiceKey(h))
        if (!buffer) continue
        const source = ctx.createBufferSource(), level = ctx.createGain()
        source.buffer = buffer
        level.gain.value = h.level * gain
        source.connect(level).connect(this.filter)
        source.start(at)
      }
    }
    this.scheduledRoom = end
    this.through = until
  }
  dispose() {
    this.gain.disconnect()
    this.pan.disconnect()
    this.filter.disconnect()
  }
}

/** Owned by one Mire grove. Keep dancing even without an unlocked audio context. */
export class GeckoConcert {
  private band?: GeckoBand
  private fading?: GeckoBand
  private fadeEnd = 0
  private distance = Infinity
  private preparing?: LateJob
  private preparedScore?: Score
  private readonly bank = new Map<string, AudioBuffer>()
  constructor(private sites: readonly (Point & { score: Score })[], private size: number,
    private roomTime: () => number) {}
  clock() {
    // Only the parked or honking listener gets the extra fills.
    return { seconds: this.roomTime(), cheering: this.band?.cheering(this.band.context.currentTime) ?? false }
  }
  honk() { if (this.distance < 42) this.band?.cheer() }

  private nearest(eye: Point) {
    let distance = Infinity, site: typeof this.sites[number] | undefined
    for (const p of this.sites) {
      const dx = nearestImage(p.x, eye.x, this.size) - eye.x
      const dz = nearestImage(p.z, eye.z, this.size) - eye.z
      const r = Math.hypot(dx, p.y - eye.y, dz)
      if (r < distance) { distance = r; site = p }
    }
    this.distance = distance
    return site
  }

  // A new score replaces the pending job. Already scheduled notes hold their
  // own AudioBuffers and can fade out after we release the old bank.
  private prepare(score: Score) {
    if (score !== this.preparedScore) {
      this.preparing?.drop()
      this.bank.clear()
      this.preparedScore = score
      this.preparing = new LateJob(prepareVoices(score, this.bank))
    }
    return this.preparing!
  }

  async cover(eye: Point, yieldFrame: (label: string) => Promise<void>) {
    const site = this.nearest(eye)
    if (site && this.distance < 100) await this.prepare(site.score).covered(yieldFrame,'Gecko voices',3)
  }

  listen(ctx: BaseAudioContext, music: GainNode, eye: Point, rightX: number, rightZ: number, parked = false) {
    const site = this.nearest(eye), d = this.distance, now = ctx.currentTime
    if (this.band && this.band.context !== ctx) this.dispose()
    if (this.fading && (this.fading.context !== ctx || now >= this.fadeEnd)) {
      this.fading.dispose()
      this.fading = undefined
    }
    if (this.band && this.band.score !== site?.score) {
      this.fading?.dispose()
      this.fading = this.band
      this.fading.mix(0,0,now)
      this.fadeEnd = now + .56
      this.band = undefined
    }
    // Begin before earshot. A teleport into a gig joins at room time when
    // all voices are ready, never halfway through a partially built chord.
    if (site && d < 140) {
      const job = this.prepare(site.score)
      if (!job.done) void job.sliced(1.5)
    }
    if (!site || d >= 76 || !this.preparing?.done) {
      this.band?.mix(0,0,now)
      return 0
    }
    const dx = nearestImage(site.x, eye.x, this.size) - eye.x
    const dz = nearestImage(site.z, eye.z, this.size) - eye.z
    const pan = .79 * (dx * rightX + dz * rightZ) / Math.max(8, d)
    const near = Math.min(1, (76 - d) / 65) ** 2
    this.band ??= new GeckoBand(ctx, music, this.bank, site.score)
    if (parked && d < 18) this.band.cheer(.4)
    this.band.mix(near, pan, now + .17, this.roomTime())
    return near
  }
  dispose() {
    this.preparing?.drop()
    this.preparing = this.preparedScore = undefined
    this.bank.clear()
    this.fading?.dispose()
    this.band?.dispose()
    this.fading = this.band = undefined
  }
}
