import { kRate } from './kRate'
import { deck, djTime, drop, overlap, playBetween, rate, roomSeconds, scores, voice, voiceKey, type Hit } from './geckoJam'
import { LateJob } from '../core/sliced'
import { nearestImage } from '../../shared/wrap'

/** AudioBuffers can be made before the user unlocks the context. */
function* prepareVoices(bank: Map<string, AudioBuffer>, notes: Hit[]) {
  if (typeof AudioBuffer !== 'undefined') for (const h of notes) {
    const key = voiceKey(h)
    if (bank.has(key)) continue
    const channels = yield* voice(h)
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: channels[0].length, sampleRate: rate })
    channels.forEach((v, i) => buffer.getChannelData(i).set(v))
    bank.set(key, buffer)
    yield
  }
}

type Point = { x: number; y: number; z: number; gone?: boolean }

/** One source per hit, scheduled ahead on the audio clock. No oscillator,
 * timer or streaming work outside earshot. */
class GeckoBand {
  private scheduledRoom = -Infinity
  private readonly gain: GainNode
  private readonly filter: BiquadFilterNode
  private readonly pan: StereoPannerNode
  private readonly decks = new Map<number, { input: BiquadFilterNode; level: GainNode; weight: number }>()
  private lastNear = 0
  private lastPan = 0
  private through = 0
  private lastDrop = -Infinity
  private cheerUntil = -1
  private cheeringFrom = Infinity
  constructor(readonly context: BaseAudioContext, output: AudioNode, private samples: ReadonlyMap<string, AudioBuffer>) {
    this.gain = context.createGain()
    this.gain.gain.value = 0
    this.filter = context.createBiquadFilter()
    this.pan = context.createStereoPanner()
    kRate(this.gain.gain, this.pan.pan, this.filter.frequency, this.filter.detune, this.filter.Q, this.filter.gain)
    this.filter.connect(this.pan).connect(this.gain).connect(output)
  }
  cheering(t: number) { return t >= this.cheeringFrom && t < this.cheerUntil }
  cheer(seconds = scores[0].loop / 2) {
    const start = Math.max(this.through, this.context.currentTime)
    if (start > this.cheerUntil) this.cheeringFrom = start
    this.cheerUntil = Math.max(this.cheerUntil, start + seconds)
  }
  private fade(dj: number, weight: number) {
    const ctx = this.context
    let bus = this.decks.get(dj)
    if (!bus) {
      const input = ctx.createBiquadFilter(), level = ctx.createGain()
      input.Q.value = -3
      kRate(input.frequency, input.Q, input.gain, input.detune, level.gain)
      input.connect(level).connect(this.filter)
      bus = { input, level, weight:-1 }
      this.decks.set(dj,bus)
    }
    if (weight===bus.weight) return
    const { gain, cutoff } = deck(weight)
    const hz = Math.min(ctx.sampleRate*.45,cutoff)
    if (bus.weight===-1) {
      bus.input.frequency.value = hz
      bus.level.gain.value = gain
    } else {
      bus.input.frequency.setTargetAtTime(hz,ctx.currentTime,.026)
      bus.level.gain.setTargetAtTime(gain,ctx.currentTime,.026)
    }
    bus.weight = weight
  }
  private hit(h: Hit, at: number, output: AudioNode, gain: number) {
    const buffer = this.samples.get(voiceKey(h))
    if (!buffer) return
    const source = this.context.createBufferSource(), level = this.context.createGain()
    source.buffer = buffer
    level.gain.value = h.level * gain
    source.connect(level).connect(output)
    source.start(at)
  }
  bassDrop(room: number) {
    const at = roomSeconds(Math.floor(djTime(room).beat)+1)
    if (at-this.lastDrop < drop.duration) return
    this.lastDrop = at
    this.hit(drop,this.context.currentTime+(at-room),this.filter,1)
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
    const end = room + (until - now)
    const from = this.scheduledRoom > end ? room : Math.max(room, this.scheduledRoom)
    const clock = djTime(room)
    this.fade(clock.dj,1-clock.mix)
    if (clock.mix || djTime(end).mix) this.fade(clock.next,clock.mix)
    for (const index of this.decks.keys()) {
      if (index!==clock.dj && (index!==clock.next || !clock.mix)) this.fade(index,0)
    }
    playBetween(from,end,(note,dj,h)=>{
      const at = now+(note-room)
      if (h.fill && !this.cheering(at)) return
      this.hit(h,at,this.decks.get(dj)!.input,scores[dj].gain)
    })
    this.scheduledRoom = end
    this.through = until
  }
  dispose() {
    for (const {input,level} of this.decks.values()) {
      input.disconnect()
      level.disconnect()
    }
    this.gain.disconnect()
    this.pan.disconnect()
    this.filter.disconnect()
  }
}

/** Owned by one Mire grove. Keep dancing even without an unlocked audio context. */
export class GeckoConcert {
  private band?: GeckoBand
  private distance = Infinity
  private readonly bank = new Map<string, AudioBuffer>()
  private readonly preparing = new Map<number,LateJob>()
  private readonly reply = new LateJob(prepareVoices(this.bank,[drop]))
  private pendingDrop = false

  private voices(index: number) {
    let job = this.preparing.get(index)
    if (!job) {
      job = new LateJob(prepareVoices(this.bank,scores[index].notes))
      this.preparing.set(index,job)
    }
    return job
  }
  constructor(private sites: readonly Point[], private size: number,
    private roomTime: () => number) {}
  clock() {
    // Only the parked or honking listener gets the extra fills.
    return { seconds: this.roomTime(), cheering: this.band?.cheering(this.band.context.currentTime) ?? false }
  }
  lastHorn = -Infinity
  honk() {
    if (this.distance >= 42) return
    const now = this.roomTime()
    if (now >= this.lastHorn && now - this.lastHorn < 5) return
    this.lastHorn = now
    this.pendingDrop = true
    this.band?.cheer()
  }

  private nearest(eye: Point) {
    let distance = Infinity, site: typeof this.sites[number] | undefined
    for (const p of this.sites) {
      if (p.gone) continue
      const dx = nearestImage(p.x, eye.x, this.size) - eye.x
      const dz = nearestImage(p.z, eye.z, this.size) - eye.z
      const r = Math.hypot(dx, p.y - eye.y, dz)
      if (r < distance) { distance = r; site = p }
    }
    this.distance = distance
    return site
  }

  async cover(eye: Point, yieldFrame: (label: string) => Promise<void>) {
    const site = this.nearest(eye)
    if (!site || this.distance>=100) return
    const { dj, next, mix } = djTime(this.roomTime())
    await this.voices(dj).covered(yieldFrame,'Gecko voices',3)
    if (mix) await this.voices(next).covered(yieldFrame,'Gecko voices',3)
  }

  listen(ctx: BaseAudioContext, music: GainNode, eye: Point, rightX: number, rightZ: number, parked = false) {
    const site = this.nearest(eye), d = this.distance, now = ctx.currentTime
    if (this.band && this.band.context !== ctx) {
      this.band.dispose()
      this.band = undefined
    }
    // Every site plays the same room beat. Moving between them only changes
    // distance and pan, so the same prepared voices carry across the shore.
    if (!site || d>=140) {
      this.band?.mix(0,0,now)
      return 0
    }
    const room = this.roomTime()
    const { dj, next, remaining } = djTime(room)
    const active = this.voices(dj)
    if (!active.done) void active.sliced(1.5)
    // Start the second bank two bars before the first pickup.
    if (remaining<overlap+8) {
      const guest = this.voices(next)
      if (!guest.done) void guest.sliced(1.5)
    }
    if (d >= 76 || !active.done) {
      this.band?.mix(0,0,now)
      return 0
    }
    const dx = nearestImage(site.x, eye.x, this.size) - eye.x
    const dz = nearestImage(site.z, eye.z, this.size) - eye.z
    const pan = .79 * (dx * rightX + dz * rightZ) / Math.max(8, d)
    const near = Math.min(1, (76 - d) / 65) ** 2
    this.band ??= new GeckoBand(ctx, music, this.bank)
    if (parked && d < 18) this.band.cheer(.4)
    if (this.pendingDrop) {
      if (room-this.lastHorn>1) this.pendingDrop = false
      else if (!this.reply.done) void this.reply.sliced(1.5)
      else {
        this.band.bassDrop(room)
        this.pendingDrop = false
      }
    }
    this.band.mix(near, pan, now + .17, room)
    return near
  }
  dispose() {
    this.reply.drop()
    for (const job of this.preparing.values()) job.drop()
    this.bank.clear()
    this.band?.dispose()
    this.band = undefined
  }
}
