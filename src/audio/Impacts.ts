import { holdGain } from './holdGain'
import { clampAudioHz } from './nyquist'
import { impactBrightness, impactVolume, scrapeVolume } from './params'

/**
 * The sound of a vehicle running into something. Every impact is synthesised when it happens,
 * from a thud, some shaped noise and a few ringing tones; nothing is a recording.
 *
 * What it ran into decides the sound:
 *   vehicle  two light hulls meeting: a body thump, a broadband crack, both hulls ringing
 *            briefly at inharmonic modes, loose parts rattling (`vehicleClash`), and a
 *            scrape while they stay in contact and slide (`ScrapeVoice`)
 *   rock     a sharp crack, a low knock, then a few pebbles
 *   sand     a soft whump and a hiss of grains
 *   snow     a muffled crunch
 *   ice      a bright crack with a short glassy ring
 *   glass    obsidian: a chime of high partials and tinkling shards
 *   dust     the Moon: a dull, airless thump
 *   mud      a wet slap, a downward squelch and one bubble
 *   soil     meadow and turf: a plain earthy thud
 *
 * Strength (0 a touch, 1 a wreck) sets loudness, length and brightness together, the way a
 * harder blow does. `CrashWatcher` finds the blows the game does not already report: any
 * sudden loss of speed that is not a landing or a respawn.
 */

export const SURFACES = ['rock', 'sand', 'snow', 'ice', 'glass', 'dust', 'mud', 'soil'] as const
export type Surface = (typeof SURFACES)[number]
export type ImpactKind = Surface | 'vehicle'

export interface Impact {
  kind: ImpactKind
  /** 0 a touch to 1 a wreck. See `impactStrength`. */
  strength: number
  /** The vehicle making the sound ('buggy', 'jet', 'tank', ...). Sets how a hull rings. */
  hull?: string
  /** Any integer: two impacts with different seeds differ slightly in pitch and timing. */
  seed?: number
  /** Vehicle contacts: the kind of the other vehicle, which rings too. */
  other?: string
  /** Vehicle contacts: loudness multiplier, below 1 for the later contacts of a pile-up. */
  gain?: number
}

const unit = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))

/** Speed lost in the blow, in metres per second, as a strength from 0 to 1. Under 2 m/s is a nudge, 20 m/s is everything. */
export const impactStrength = (speedLost: number) => unit((speedLost - 2) / 18)

/** What the ground of each world is made of. Keyed by planet recipe id (src/world/planets.ts). */
const GROUND: Record<string, Surface> = {
  volcanic: 'rock', desert: 'sand', alpine: 'soil', archipelago: 'sand', ice: 'ice',
  obsidian: 'glass', badlands: 'rock', moon: 'dust', swamp: 'mud', ares: 'dust',
}
/**
 * The surface under a point. `snowAbove` is the height in metres where an alpine world turns
 * to snow, if the caller knows it. An unknown world is rock.
 */
export function surfaceOf(planetId: string, height = 0, snowAbove = Infinity): Surface {
  if (planetId === 'alpine' && height > snowAbove) return 'snow'
  return GROUND[planetId] ?? 'rock'
}

/**
 * How each hull answers a blow (vehicle contacts). `hz` is the lowest mode; `modes` are
 * [ratio to it, seconds to ring, level], deliberately not a harmonic series, which is what
 * makes a struck panel sound like a panel rather than a note. `mass` deepens and lengthens
 * the thump, `rattle` is how many loose parts tick after the blow, `hollow` a resonant cavity
 * boom, `crack` how bright the first instant is.
 */
interface Hull { hz: number; modes: readonly (readonly [number, number, number])[]; thump: number; mass: number; rattle: number; hollow: number; crack: number }
// The buggy: a tube frame with bolted composite panels. Short, dense, rattly.
const BUGGY: Hull = { hz: 330, modes: [[1, 0.16, 1], [1.53, 0.12, 0.8], [2.37, 0.09, 0.7], [3.11, 0.07, 0.55], [4.42, 0.05, 0.45], [5.93, 0.04, 0.35]], thump: 1, mass: 1, rattle: 1, hollow: 0.15, crack: 1 }
const HULLS: Record<string, Hull> = {
  buggy: BUGGY,
  'buggy-syn3h': BUGGY,
  'buggy-classic': { ...BUGGY, hz: 290 },
  // A thin stressed skin: higher, sparser modes that shimmer a little longer, less body.
  jet: { hz: 610, modes: [[1, 0.3, 1], [2.31, 0.22, 0.75], [3.73, 0.16, 0.6], [5.19, 0.11, 0.45], [6.88, 0.08, 0.3]], thump: 0.6, mass: 0.8, rattle: 0.25, hollow: 0.1, crack: 1.3 },
  // A shell over an air cushion: low, few modes and a hollow cavity boom.
  hovercraft: { hz: 150, modes: [[1, 0.22, 1], [1.38, 0.2, 0.8], [2.02, 0.12, 0.5], [2.91, 0.08, 0.3]], thump: 1.3, mass: 1.2, rattle: 0.3, hollow: 1, crack: 0.7 },
  // Heavy plate: lowest and longest.
  tank: { hz: 120, modes: [[1, 0.45, 1], [1.47, 0.35, 0.7], [2.09, 0.3, 0.6], [2.56, 0.22, 0.5], [3.71, 0.15, 0.4], [5.13, 0.1, 0.3]], thump: 1.5, mass: 2.2, rattle: 0.5, hollow: 0.3, crack: 0.9 },
}
const hullOf = (kind?: string): Hull => HULLS[kind ?? 'buggy'] ?? BUGGY

/**
 * Closing speed between two vehicles, in metres per second, as a strength from 0 to 1.
 * Unlike `impactStrength` there is no dead zone: half a metre per second is a quiet tap.
 */
export const contactStrength = (closing: number) => unit((closing - 0.4) / 16)
/**
 * The soft ceiling's curve, over inputs of -2 to 2 (fed at half level): straight up to 0.75,
 * then bending smoothly toward 0.97.
 */
const CEILING = (() => {
  const curve = new Float32Array(2049)
  for (let i = 0; i < curve.length; i++) {
    const u = (i / (curve.length - 1)) * 4 - 2, a = Math.abs(u)
    curve[i] = Math.sign(u) * (a < 0.75 ? a : 0.75 + 0.22 * Math.tanh((a - 0.75) / 0.22))
  }
  return curve
})()
/** Shared soft ceiling bus for vehicle impacts, connected only while a contact rings. */
export function createImpactCeiling(context: BaseAudioContext, output: AudioNode): { input: AudioNode; retain: () => void; release: () => void; dispose: () => void } {
  const into = context.createGain(), ceiling = context.createWaveShaper()
  into.gain.value = 0.5; ceiling.curve = CEILING; ceiling.oversample = '2x'
  into.connect(ceiling)
  let active = 0
  return {
    input: into,
    retain() { if (active++ === 0) ceiling.connect(output) },
    release() {
      if (active <= 0) return
      if (--active === 0) { try { ceiling.disconnect(output) } catch { /* already disconnected */ } }
    },
    dispose() { active = 0; into.disconnect(); ceiling.disconnect() },
  }
}
/** Below this closing speed two vehicles touching make no sound. */
export const CONTACT_FLOOR = 0.5

/**
 * Level of a vehicle contact of strength `s`: a nudge about 20 dB under a full crash, so the
 * range between a tap and a wreck is heard as one rather than as an on/off switch.
 */
export const contactLevel = (s: number) => 10 ** ((-22 + 22 * Math.sqrt(unit(s))) / 20)

const noises = new WeakMap<BaseAudioContext, AudioBuffer>()
/** One second of white noise per context, generated once. */
export function whiteNoise(context: BaseAudioContext): AudioBuffer {
  let buffer = noises.get(context)
  if (!buffer) {
    buffer = context.createBuffer(1, context.sampleRate, context.sampleRate)
    const data = buffer.getChannelData(0)
    let seed = 48271
    for (let i = 0; i < data.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; data[i] = seed / 2147483648 - 1 }
    noises.set(context, buffer)
  }
  return buffer
}

const EMPTY_TONE_OPTS: { to?: number; delay?: number; type?: OscillatorType } = {}
const EMPTY_BURST_OPTS: { delay?: number; sweep?: number } = {}
const ICE_MODES: readonly (readonly [number, number])[] = [[1, 0.55], [1.55, 0.4], [2.26, 0.3]]
const GLASS_FREQS: readonly number[] = [2300, 3650, 5100, 6900]

/**
 * Play one impact into `output`. A bounded one-shot: every node is stopped and disconnected
 * when it ends, and `onEnd` is called. The returned function ends it at once.
 */
export function synthImpact(context: BaseAudioContext, output: AudioNode, impact: Impact, onEnd: () => void = () => {}, options?: { sharedCeiling?: boolean; level?: number }): () => void {
  const now = context.currentTime, s = unit(impact.strength), level = (0.22 + 0.78 * s) * (options?.level ?? 1)
  const nodes: AudioNode[] = [], sources: AudioScheduledSourceNode[] = []
  let seed = (impact.seed ?? 1) * 2654435761 >>> 0, end = now, lastSource: AudioScheduledSourceNode | undefined
  /** Remember which source stops last: when it ends, the whole impact has. */
  const until = (time: number, source: AudioScheduledSourceNode) => { if (time >= end) { end = time; lastSource = source } }
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
  const master = context.createGain(); master.gain.value = level; nodes.push(master)
  /** Where the voices go: the master, or for a vehicle a lowpass in front of it that opens with strength. */
  let bus: AudioNode = master
  const noiseBuf = whiteNoise(context)

  /** A sine (or other wave) that starts at `hz`, optionally glides to `to`, and dies away over `decay` seconds. */
  const tone = (hz: number, peak: number, decay: number, o: { to?: number; delay?: number; type?: OscillatorType } = EMPTY_TONE_OPTS) => {
    const at = now + (o.delay ?? 0), osc = context.createOscillator(), gain = context.createGain()
    osc.type = o.type ?? 'sine'; osc.frequency.setValueAtTime(clampAudioHz(context, hz, 1), at)
    if (o.to) osc.frequency.exponentialRampToValueAtTime(clampAudioHz(context, o.to, 1), at + decay)
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(Math.max(1e-4, peak), at + 0.002); gain.gain.exponentialRampToValueAtTime(0.0001, at + decay)
    osc.connect(gain).connect(bus); osc.start(at); osc.stop(at + decay + 0.02)
    nodes.push(osc, gain); sources.push(osc); until(at + decay + 0.02, osc)
  }
  /** Noise through one filter with its own envelope. `sweep` moves the filter to that frequency as it decays. */
  const burst = (type: BiquadFilterType, hz: number, q: number, peak: number, attack: number, decay: number, o: { delay?: number; sweep?: number } = EMPTY_BURST_OPTS) => {
    const at = now + (o.delay ?? 0), source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain()
    source.buffer = noiseBuf; source.loop = true
    filter.type = type; filter.Q.value = q; filter.frequency.setValueAtTime(clampAudioHz(context, hz, 1), at)
    if (o.sweep) filter.frequency.exponentialRampToValueAtTime(clampAudioHz(context, o.sweep, 1), at + attack + decay)
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(Math.max(1e-4, peak), at + attack); gain.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay)
    source.connect(filter).connect(gain).connect(bus); source.start(at, random()); source.stop(at + attack + decay + 0.02)
    nodes.push(source, filter, gain); sources.push(source); until(at + attack + decay + 0.02, source)
  }
  // A harder blow is longer as well as louder.
  const long = 0.6 + 0.8 * s, tune = 0.94 + 0.12 * random()
  let directOut = true

  switch (impact.kind) {
    case 'vehicle': {
      master.gain.value = contactLevel(s) * impactVolume.value * unit(impact.gain ?? 1)
      const shade = context.createBiquadFilter(); nodes.push(shade)
      shade.type = 'lowpass'; shade.Q.value = 0.5
      shade.frequency.value = clampAudioHz(context, Math.min(18000, (2000 + 12000 * s ** 1.3) * impactBrightness.value), 1)
      shade.connect(master); bus = shade
      if (!options?.sharedCeiling) {
        // Standalone callers without a shared bus get a local soft ceiling.
        const into = context.createGain(), ceiling = context.createWaveShaper(); nodes.push(into, ceiling)
        into.gain.value = 0.5; ceiling.curve = CEILING; ceiling.oversample = '2x'
        master.connect(into).connect(ceiling).connect(output)
        directOut = false
      }
      vehicleClash(s, hullOf(impact.hull), impact.other ? hullOf(impact.other) : undefined, { tone, burst, random })
      break
    }
    case 'rock':
      tone(80, 0.35, 0.2 * long, { to: 40 })
      // The crack is the point of rock: two hard, bright knocks a few milliseconds apart.
      burst('bandpass', 1900 * tune, 1.2, 0.75, 0.001, 0.07)
      burst('bandpass', 950 * tune, 1.5, 0.5, 0.001, 0.09, { delay: 0.012 })
      burst('lowpass', 300, 0.7, 0.35, 0.002, 0.2 * long)
      for (let i = 0; i < 2 + Math.round(3 * s); i++) burst('bandpass', 2400 + random() * 1800, 3, 0.16, 0.001, 0.03, { delay: 0.07 + random() * 0.3 })
      break
    case 'sand':
      tone(70, 0.4, 0.25 * long, { to: 38 })
      burst('lowpass', 480, 0.7, 0.6, 0.012, 0.35 * long)
      burst('bandpass', 1800, 0.5, 0.06, 0.03, 0.5 * long)
      break
    case 'snow':
      tone(65, 0.35, 0.2 * long, { to: 40 })
      burst('bandpass', 900 * tune, 0.8, 0.5, 0.006, 0.26 * long)
      // The crunch: grains of noise packed close together.
      for (let i = 0; i < 8; i++) burst('bandpass', 1300 + random() * 500, 2, 0.18, 0.002, 0.035, { delay: 0.008 + i * 0.028 + random() * 0.012 })
      break
    case 'ice':
      tone(85, 0.3, 0.16 * long, { to: 50 })
      burst('bandpass', 3800 * tune, 2, 0.5, 0.001, 0.04)
      for (let i = 0; i < ICE_MODES.length; i++) tone(1900 * ICE_MODES[i][0] * tune, 0.11, ICE_MODES[i][1] * long)
      break
    case 'glass':
      tone(90, 0.25, 0.1 * long, { to: 55 })
      burst('highpass', 5000, 0.7, 0.3, 0.001, 0.03)
      for (let i = 0; i < GLASS_FREQS.length; i++) tone(GLASS_FREQS[i] * tune * (1 + (random() - 0.5) * 0.06), 0.09, (0.25 + random() * 0.25) * long)
      // Shards, falling after.
      for (let i = 0; i < 2 + Math.round(4 * s); i++) tone(3000 + random() * 5000, 0.05, 0.06 + random() * 0.08, { delay: 0.06 + random() * 0.4 })
      break
    case 'dust':
      tone(58, 0.6, 0.4 * long, { to: 30 })
      burst('lowpass', 160, 0.7, 0.5, 0.01, 0.45 * long)
      break
    case 'mud':
      tone(75, 0.4, 0.22 * long, { to: 38 })
      burst('lowpass', 600, 0.7, 0.5, 0.008, 0.28 * long)
      burst('bandpass', 700, 4, 0.45, 0.01, 0.4 * long, { sweep: 160 })
      tone(180, 0.14, 0.09, { to: 420, delay: 0.2 + random() * 0.08 })
      break
    case 'soil':
      tone(75, 0.5, 0.26 * long, { to: 38 })
      burst('lowpass', 380, 0.7, 0.55, 0.006, 0.3 * long)
      burst('bandpass', 2200, 0.7, 0.08, 0.004, 0.09)
      break
  }
  if (directOut) master.connect(output)

  let ended = false
  const clean = () => { if (ended) return; ended = true; for (let i = 0; i < nodes.length; i++) nodes[i].disconnect(); onEnd() }
  if (lastSource) lastSource.onended = clean
  return () => { for (let i = 0; i < sources.length; i++) { try { sources[i].stop() } catch { /* already stopped */ } } clean() }
}

type Tone = (hz: number, peak: number, decay: number, o?: { to?: number; delay?: number; type?: OscillatorType }) => void
type Burst = (type: BiquadFilterType, hz: number, q: number, peak: number, attack: number, decay: number, o?: { delay?: number; sweep?: number }) => void

/**
 * Two light vehicles running into each other (issue #90). It replaced a bell: a falling sine
 * under up to six pure partials of one plate ringing for over a second, the same every time,
 * so a bump sounded like a struck gong, and anything under 2 m/s made no sound at all. A real
 * hull-on-hull blow is mostly its first few milliseconds: a broadband crack, a thump of the
 * bodies, then the panels ring briefly and loose parts tick. All of it scales with `s`: a
 * nudge is a dull, short knock with two modes; a crash is bright, deep, long and rattles.
 * Both hulls ring, each tuned and detuned afresh per contact.
 */
function vehicleClash(s: number, mine: Hull, theirs: Hull | undefined, { tone, burst, random }: { tone: Tone; burst: Burst; random: () => number }): void {
  const other = theirs ?? mine, heft = Math.sqrt((mine.mass + other.mass) / 2)
  // The thump: the two bodies meeting. Lower and longer for heavier vehicles and harder blows.
  const thump = (mine.thump + other.thump) / 2
  // Mostly noise in a low band, so it reads as a body and not a note, with a short falling sine
  // under it for weight. Kept above 100 Hz enough that a phone's speaker still carries it.
  const low = (150 - 50 * s) / heft * (0.94 + 0.12 * random())
  tone(low, 0.32 * thump, (0.05 + 0.13 * s) * heft, { to: low * 0.5 })
  burst('bandpass', (170 + 150 * s) / heft, 0.9, 1.6 * thump, 0.002, (0.04 + 0.1 * s) * heft)
  // The crack: the instant of contact, broadband. A click of nearly white noise, a band that
  // is bright for a crash and dull for a nudge, and the mid crunch of composite giving.
  const crack = (mine.crack + other.crack) / 2
  burst('highpass', 150, 0.5, (0.15 + 0.3 * s) * crack, 0.0005, 0.005 + 0.006 * s)
  burst('bandpass', (900 + 2600 * s) * (0.85 + 0.3 * random()), 0.7, (0.3 + 0.5 * s) * crack, 0.0008, 0.015 + 0.04 * s)
  burst('bandpass', 1000 * (0.8 + 0.4 * random()), 1.2, (1 + 2.4 * s) * crack, 0.003, 0.05 + 0.1 * s, { sweep: 650 })
  // A hard blow buckles two panels a few milliseconds apart: a second, crunchier crack.
  if (s > 0.35) burst('bandpass', 1600 + 2200 * random(), 1.2, 0.6 * s * crack, 0.001, 0.02 + 0.03 * s, { delay: 0.006 + 0.012 * random() })
  // The ring: each hull's modes, detuned a little afresh each time. A nudge excites only the
  // lowest two; a crash the whole panel. Short: a panel rings, it does not toll.
  const ring = (hull: Hull, level: number) => {
    const tune = 0.95 + 0.1 * random(), count = Math.min(hull.modes.length, 2 + Math.round((hull.modes.length - 2) * s))
    for (let i = 0; i < count; i++) {
      const [ratio, decay, gain] = hull.modes[i]
      tone(hull.hz * ratio * tune * (1 + (random() - 0.5) * 0.035), 0.1 * level * gain * (0.65 + 0.35 * random()), decay * (0.45 + 0.75 * s), { delay: 0.001 + 0.004 * random() })
    }
    // A cavity: noise through a narrow band near the shell's low mode, a hollow boom.
    if (hull.hollow > 0.2) burst('bandpass', hull.hz * tune * 1.6, 7, 2 * hull.hollow * level, 0.004, 0.08 + 0.18 * s, { sweep: hull.hz * tune * 1.2 })
  }
  ring(mine, 1)
  if (theirs) ring(theirs, 0.7)
  // Loose parts: short bright ticks scattered after the blow, more for a buggy and a hard hit.
  const rattle = mine.rattle + (theirs?.rattle ?? 0) * 0.6
  if (s > 0.12) for (let i = 0, n = Math.round(rattle * (1 + 6 * s)); i < n; i++) {
    burst('bandpass', 2200 + random() * 4200, 5, (0.1 + 0.25 * s) * (0.5 + random()), 0.0008, 0.012 + 0.02 * random(), { delay: 0.025 + random() * (0.1 + 0.25 * s) })
  }
}

/**
 * Keeps a pile-up from machine-gunning. A pair that touched in the last `pair` seconds stays
 * quiet unless the new blow is much harder; within `window` seconds of other contacts each
 * new one is quieter, and past `most` of them it is dropped.
 */
export class ContactLimiter {
  private readonly last = new Map<unknown, { time: number; strength: number }>()
  private recent: number[] = []
  constructor(private readonly pair = 0.15, private readonly window = 0.3, private readonly most = 4) {}
  /** The level to play a contact at, 0 to drop it. */
  admit(key: unknown, strength: number, time: number): number {
    const before = this.last.get(key)
    if (before && time - before.time < this.pair && strength < before.strength * 1.6 + 0.05) return 0
    const recent = this.recent, win = this.window
    let write = 0
    for (let i = 0; i < recent.length; i++) {
      if (time - recent[i] < win) recent[write++] = recent[i]
    }
    recent.length = write
    if (write >= this.most) return 0
    const level = 1 / (1 + 0.45 * write)
    recent.push(time)
    if (before) { before.time = time; before.strength = strength }
    else this.last.set(key, { time, strength })
    if (this.last.size > 64) for (const [k, v] of this.last) if (time - v.time > 1) this.last.delete(k)
    return level
  }
  reset(): void { this.last.clear(); this.recent.length = 0 }
}

/**
 * Two vehicles held against each other and sliding: a grinding scrape. Noise in a band that
 * rises with the sliding speed, a grittier high band whose loudness is shaken by slow random
 * noise (stick and slip), a faint ring at one of the hull's modes, and a low rumble of the
 * bodies. Call `update` every physics step the contact lasts; `release` fades it out, and it
 * cleans itself up when silent.
 */
export class ScrapeVoice {
  private readonly nodes: AudioNode[] = []
  private readonly sources: AudioBufferSourceNode[] = []
  private readonly out: GainNode
  private readonly band: BiquadFilterNode
  private readonly grit: BiquadFilterNode
  private ended = false
  private released = false
  private lastLevel = NaN
  private lastBand = NaN
  private lastGrit = NaN
  constructor(private readonly context: BaseAudioContext, output: AudioNode, hull?: string, seed = 1, private readonly onEnd: () => void = () => {}) {
    const keep = <T extends AudioNode>(node: T): T => { this.nodes.push(node); return node }
    const noiseBuf = whiteNoise(context)
    const noise = (offset: number) => { const n = keep(context.createBufferSource()); n.buffer = noiseBuf; n.loop = true; n.start(context.currentTime, offset); this.sources.push(n); return n }
    const filter = (type: BiquadFilterType, hz: number, q: number) => { const f = keep(context.createBiquadFilter()); f.type = type; f.frequency.value = clampAudioHz(context, hz, 1); f.Q.value = q; return f }
    const gain = (value: number) => { const g = keep(context.createGain()); g.gain.value = value; return g }
    const h = hullOf(hull), r = ((seed * 2654435761) >>> 0) / 4294967296
    this.out = gain(0); this.out.connect(output)
    const a = noise(r * 0.5), b = noise(0.5 + r * 0.4), wobble = noise((r * 7) % 1)
    this.band = filter('bandpass', 700, 1.1); a.connect(this.band).connect(gain(0.9)).connect(this.out)
    a.connect(filter('lowpass', 160, 0.7)).connect(gain(0.7)).connect(this.out)
    // Grit: a high band whose gain is driven by noise slowed to tens of hertz, so it chatters.
    this.grit = filter('bandpass', 2600, 2.5)
    const chatter = gain(0); b.connect(this.grit).connect(chatter).connect(this.out)
    wobble.connect(filter('lowpass', 28, 0.7)).connect(gain(22)).connect(chatter.gain)
    // A faint metallic edge at one of the hull's modes, so it is a panel scraping, not a hiss.
    b.connect(filter('bandpass', h.hz * h.modes[Math.min(2, h.modes.length - 1)][0] * 2, 14)).connect(gain(0.6)).connect(this.out)
  }
  /** `slide` is the sliding speed in m/s, `press` 0 to 1 how hard they are pushed together. */
  update(slide: number, press = 0.5): void {
    if (this.released) return
    const t = this.context.currentTime, v = Number.isFinite(slide) ? Math.max(0, slide) : 0
    const level = unit((v - 0.4) / 9) ** 0.7 * 0.3 * (0.55 + 0.45 * unit(press)) * scrapeVolume.value
    const bandFreq = clampAudioHz(this.context, Math.min(3500, 420 + 140 * v) * impactBrightness.value, 1)
    const gritFreq = clampAudioHz(this.context, Math.min(6000, 1400 + 200 * v), 1)
    if (level !== this.lastLevel) { this.lastLevel = level; this.out.gain.setTargetAtTime(level, t, 0.03) }
    if (bandFreq !== this.lastBand) { this.lastBand = bandFreq; this.band.frequency.setTargetAtTime(bandFreq, t, 0.05) }
    if (gritFreq !== this.lastGrit) { this.lastGrit = gritFreq; this.grit.frequency.setTargetAtTime(gritFreq, t, 0.05) }
  }
  /** Fade out, then clean up. */
  release(): void {
    if (this.released) return
    this.released = true
    const t = this.context.currentTime
    holdGain(this.out.gain, t); this.out.gain.setTargetAtTime(0, t, 0.05)
    this.sources[this.sources.length - 1].onended = () => this.clean()
    for (const source of this.sources) source.stop(t + 0.35)
  }
  /** Silence at once. */
  stop(): void {
    this.released = true
    for (const source of this.sources) { try { source.stop() } catch { /* already stopped */ } }
    this.clean()
  }
  private clean(): void { if (this.ended) return; this.ended = true; for (const node of this.nodes) node.disconnect(); this.onEnd() }
}

/**
 * Finds crashes from a vehicle's motion alone. Feed it the position and velocity once per
 * physics step; it returns the speed lost when that step was a blow, otherwise 0.
 *
 * A blow is a change of velocity too large for an engine, a brake or gravity to make in one
 * step. A jump in position means a respawn or a wrap of the world, not a crash. Blows closer
 * together than `gap` seconds are one event, and `suppress` lets the caller say another
 * system has already made a sound for this one (a vehicle against a vehicle).
 *
 * It counts its own time from the physics steps. The audio clock will not do: muting stops it,
 * and the blows are still felt on a phone (#851).
 */
export class CrashWatcher {
  private hasLast = false
  private lx = 0
  private ly = 0
  private lz = 0
  private lvx = 0
  private lvy = 0
  private lvz = 0
  private clock = 0
  private quietUntil = -Infinity
  /** Whether the last blow took speed off, as running into something does, rather than put it on, as a hop or a flip does. */
  slowed = false
  private readonly thresholdSq: number
  constructor(private readonly threshold = 3.5, private readonly gap = 0.18) {
    this.thresholdSq = threshold * threshold
  }
  suppress(): void { this.quietUntil = Math.max(this.quietUntil, this.clock + this.gap) }
  reset(): void { this.hasLast = false }
  /** `dt` is the seconds since the last step. */
  step(p: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }, dt: number): number {
    const time = this.clock += dt
    const had = this.hasLast
    const px = this.lx, py = this.ly, pz = this.lz
    const vx = this.lvx, vy = this.lvy, vz = this.lvz
    this.hasLast = true
    this.lx = p.x; this.ly = p.y; this.lz = p.z
    this.lvx = v.x; this.lvy = v.y; this.lvz = v.z
    if (!had || time < this.quietUntil) return 0
    const dx = p.x - px, dy = p.y - py, dz = p.z - pz
    if (dx * dx + dy * dy + dz * dz > 36) return 0
    const dvx = v.x - vx, dvy = v.y - vy, dvz = v.z - vz
    const lostSq = dvx * dvx + dvy * dvy + dvz * dvz
    if (!(lostSq >= this.thresholdSq) || !Number.isFinite(lostSq)) return 0
    const lost = Math.sqrt(lostSq)
    if (lost < this.threshold) return 0
    this.quietUntil = time + this.gap
    this.slowed = v.x * v.x + v.y * v.y + v.z * v.z < vx * vx + vy * vy + vz * vz
    return lost
  }
}
