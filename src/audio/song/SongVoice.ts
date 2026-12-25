/**
 * A people's song at their fire, synthesised live (#1087): no recording, no audio file. What is
 * sung comes from compose.ts; this file only turns those notes into sound, in the manner of the
 * landmark's chord and the engine voices. The first audible gathering builds the pool once.
 * AudioParam events drive it from then on.
 *
 * Graph (one of these per game; it voices the nearest singing circle in earshot):
 *
 *   per sung voice (POOL of them):
 *     saw -> 3 band-pass formants -> formant levels -> envelope -> panner at the singer's seat -+
 *     (three shared slow sines -> per-voice depth -> the saw's detune: vibrato)                  |
 *   drone: 6 sines (root and "fifth", each a beating pair; two overtones) -> level -+            |
 *   pulse: struck partials -> envelope; noise -> band-pass -> click envelope -------+-> panner   |
 *                                                                      at the fire -------------+
 *                                                            camp level -> low-pass (the air) -> output
 *
 * Distance is the camp's: from the edge of its range only the drone and the pulse get through
 * the low-pass, and the voices open as the listener closes in. Inside the circle each singer is
 * heard from their own seat and the near ones are louder, so going round the fire changes the mix.
 *
 * Cost. The pool is fixed (POOL voices of ten nodes, built once). `audio.songVoices` caps how
 * many are used; past it the group singers farthest from the listener go unvoiced, never the
 * caller, the drone or the pulse. Notes are written about a second ahead in half-second blocks
 * from the frame update, as AudioParam events on nodes that already exist: nothing is created
 * per note. With no singing circle in earshot (or the song volume at 0, or the lobby) update()
 * returns before any scheduling and the whole graph is unplugged from the output, so the audio
 * thread computes none of it.
 *
 * It sounds on the world output, so the master volume, mute, pause, a hidden tab and the
 * underwater low-pass all act on it as they do on the landmark.
 */
import { nearestImage } from '../../../shared/wrap'
import { IdlePlug } from '../Engine'
import { kRate } from '../kRate'
import { clampAudioHz } from '../nyquist'
import { panningModel } from '../params'
import { PART_CALL, PART_PULSE, callerOf, degreeHz, hashU, sings, songNotes, sungNote, tribeOf, type SongNote, type SungNote, type Tribe } from './compose'
import { songCircle, songDrone, songMaxVoices, songPulse, songRange, songVolume } from './params'
import { YETI } from './people'
import type { SongCircle } from './stage'

/** Voices built. `audio.songVoices` chooses how many of them are used. */
export const POOL = 12
/** Seconds of song kept scheduled ahead of the clock, and the size of each block written. */
export const LOOKAHEAD = 1
export const BLOCK = 0.5
/** A room clock this far from where the song was expected (a pause, a resync) starts the schedule again. */
const JUMP = 0.35
/** Camp level at the fire at volume 1, and each voice's level inside it. */
const BASE = 0.5
const VOICE = 0.42
const DRONE = 0.11
const PULSE = 0.2
/** dB the camp is down at the edge of its range before the last fade. */
const EDGE_DB = 24
const EDGE_DECAY = (-EDGE_DB / 20) * Math.LN10
const FORMANT_Q = [3.2, 7, 9] as const

const fin = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback)
const unit = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0)

/** Loudness 0..1 of a camp `distance` metres away that is heard from `range` metres. Always finite. */
export function songLevel(distance: number, range: number): number {
  const r = Math.max(1, fin(range, 320))
  const t = (Number.isFinite(distance) ? Math.max(0, distance) : Infinity) / r
  if (!(t < 1)) return 0
  const fade = Math.min(1, (1 - t) / 0.3)
  return Math.exp(EDGE_DECAY * t) * fade * fade * (3 - 2 * fade)
}

/**
 * The camp is eased down close up, by up to 3 dB, so the song leaves room for the score and for speech
 * at the fire (a listener, 24 December 2026). By about half the range, 150 m of 320, it is untouched.
 * Apart from songLevel, which also sets how open the air sounds. Always finite, 0.7 to 1.
 */
export function nearTrim(distance: number, range: number): number {
  const t = Math.max(0, fin(distance, 0)) / Math.max(1, fin(range, 320))
  return 10 ** (-3 / 20 * unit((0.47 - t) / 0.44))
}

/** The air's low-pass (Hz) for a camp at loudness `open`: a dull drone far off, open at the fire. */
export function songCutoff(open: number): number {
  const o = unit(fin(open, 0))
  return 320 + 9000 * o * o
}

/**
 * How much louder (or quieter) a singer `d` metres away is than the camp as a whole, for a
 * listener `inside` the circle (0 outside it, 1 at the fire). 1 from outside: a camp far off is
 * one sound. Always finite, 0.4 to 2.5.
 */
export function nearGain(d: number, inside: number): number {
  const near = Math.min(2.5, Math.max(0.4, 8 / Math.max(2, fin(d, 8))))
  return 1 + unit(fin(inside, 0)) * (near - 1)
}

export interface StrikeShape {
  /** Loudness against the pattern's own accent, 0.7 to 1.12. */
  level: number
  /** Ring length against the instrument's, 0.75 to 1.3. */
  ring: number
  /** Cents off the stroke's pitch, within 18 either way: where on the ice the blow landed. */
  cents: number
  /** How much of the blow itself is heard, 0.45 to 1.1. */
  click: number
}

/**
 * No hand strikes twice alike. Each stroke's own loudness, ring, pitch and blow come from the
 * tribe's seed and the stroke's time in the song, so they differ from one stroke to the next and
 * are the same on every client. Pure and always finite.
 */
export function strikeShape(seed: number, time: number, out: StrikeShape): StrikeShape {
  const k = Number.isFinite(time) ? Math.round(time * 16) : 0
  out.level = 0.7 + 0.42 * hashU(seed, 8100, k)
  out.ring = 0.75 + 0.55 * hashU(seed, 8101, k)
  out.cents = (hashU(seed, 8102, k) - 0.5) * 36
  out.click = 0.45 + 0.65 * hashU(seed, 8103, k)
  return out
}

interface Slot {
  osc: OscillatorNode
  formants: BiquadFilterNode[]
  levels: GainNode[]
  env: GainNode
  vibrato: GainNode
  panner: PannerNode
  /** Index of the singer this voice is, or -1 when free. */
  owner: number
  size: number
  near: number
  px: number; py: number; pz: number
  /** When the notes booked last begin, and when the last of them ends (audio clock). */
  starts: Float64Array
  booked: number
  until: number
  /** A voice whose singer has left is still finishing a note until then. */
  busy: number
}

export class SongVoice {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioScheduledSourceNode[] = []
  private readonly slots: Slot[] = []
  private readonly camp: GainNode
  private readonly air: BiquadFilterNode
  private readonly firePanner: PannerNode
  private readonly droneOscs: OscillatorNode[] = []
  private readonly droneLevel: GainNode
  private readonly strike: OscillatorNode[] = []
  private readonly strikeEnv: GainNode
  private readonly clickEnv?: GainNode
  private readonly plug: IdlePlug
  private readonly notes: SongNote[] = []
  private readonly sung: SungNote = { hz: 0, late: 0, detune: 0 }
  private readonly want = new Int16Array(POOL)
  private tribe?: Tribe
  private circleId = NaN
  private active = false
  private inCircle = false
  private scheduledUntil = NaN
  private lastSong = NaN
  private lastNow = NaN
  private lastGain = 0
  private lastCutoff = NaN
  private lastDrone = NaN
  private fx = NaN; private fy = NaN; private fz = NaN
  private strikeLow = 400
  private strikeHigh = 600
  private disposed = false
  /** Diagnostics and tests: voices in use, and notes and strokes written since the last reset. */
  voicesInUse = 0
  written = 0

  constructor(private readonly context: BaseAudioContext, output: AudioNode, noise?: AudioBuffer) {
    const own = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const source = <T extends AudioScheduledSourceNode>(node: T): T => { this.sources.push(node); return own(node) }
    // Direction only: the camp's own level carries distance, so far singers do not vanish.
    // Singers are always equal-power: a head-related panner costs about seven times as much
    // (params.ts, hrtf) and a ring of seats is told apart left to right. The fire follows the setting.
    const panner = (model: PanningModelType): PannerNode => {
      const p = own(context.createPanner())
      p.panningModel = model; p.distanceModel = 'inverse'; p.rolloffFactor = 0
      return p
    }
    this.camp = own(context.createGain()); this.camp.gain.value = 0
    this.air = own(context.createBiquadFilter()); this.air.type = 'lowpass'; this.air.Q.value = 0.5; this.air.frequency.value = 320
    this.camp.connect(this.air)
    this.plug = new IdlePlug(this.air, output, 1.6)
    this.firePanner = panner(panningModel()); this.firePanner.connect(this.camp)

    // Vibrato: three slow sines shared round the pool, so no two neighbours waver together.
    const lfos = [4.6, 5.2, 5.9].map(hz => { const o = source(context.createOscillator()); o.frequency.value = hz; return o })
    for (let i = 0; i < POOL; i++) {
      const osc = source(context.createOscillator()); osc.type = 'sawtooth'; osc.frequency.value = 110
      const env = own(context.createGain()); env.gain.value = 0
      const vibrato = own(context.createGain()); vibrato.gain.value = 0
      lfos[i % lfos.length].connect(vibrato).connect(osc.detune)
      const formants: BiquadFilterNode[] = [], levels: GainNode[] = []
      for (let k = 0; k < 3; k++) {
        const f = own(context.createBiquadFilter()); f.type = 'bandpass'; f.Q.value = FORMANT_Q[k]; f.frequency.value = 500 * (k + 1)
        const level = own(context.createGain()); level.gain.value = k === 0 ? 1 : 0.3
        osc.connect(f).connect(level).connect(env)
        kRate(f.frequency, f.Q, level.gain)
        formants.push(f); levels.push(level)
      }
      kRate(osc.frequency)
      const p = panner('equalpower'); env.connect(p).connect(this.camp)
      this.slots.push({ osc, formants, levels, env, vibrato, panner: p, owner: -1, size: 1, near: 1, px: NaN, py: NaN, pz: NaN, starts: new Float64Array(16).fill(-1), booked: 0, until: 0, busy: 0 })
    }

    // Drone: the root and the tribe's fifth, each a pair a fraction of a hertz apart, and two
    // overtones of the root so a phone speaker still carries its shape.
    this.droneLevel = own(context.createGain()); this.droneLevel.gain.value = 0
    const droneWeights = [0.5, 0.5, 0.3, 0.3, 0.2, 0.09]
    for (let i = 0; i < droneWeights.length; i++) {
      const o = source(context.createOscillator()), g = own(context.createGain())
      o.frequency.value = 80; g.gain.value = droneWeights[i]
      o.connect(g).connect(this.droneLevel); this.droneOscs.push(o)
    }
    // It breathes: the group hums it, and nobody hums evenly.
    const breath = source(context.createOscillator()); breath.frequency.value = 0.083
    const breathDepth = own(context.createGain()); breathDepth.gain.value = 0
    breath.connect(breathDepth).connect(this.droneLevel.gain)
    this.breathDepth = breathDepth
    this.droneLevel.connect(this.firePanner)

    // Pulse: struck partials under one envelope, and a click of noise for the blow itself.
    this.strikeEnv = own(context.createGain()); this.strikeEnv.gain.value = 0
    for (let i = 0; i < 4; i++) {
      const o = source(context.createOscillator()), g = own(context.createGain())
      o.frequency.value = 400 * (i + 1); g.gain.value = 0
      o.connect(g).connect(this.strikeEnv); this.strike.push(o); this.strikeWeights.push(g)
    }
    this.strikeEnv.connect(this.firePanner)
    if (noise) {
      const n = source(context.createBufferSource()); n.buffer = noise; n.loop = true
      const band = own(context.createBiquadFilter()); band.type = 'bandpass'; band.frequency.value = clampAudioHz(context, 3200, 20); band.Q.value = 0.9
      this.clickEnv = own(context.createGain()); this.clickEnv.gain.value = 0
      n.connect(band).connect(this.clickEnv).connect(this.firePanner)
    }
    for (const s of this.sources) s.start()
  }
  private readonly breathDepth: GainNode
  private readonly strikeWeights: GainNode[] = []

  get nodeCount(): number { return this.disposed ? 0 : this.nodes.length }
  /** True while a circle is being voiced. */
  get singing(): boolean { return this.active }
  /** The drone continues between phrases, even when every singer takes a breath. */
  get nearby(): boolean { return this.active && this.inCircle && this.lastGain > 1e-4 }
  get plugged(): boolean { return this.plug.connected }

  /** Tune the drone and the struck instrument to a tribe: on a new camp, never per frame. */
  private retune(tribe: Tribe, now: number): void {
    this.tribe = tribe
    const ctx = this.context, d = this.droneOscs
    const set = (p: AudioParam, hz: number) => p.setTargetAtTime(clampAudioHz(ctx, fin(hz, 80), 10), now, 0.05)
    const [root, fifth] = tribe.droneHz, [b0, b1] = tribe.droneBeat
    set(d[0].frequency, root + b0 / 2); set(d[1].frequency, root - b0 / 2)
    set(d[2].frequency, fifth + b1 / 2); set(d[3].frequency, fifth - b1 / 2)
    set(d[4].frequency, root * 2 + b0); set(d[5].frequency, root * 3 - b1)
    const pulse = tribe.people.pulse
    if (pulse) {
      // The struck pitches belong to the scale too: the tribe's root and fifth, in the octave
      // nearest the instrument's own register.
      const n = tribe.cents.length
      let octave = 0
      while (degreeHz(tribe, (octave + 1) * n) < pulse.instrument.hz[0] * 1.3 && octave < 6) octave++
      this.strikeLow = degreeHz(tribe, octave * n)
      this.strikeHigh = degreeHz(tribe, octave * n + tribe.fifth)
      for (let i = 0; i < this.strikeWeights.length; i++) this.strikeWeights[i].gain.setTargetAtTime(fin(pulse.instrument.weights[i] ?? 0, 0), now, 0.02)
    }
  }

  /** Forget everything scheduled and let what is sounding die away. */
  private reset(now: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      s.env.gain.cancelScheduledValues(now); s.env.gain.setTargetAtTime(0, now, 0.05)
      s.vibrato.gain.cancelScheduledValues(now)
      s.osc.frequency.cancelScheduledValues(now)
      for (let k = 0; k < 3; k++) { s.formants[k].frequency.cancelScheduledValues(now); s.levels[k].gain.cancelScheduledValues(now) }
      s.starts.fill(-1); s.until = 0; s.busy = 0
    }
    this.strikeEnv.gain.cancelScheduledValues(now); this.strikeEnv.gain.setTargetAtTime(0, now, 0.05)
    for (let i = 0; i < this.strike.length; i++) this.strike[i].frequency.cancelScheduledValues(now)
    if (this.clickEnv) { this.clickEnv.gain.cancelScheduledValues(now); this.clickEnv.gain.setTargetAtTime(0, now, 0.02) }
    this.scheduledUntil = NaN
    this.written = 0
  }

  /**
   * A singer has left its seat: it finishes the note it is on and starts no other, though the
   * next ones are already booked.
   */
  private leave(slot: Slot, now: number): void {
    let next = Infinity
    for (let i = 0; i < slot.starts.length; i++) if (slot.starts[i] > now && slot.starts[i] < next) next = slot.starts[i]
    const stop = Math.max(now, next < Infinity ? next - 0.065 : slot.until - 0.07)
    slot.osc.frequency.cancelScheduledValues(stop); slot.vibrato.gain.cancelScheduledValues(stop)
    for (let k = 0; k < 3; k++) { slot.formants[k].frequency.cancelScheduledValues(stop); slot.levels[k].gain.cancelScheduledValues(stop) }
    slot.env.gain.cancelScheduledValues(stop); slot.env.gain.setTargetAtTime(0, stop, 0.08)
    slot.owner = -1; slot.busy = stop + 0.4; slot.until = 0; slot.starts.fill(-1)
  }

  /** Nobody to hear or nothing to sing: fade, stop scheduling, and unplug once silent. */
  private quiet(now: number): number {
    if (this.active) {
      this.active = false
      this.reset(now)
      for (let i = 0; i < this.slots.length; i++) this.slots[i].owner = -1
      this.voicesInUse = 0
      this.camp.gain.cancelScheduledValues(now); this.camp.gain.setTargetAtTime(0, now, 0.3)
      this.lastGain = 0; this.circleId = NaN
    }
    if (this.plug.connected) this.plug.step(0, now)
    return 0
  }

  /**
   * Once per rendered frame. `circles` is songStage.circles, `listener` the camera's world
   * position, `roomSeconds` the room's shared clock, `enabled` false in the lobby. Returns the
   * camp's gain (0 when silent).
   */
  update(circles: readonly SongCircle[], listener: { x: number; y: number; z: number }, enabled: boolean, now: number, roomSeconds: number, worldLevel = 1, transmission = 1, worldSize = 0): number {
    // A clock that is not a time (a context torn down mid-frame) is not something to schedule on.
    if (this.disposed || !(now >= 0) || !Number.isFinite(now)) return 0
    const volume = fin(songVolume.value, 0) * Math.min(2, fin(worldLevel, 0)) * Math.min(2, fin(transmission, 0))
    const lx = listener.x, ly = listener.y, lz = listener.z
    if (!enabled || !(volume > 0) || !circles.length || !Number.isFinite(roomSeconds) || !Number.isFinite(lx + ly + lz)) return this.quiet(now)
    const range = Math.max(1, fin(songRange.value, 320))
    let circle: SongCircle | undefined, best = range * range, bx = 0, bz = 0
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i]
      if (!c.burning || !c.singers.length) continue
      const x = worldSize > 0 ? nearestImage(c.fire.x, lx, worldSize) : c.fire.x
      const z = worldSize > 0 ? nearestImage(c.fire.z, lz, worldSize) : c.fire.z
      const dx = x - lx, dy = c.fire.y - ly, dz = z - lz, d2 = dx * dx + dy * dy + dz * dz
      if (!(d2 < best)) continue
      let seated = false
      for (let k = 0; k < c.singers.length; k++) if (c.singers[k].seated) { seated = true; break }
      if (!seated) continue
      circle = c; best = d2; bx = x; bz = z
    }
    if (!circle) return this.quiet(now)

    const tribe = tribeOf(circle.people ?? YETI, circle.tribeSeed)
    const song = roomSeconds + fin(circle.phase, 0)
    if (tribe !== this.tribe || circle.id !== this.circleId || !this.active) {
      if (tribe !== this.tribe) this.retune(tribe, now)
      this.reset(now)
      for (let i = 0; i < this.slots.length; i++) this.slots[i].owner = -1
      this.circleId = circle.id; this.active = true
    } else if (!(Math.abs(song - (this.lastSong + (now - this.lastNow))) <= JUMP)) this.reset(now)
    this.lastSong = song; this.lastNow = now

    const distance = Math.sqrt(best), open = songLevel(distance, range)
    const inside = 1 - distance / Math.max(1, fin(songCircle.value, 40))
    this.inCircle = inside > 0
    const gain = BASE * volume * open * nearTrim(distance, range) * unit(circle.level ?? 1)
    this.plug.step(gain, now)
    if (!(Math.abs(gain - this.lastGain) <= 1e-4)) { this.lastGain = gain; this.camp.gain.setTargetAtTime(gain, now, 0.3) }
    const cutoff = clampAudioHz(this.context, songCutoff(open), 20)
    if (!(Math.abs(cutoff - this.lastCutoff) <= 1)) { this.lastCutoff = cutoff; this.air.frequency.setTargetAtTime(cutoff, now, 0.3) }
    const fy = fin(circle.fire.y, ly) + 1
    if (!(Math.abs(bx - this.fx) <= 0.01 && Math.abs(fy - this.fy) <= 0.01 && Math.abs(bz - this.fz) <= 0.01)) {
      this.fx = bx; this.fy = fy; this.fz = bz
      const p = this.firePanner
      p.positionX.value = bx; p.positionY.value = fy; p.positionZ.value = bz
    }

    const singers = circle.singers
    for (let k = 0; k < this.slots.length; k++) {
      const slot = this.slots[k]
      if (slot.owner >= 0 && !singers[slot.owner]?.seated) this.leave(slot, now)
    }
    if (Number.isNaN(this.scheduledUntil)) this.scheduledUntil = song
    if (this.scheduledUntil >= song + LOOKAHEAD) return gain
    // Only now, a couple of times a second, is anything else decided or written.
    let seated = 0
    for (let i = 0; i < singers.length; i++) if (singers[i].seated) seated++
    const caller = callerOf(tribe, singers)
    this.assign(circle, caller, lx, ly, lz, worldSize, inside, now)
    const drone = DRONE * tribe.people.drone * fin(songDrone.value, 1) * (0.45 + 0.55 * Math.min(1, seated / 4))
    if (!(Math.abs(drone - this.lastDrone) <= 1e-4)) {
      this.lastDrone = drone
      this.droneLevel.gain.setTargetAtTime(drone, now, 0.8)
      this.breathDepth.gain.setTargetAtTime(drone * 0.3, now, 0.8)
    }
    const pulseLevel = tribe.people.pulse && seated >= 2 ? PULSE * tribe.people.pulse.instrument.level * fin(songPulse.value, 1) : 0
    for (let block = 0; block < 4 && this.scheduledUntil < song + LOOKAHEAD; block++) {
      const from = Math.max(this.scheduledUntil, song - 0.05), to = from + BLOCK
      const n = songNotes(tribe, from, to, this.notes)
      for (let i = 0; i < n; i++) {
        const note = this.notes[i], at = now + (note.time - song)
        if (note.part === PART_PULSE) { if (pulseLevel > 0) this.stroke(tribe, at, note.degree, pulseLevel, now, note.time); continue }
        for (let k = 0; k < this.slots.length; k++) {
          const slot = this.slots[k]
          if (slot.owner < 0 || !sings(note.part, slot.owner === caller, seated)) continue
          this.sing(tribe, slot, note, at, slot.owner === caller, seated < 2, now)
        }
      }
      this.scheduledUntil = to
    }
    return gain
  }

  /** Give voices to the caller and the nearest of the seated, up to the cap; free the rest. */
  private assign(circle: SongCircle, caller: number, lx: number, ly: number, lz: number, worldSize: number, inside: number, now: number): void {
    const singers = circle.singers, want = this.want
    const cap = Math.max(1, Math.min(POOL, Math.round(fin(songMaxVoices.value, 8))))
    let count = 0
    if (caller >= 0) want[count++] = caller
    let floor = -1
    while (count < cap) {
      // The nearest seated singer farther than the last one taken (ties by index).
      let next = -1, nextD = Infinity
      for (let i = 0; i < singers.length; i++) {
        const s = singers[i]
        if (!s.seated || i === caller) continue
        const d = this.distanceTo(s, lx, ly, lz, worldSize) + i * 1e-6
        if (d > floor && d < nextD) { nextD = d; next = i }
      }
      if (next < 0) break
      want[count++] = next; floor = nextD
    }
    for (let k = 0; k < this.slots.length; k++) {
      const slot = this.slots[k]
      if (slot.owner < 0) continue
      let kept = false
      for (let i = 0; i < count; i++) if (want[i] === slot.owner) { kept = true; want[i] = -1 - want[i]; break }
      if (!kept) { slot.owner = -1; slot.env.gain.cancelScheduledValues(now); slot.env.gain.setTargetAtTime(0, now, 0.08) }
    }
    for (let i = 0; i < count; i++) {
      if (want[i] < 0) continue
      for (let k = 0; k < this.slots.length; k++) if (this.slots[k].owner < 0 && this.slots[k].busy <= now) { this.slots[k].owner = want[i]; this.slots[k].px = NaN; break }
    }
    let used = 0
    for (let k = 0; k < this.slots.length; k++) {
      const slot = this.slots[k]
      if (slot.owner < 0) continue
      used++
      const s = singers[slot.owner]
      const x = worldSize > 0 ? nearestImage(fin(s.x, lx), lx, worldSize) : fin(s.x, lx)
      const z = worldSize > 0 ? nearestImage(fin(s.z, lz), lz, worldSize) : fin(s.z, lz)
      const y = fin(s.y, ly) + 1.5
      slot.size = unit(fin(s.size, 1))
      slot.near = nearGain(Math.sqrt((x - lx) ** 2 + (y - ly) ** 2 + (z - lz) ** 2), inside)
      if (!(Math.abs(x - slot.px) <= 0.01 && Math.abs(y - slot.py) <= 0.01 && Math.abs(z - slot.pz) <= 0.01)) {
        slot.px = x; slot.py = y; slot.pz = z
        const p = slot.panner
        p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z
      }
    }
    this.voicesInUse = used
  }

  private distanceTo(s: { x: number; y: number; z: number }, lx: number, ly: number, lz: number, worldSize: number): number {
    const x = worldSize > 0 ? nearestImage(fin(s.x, lx), lx, worldSize) : fin(s.x, lx)
    const z = worldSize > 0 ? nearestImage(fin(s.z, lz), lz, worldSize) : fin(s.z, lz)
    const dx = x - lx, dy = fin(s.y, ly) - ly, dz = z - lz
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  }

  /** One sung note on one voice: pitch, vowel, onset and envelope, as events on its own nodes. */
  private sing(tribe: Tribe, slot: Slot, note: SongNote, at: number, isCaller: boolean, alone: boolean, now: number): void {
    const people = tribe.people, tongue = people.tongue, ctx = this.context
    const sung = sungNote(tribe, slot.owner, slot.size, note, isCaller, this.sung)
    const t = at + sung.late
    if (!(t >= now + 0.01) || !(note.dur > 0)) return
    slot.starts[slot.booked++ & 15] = t; slot.until = Math.max(slot.until, t + note.dur)
    const hz = clampAudioHz(ctx, fin(sung.hz * 2 ** (sung.detune / 1200), 110), 20)
    const glide = Math.max(0.012, fin(people.glide, 0.035))
    slot.osc.frequency.setTargetAtTime(hz, Math.max(now, t - glide), glide / 2.5)

    const syllable = tribe.syllables[note.syl] ?? tribe.syllables[0]
    const vowel = tongue.vowels[alone ? tongue.hum : syllable[1]] ?? tongue.vowels[0]
    const onset = alone ? undefined : tongue.onsets[syllable[0]], kind = alone ? 'nasal' : onset?.kind ?? 'none'
    const from = onset?.f ?? (kind === 'nasal' && !alone ? (tongue.vowels[tongue.hum] ?? vowel).f : undefined)
    const tract = people.tract[0] + (people.tract[1] - people.tract[0]) * slot.size
    const top = ctx.sampleRate * 0.45
    for (let k = 0; k < 3; k++) {
      const target = Math.min(top, Math.max(60, fin(vowel.f[k] * tract, 500)))
      const f = slot.formants[k].frequency
      if (from) {
        // A hum through the nose is held, a tongue or lip opening is slower, a k lets go at once.
        f.setTargetAtTime(Math.min(top, Math.max(60, fin(from[k] * tract, 300))), Math.max(now, t - 0.02), 0.01)
        f.setTargetAtTime(target, t + (kind === 'nasal' ? 0.07 : kind === 'stop' ? 0.01 : 0.04), kind === 'stop' ? 0.018 : 0.035)
      } else if (k === 1 && (kind === 'glide-low' || kind === 'glide-high')) {
        f.setTargetAtTime(Math.min(top, Math.max(60, target * (kind === 'glide-low' ? 0.55 : 1.5))), Math.max(now, t - 0.02), 0.01)
        f.setTargetAtTime(target, t + 0.03, 0.04)
      } else f.setTargetAtTime(target, Math.max(now, t - 0.02), 0.02)
      if (k > 0) slot.levels[k].gain.setTargetAtTime(Math.max(0, fin(vowel.tilt[k - 1], 0.2)), t, 0.03)
    }
    const child = slot.size < people.childBelow
    const peak = VOICE * slot.near * (isCaller && note.part === PART_CALL ? 1.25 : 1) * (alone ? 0.55 : 1) * (child ? 0.8 : 1)
    const attack = kind === 'stop' ? 0.008 : kind === 'none' ? 0.02 : kind === 'breath' ? 0.04 : 0.045
    const env = slot.env.gain
    // The throat closes before a k, and nearly closes before a breath.
    if (kind === 'stop' || kind === 'breath') env.setTargetAtTime(kind === 'stop' ? 0 : peak * 0.12, Math.max(now, t - 0.06), 0.015)
    env.setTargetAtTime(peak, t, attack)
    // Inside a phrase the voice only dips between notes; the breath comes after the last.
    if (note.last) env.setTargetAtTime(0, t + Math.max(attack * 2, note.dur - 0.25), 0.11)
    else env.setTargetAtTime(peak * 0.5, t + Math.max(attack * 2, note.dur - 0.07), 0.03)
    // Vibrato grows into a held note, as a voice's does.
    const depth = fin(people.vibrato, 0)
    slot.vibrato.gain.setTargetAtTime(depth * 0.15, t, 0.03)
    if (note.dur > 0.5) slot.vibrato.gain.setTargetAtTime(depth, t + 0.3, 0.25)
    this.written++
  }

  /** One stroke: the partials jump to its pitch and ring down; the click is the blow. No two alike. */
  private readonly strikeScratch: StrikeShape = { level: 1, ring: 1, cents: 0, click: 1 }
  private stroke(tribe: Tribe, at: number, which: number, level: number, now: number, songTime: number): void {
    const pulse = tribe.people.pulse
    if (!pulse || !(at >= now + 0.005)) return
    const shape = strikeShape(tribe.seed, songTime, this.strikeScratch)
    const ctx = this.context, base = (which === 1 ? this.strikeLow : this.strikeHigh) * 2 ** (shape.cents / 1200)
    for (let i = 0; i < this.strike.length; i++) {
      this.strike[i].frequency.setValueAtTime(clampAudioHz(ctx, fin(base * (pulse.instrument.ratios[i] ?? i + 1), 400), 20), at)
    }
    const peak = level * (which === 1 ? 1 : 0.7) * shape.level
    this.strikeEnv.gain.setTargetAtTime(peak, at, 0.0015)
    this.strikeEnv.gain.setTargetAtTime(0, at + 0.008, Math.max(0.02, fin(pulse.instrument.ring, 0.9) * shape.ring / 6.9))
    if (this.clickEnv) {
      this.clickEnv.gain.setTargetAtTime(peak * 0.6 * shape.click, at, 0.001)
      this.clickEnv.gain.setTargetAtTime(0, at + 0.004, 0.012)
    }
    this.written++
  }

  /** Stop and release every node. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.plug.unplug()
    for (let i = 0; i < this.sources.length; i++) { try { this.sources[i].stop() } catch { /* never started */ } }
    for (let i = 0; i < this.nodes.length; i++) this.nodes[i].disconnect()
    this.nodes.length = 0
  }
}
