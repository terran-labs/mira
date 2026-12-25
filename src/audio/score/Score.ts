/**
 * Map of the score (16 November 2026):
 *  - Layers. Held: pads, drone, men's choir, wind in the void. Notes: a picked chord, the
 *    sequencer, bass, low drums, strings, bell, telemetry beeps, and the theremin lead (the
 *    `lead` in Composer.ts, the `leadBus` in ScoreSynth.ts). Late in the arc: brass, organ,
 *    high choir, halo, shimmer, riser and the endless rise.
 *  - What brings them in. Intensity (speed, throttle, combat heat) brings the sequencer at
 *    0.1, bass and drums from 0.28, a full chase at 0.8. The arc (theme, still, build, climb,
 *    release, afterglow, eight bars each, about 28 s at lobby tempo) brings the strings, the
 *    lead and the release's brass, organ and choir. Lift brings the choir; lava and combat
 *    darken the mode; the match brings triumph.
 *  - The build (arc.ts). Growth rises from 0 over `audio.buildTime` (300 s) of play. It caps
 *    intensity, so layers arrive over minutes, and opens the arc: build at 0.35, the theme at
 *    0.55 (and only when the lead is present enough), climb and release at 0.8. Until then the
 *    arc stays in its still section. Before: the score opened on a release and pressing Play
 *    surged into another, so the full mix arrived within 5 s.
 *  - The lead. Its presence follows the world's hour: a quarter by day, full at night, eased
 *    across dusk and dawn; at most half its former level, further back in the hall, with
 *    rests between phrases. By day it waits for the climb.
 *  - The lobby. Growth 0, intensity 0.06: pads, drone and slow glass tones, no lead, no climb.
 *    Before: intensity 0.2 and the whole arc, with the lead sounding over half the time.
 *
 * The conductor of the adaptive score. It turns raw game state into a smoothed mood, asks
 * the composer for the next sixteenths and schedules them on the synthesiser a fraction of
 * a second ahead of the audio clock.
 *
 * What feeds the mood:
 *  - speed and throttle      raise intensity quickly and let it fall slowly
 *  - combat                  shots and hits nearby add heat, which decays over seconds
 *  - altitude and clearance  raise lift: choir, brighter filters, a higher arpeggio
 *  - lava proximity          darkens the harmony toward phrygian
 *  - submersion              is exposed as `depth` for the master lowpass
 *  - the match               holding the hill is triumph, a contested hill is tension
 */
import { defineParam, params, type LobbySettingsGroup, type Param, type ParamValue } from '../../../shared/params'
import type { RecipeId } from '../../../shared/recipes'
import { Composer, levels, midiHz, seeded, unit, type Mood, type Role, type WorldPhrase } from './Composer'
import { ScoreSynth, type Arc, type LobbyMix } from './ScoreSynth'
import { deviceClassSync } from '../../core/device'
import { OPENS, Travel, intensityCeiling, leadPresence, roleOpen, worldHour } from './arc'
import { leadDaylight, leadLobby, leadVolume, masterVolume, musicMuted, musicVolume, muted, scoreBuildTime } from '../params'
import { AUDIO_VARIATION_STORAGE_KEY, getSoundscapeVariation, readSavedVariations, type SoundscapeProfile } from './soundscapes'
import { worldThemeFor } from './WorldThemes'

const tune = (id: string, label: string, value: number, min: number, max: number, step = 0.01, lobbyGroup?: LobbySettingsGroup) => defineParam({ id: `audio.score.${id}`, label, lobbyGroup, group: 'Adaptive score', scope: 'client', default: value, min, max, step })
/** How strongly play drives the score. 0 keeps it ambient, 2 makes a slow roll feel like a chase. */
export const scoreEnergy = tune('energy', 'Score intensity', 1, 0, 2)
export const scoreTempo = tune('tempo', 'Tempo scale', 1, 0.6, 1.4)
export const scoreReverb = tune('reverb', 'Hall size', 0.9, 0, 1.5)
/**
 * The lobby's mix: open, warm solar radiance by default (Solar Drift) rather than dark cavern resonance.
 * Each slider scales relative to its designed default across the four lobby variations.
 */
export const LOBBY_GLASS_DEFAULT = 0.9
export const LOBBY_SHIMMER_DEFAULT = 0.25
export const LOBBY_HALL_DEFAULT = 1.05
export const LOBBY_PAD_DEFAULT = 0.85

export const lobbyStyle = tune('lobbyStyle', 'Lobby music variation (0..3)', 0, 0, 3, 1, 'Lobby music')
export const lobbyGlass = tune('lobbyGlass', 'Lobby: glass tones', LOBBY_GLASS_DEFAULT, 0, 2, 0.01, 'Lobby music')
export const lobbyShimmer = tune('lobbyShimmer', 'Lobby: high shimmer', LOBBY_SHIMMER_DEFAULT, 0, 1, 0.01, 'Lobby music')
export const lobbyHall = tune('lobbyHall', 'Lobby: hall send (times the hall size)', LOBBY_HALL_DEFAULT, 0.5, 2, 0.01, 'Lobby music')
export const lobbyPad = tune('lobbyPad', 'Lobby: pads and drone', LOBBY_PAD_DEFAULT, 0, 1.5, 0.01, 'Lobby music')
/** The plucked string, the bell and the telemetry beeps in the lobby: 0 since 17 November 2026. */
export const lobbyPluck = tune('lobbyPluck', 'Lobby: plucked string, bell and beeps (the old lobby)', 0, 0, 1, 0.01, 'Lobby music')
/** Enable per-biome soundscape variations in play (preview on in beta). */
export const biomeSoundscapes = defineParam({ id: 'audio.score.biomeSoundscapes', label: 'Biome soundscapes (preview)', group: 'Adaptive score', scope: 'client', default: true })
export const biomeVariation = tune('biomeVariation', 'World music variation (0..3)', 0, 0, 3, 1)
/**
 * The cheaper instrument set, for phones. The quality system may set it; the score also sets
 * it itself when the browser reports the audio thread falling behind.
 */
export const scoreLite = defineParam({ id: 'audio.score.lite', label: 'Lighter score (for phones)', group: 'Adaptive score', scope: 'client', default: deviceClassSync() !== 'desktop' })
/**
 * The feedback-delay-network hall (hall.worklet.js) in place of the 5.5 s convolution. The
 * lighter tier always uses it. On by default for phones and tablets since 7 December 2026: every
 * instrument stays, and offline at 48 kHz on a desktop the full score goes from 96 to 60 ms of
 * render per audio second (38 per cent less; the lighter tier is 46). The convolver's FFTs are
 * slower still on Android. Desktops keep the convolution.
 */
export const scoreNetworkHall = defineParam({ id: 'audio.score.networkHall', label: 'Algorithmic hall (cheaper)', group: 'Adaptive score', scope: 'client', default: deviceClassSync() !== 'desktop' })
const option = (id: string, label: string) => defineParam({ id: `audio.score.${id}`, label, group: 'Adaptive score', scope: 'client', default: true })
/** Tag beams near you become notes: each lands on the next sixteenth, pitched from the chord, climbing as they come. */
export const scoreTagNotes = option('tagNotes', 'Plasma Tag plays notes')
/** Nearby vehicles each carry part of the arrangement, heard from their side. Alone you hear only your own line. */
export const scoreConvoy = option('convoy', 'Convoy harmony')
/** The sequencer and plucked strings trace the skyline ahead of your vehicle. */
export const scoreTerrain = option('terrain', 'Terrain as melody')
/** Whistlers and dawn chorus at altitude, and a telemetry beep bent by whatever is closing on you. */
export const scoreWeather = option('weather', 'Space weather')
/** 0 follows the world seed, so each world has its own key and themes. */
export const scoreSeed = tune('seed', 'Theme seed (0 = world)', 0, 0, 999999, 1)

export interface ScoreInput {
  /** True in play, false in the lobby, where the score stays ambient. */
  playing: boolean
  /** Metres per second. */
  speed: number
  throttle: number
  airborne: boolean
  /** Metres above the ground under the vehicle. */
  clearance: number
  /** Metres above the world's zero height. */
  altitude: number
  /** Metres below a liquid surface; zero or less when dry. */
  submerged: number
  /** 0..1 nearness of lava. */
  lava: number
  /**
   * Nearby vehicles, nearest first, for convoy harmony: metres away, where they sit from
   * left (-1) to right (1) of the listener, and optionally how fast they are closing in m/s.
   */
  convoy?: readonly { distance: number; pan: number; closing?: number }[]
  /** Sixteen ground heights in metres along the way ahead, nearest first, for terrain as melody. */
  relief?: readonly number[]
  /** Strength of the game's wind at the listener, 0 calm to 1 gale. The score quietens its own wind layer under it, and space weather comes more often in a gust. */
  air?: number
  wind?: number
  /** Active biome recipe id in play, used to select per-biome soundscapes when enabled. */
  biome?: RecipeId
  /** Explicit soundscape profile override (used by the Solar Audio Lab). */
  profile?: SoundscapeProfile | null
  /** Optional local hour (0..24) override for lab auditioning. */
  hourOverride?: number
  /** Optional build arc growth (0..1) override for lab auditioning. */
  growthOverride?: number
  /** Optional sustained travel (0..1) override for world score auditioning. */
  travelOverride?: number
  /** Optional filter warmth (0..1) override for lab auditioning. */
  warmthOverride?: number
  /** Optional shimmer level (0..1) override for lab auditioning. */
  shimmerOverride?: number
}
export interface MatchMood { holding: boolean; contested: boolean; /** 0..1 share of the winning score. */ progress: number }

/**
 * Seconds of music scheduled ahead of the audio clock. Notes are scheduled from the frame
 * loop, so a main-thread stall longer than this drops the notes inside it. 0.35 s rides out
 * the usual hitches (a shader compile, a terrain rebuild step) and the mood still answers
 * within a beat.
 */
const LOOKAHEAD = 0.35
/**
 * The lobby's intensity: below the sequencer, so the lobby is pads, drone and glass tones.
 * It was 0.2 (sequencer moving) until 16 November 2026, when the owner asked for a calmer lobby.
 */
const LOBBY_INTENSITY = 0.06
/** Seconds for the lead's presence to follow the hour and the lobby: dusk eases it in, it never switches. */
const PRESENCE_TAU = 8
/** Seconds between surges the game may trigger. A release that comes too often stops meaning anything. */
const SURGE_COOLDOWN = 40
const WEATHER_FLIGHT_SECONDS = 3
const WEATHER_FLIGHT_COOLDOWN = 60
const DOPPLER_SCALE = 3 / 340
/** Move `value` toward `target` with a time constant in seconds. */
const follow = (value: number, target: number, tau: number, dt: number) => {
  if (dt <= 0 || value === target) return value
  const next = value + (target - value) * (1 - Math.exp(-dt / tau))
  return Math.abs(next - target) < 1e-6 ? target : next
}

/** Whether the score stepped itself down to the lighter tier this session (kept across audio graph rebuilds). */
let steppedDown = false

/** One line for Copy diagnostics: the music tier in use, whether the step-down fired, the underrun count. */
export function scoreReportLine(score: Score | undefined): string {
  if (!score) return 'Music: not started'
  const tier = score.synth.lite ? 'lighter' : 'full'
  const why = score.liteReason
  const underruns = score.underruns === null ? 'underruns not reported' : `${score.underruns} underrun events`
  const title = score.worldTitle
  return `Music: ${tier} score${why}; ${underruns}${title ? `; playing "${title}"` : ''}`
}

export class Score {
  /** The instruments. Replaced when the lighter tier is switched on or off, so read it afresh each time. */
  synth: ScoreSynth
  private strain = 0
  private nextPoll = 0
  private underrunEvents = -1
  /** Underrun events the browser reported on this context at the last poll, or null where it reports none. */
  underruns: number | null = null
  /** The smoothed mood the music is following, for the lab and for tests. */
  readonly mood: Mood & { depth: number; heat: number; energy: number } = { intensity: 0, lift: 0, darkness: 0.3, triumph: 0, depth: 0, heat: 0, energy: 0 }
  private composer: Composer
  private seed: number
  private nextTime = 0
  private readonly phraseTimes?: { time: number; phrase: WorldPhrase | null }[]
  private queuedPhrase: WorldPhrase | null = null
  private audiblePhrase: WorldPhrase | null = null
  private last = 0
  private bpm = 88
  private active = false
  private match: MatchMood = { holding: false, contested: false, progress: 0 }
  private tension = 0
  private release = 0
  private airTime = 0
  private convoy: { distance: number; pan: number; closing: number }[] = []
  private convoyAt = -Infinity
  private relief: number[] | null = null
  private reliefAt = -Infinity
  private wasPlaying = false
  private opened = false
  private readonly tags: number[] = []
  private tagHead = 0
  private tagIndex = 0
  private lastTag = -Infinity
  private nextWeather = 0
  private readonly chance = seeded(8675309)
  private readonly flightWeatherChance = seeded(26413)
  private nextFlightWeather = 0
  // A fresh score may start mid-flight after the player turns music back on.
  private flightWeatherSpent = true
  private lastCue = -Infinity
  /** 0..1, how far the piece has built since play began (arc.ts). 0 in the lobby. */
  growth = 0
  /** 0..1, how far forward the theremin lead may come now, smoothed. */
  presence = 0
  private travelPresence = 0
  private lobby = true
  private activeProfile: SoundscapeProfile | null = null
  private readonly travel = new Travel()
  private variationRecord: string | null = null
  private savedVariations: ReturnType<typeof readSavedVariations> = {}
  private readonly arcScratch: Arc = { tension: 0, release: 0 }
  private lobbyScratch?: LobbyMix
  private readonly synthConvoy: { level: number; pan: number }[] = []
  private readonly reliefScratch: number[] = []
  private convoyDirty = true
  private reliefDirty = true
  private lastContourOn = false
  private offCapacity?: () => void
  private offState?: () => void
  private readonly retiring = new Set<{ synth: ScoreSynth; timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly context: BaseAudioContext, private readonly output: AudioNode, seed: number,
    /** Live, per-instance registry values for Forge. Gameplay uses the shared settings. */
    private readonly settings?: Partial<Record<string, ParamValue>>) {
    this.seed = seed
    if (settings) this.phraseTimes = []
    this.composer = this.compose(seed)
    const lite = this.setting(scoreLite)
    this.synth = new ScoreSynth(context, output, lite, lite || this.setting(scoreNetworkHall))
    // Sound coming back after a mute, a pause or a hidden tab drops a few buffers of its own (a
    // Pixel, 24 December 2026: one to three each time, #838). That says nothing about the score.
    const onState = (): void => { if (context.state === 'running') this.settle() }
    context.addEventListener?.('statechange', onState)
    this.offState = () => context.removeEventListener?.('statechange', onState)
    // Where the browser can tell us how hard the audio thread is working, watch it. Two bad
    // readings in a row and the score steps down to its lighter instruments, for good.
    const capacity = (context as { renderCapacity?: { start(options: { updateInterval: number }): void; addEventListener(type: 'update', listener: (event: { averageLoad: number; underrunRatio: number }) => void): void; removeEventListener?(type: 'update', listener: (event: { averageLoad: number; underrunRatio: number }) => void): void } }).renderCapacity
    if (capacity) {
      try {
        const onCapacity = (event: { averageLoad: number; underrunRatio: number }) => {
          this.load = { average: event.averageLoad, underruns: event.underrunRatio }
          this.strained(event.underrunRatio > 0.01 || event.averageLoad > 0.75)
        }
        capacity.addEventListener('update', onCapacity)
        this.offCapacity = () => capacity.removeEventListener?.('update', onCapacity)
        capacity.start({ updateInterval: 2 })
      } catch { /* Not measurable here; the quality system can still set the tier. */ }
    }
  }
  private setting<T extends ParamValue>(param: Param<T>): T {
    const value = this.settings?.[param.def.id]
    return typeof value === typeof param.value && (typeof value !== 'number' || Number.isFinite(value)) ? value as T : param.value
  }
  get liteReason(): string {
    return !this.settings && steppedDown ? ', stepped down this session under audio strain' : this.setting(scoreLite) ? ', by setting' : ''
  }
  private compose(seed: number): Composer {
    const composer = new Composer(seed, this.settings !== undefined)
    composer.allow = role => roleOpen(role, this.growth, this.presence, this.lobby)
    return composer
  }
  /** The audio thread's last reported load (share of real time spent rendering) and underrun ratio, where the browser reports them. */
  load: { average: number; underruns: number } | null = null
  /** Times the main thread stalled past the lookahead and the score restarted from now, dropping the notes in between. */
  stalls = 0
  get playing(): boolean { return this.active }
  get tempo(): number { return this.bpm }
  get mode(): string { return this.composer.mode }
  get soundscape(): SoundscapeProfile | null { return this.activeProfile }
  /** The title of the world composition now playing (#848), or null in the lobby, on an unthemed world or while inactive. */
  get worldTitle(): string | null { return this.active ? worldThemeFor(this.activeProfile)?.title ?? null : null }
  /**
   * The pitch a horn should sound to be in key (#847): the current chord's root, moved by
   * octaves into the octave from middle C. Null while no music is playing.
   */
  get hornHz(): number | null {
    if (!this.active) return null
    let hz = this.synth.root
    if (!(hz > 0)) return null
    while (hz < 261.6) hz *= 2
    while (hz >= 523.3) hz /= 2
    return hz
  }
  /** A scale degree of the key and mode now playing, in Hz, with the tonic in the octave from middle C (issue 1023), or null with no music. */
  degreeHz(degree: number): number | null { return this.active ? midiHz(this.composer.degree60(degree)) : null }
  /** Called with each sixteenth as it is scheduled: when it sounds, how long it is, and its place in the bar. For horns that keep the music's time. */
  onStep?: (time: number, seconds: number, position: number) => void
  /** Whether the current chord is minor: the horn's upper note follows it. */
  get hornMinor(): boolean { return this.active && this.synth.minor }
  /** The Lab's last phrase boundary reached on the audio clock, excluding lookahead. */
  get worldPhrase(): WorldPhrase | null {
    if (!this.active || this.synth.descending || this.context.state !== 'running') return null
    this.advanceWorldPhrase(this.context.currentTime)
    return this.audiblePhrase
  }

  private advanceWorldPhrase(now: number): void {
    const events = this.phraseTimes
    if (!events) return
    while (events.length && events[0].time <= now) this.audiblePhrase = events.shift()!.phrase
  }
  /** Where the music is in its theme, still, build, release arc. */
  get role(): Role { return this.composer.role }
  /** Jump the arc: `climb` starts the swell toward a release eight bars away, `surge` toward one two bars away. */
  cue(role: Role | 'surge'): void { this.composer.cue(role); this.lastCue = this.context.currentTime }

  /** Fade the score in or out. It keeps no audio scheduled while inactive. */
  setActive(active: boolean, seconds = 2): void {
    if (active === this.active) return
    this.active = active
    if (!active) {
      this.resetTravel()
      if (this.phraseTimes) {
        this.phraseTimes.length = 0
        this.queuedPhrase = this.audiblePhrase = null
      }
    }
    this.synth.setLevel(active ? 1 : 0, seconds)
    // The piece opens bare: pads and drone, and the rest arrives over minutes (arc.ts).
    if (active && !this.opened) { this.opened = true; this.composer.cue('still') }
  }
  /** A new seed means new themes and usually a new key. Takes effect on the next sixteenth. */
  setSeed(seed: number): void {
    if (seed === this.seed) return
    this.resetTravel()
    this.seed = seed; this.composer = this.compose(seed); this.reliefDirty = true
  }
  /**
   * The audio clock ran on without the score: for a whole pause kept alive for voice (#966), or
   * for the last of an ordinary pause's fade, which can outlast the notes already scheduled. Take
   * up from now. Not a stall, so it is not counted as one.
   */
  pickUp(): void {
    const now = this.context.currentTime
    if (this.nextTime < now) this.nextTime = now + 0.06
  }
  /** A pause or world handoff must earn the beat again. */
  resetTravel(): void {
    this.travel.reset()
    this.mood.travel = 0
    this.flightWeatherSpent = true
  }
  /** Report a shot or a hit. `amount` is roughly 0.1 for a distant shot and 0.5 for being hit. */
  combat(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return
    this.mood.heat = unit(this.mood.heat + amount)
    if (this.setting(scoreTagNotes) && this.active && this.tags.length - this.tagHead < 8) this.tags.push(amount)
    // Being tagged is answered at once, outside the bar grid.
    if (amount >= 0.45 && this.active) this.synth.braam()
  }
  setMatch(match: MatchMood | null): void {
    if (match) {
      this.match.holding = match.holding
      this.match.contested = match.contested
      this.match.progress = unit(match.progress)
    } else {
      this.match.holding = false
      this.match.contested = false
      this.match.progress = 0
    }
  }
  /**
   * A big moment in play. A win (strength 1) brings the release now. A capture brings a surge,
   * a release two bars away, unless one was cued in the last while; then only the drop lands.
   */
  accent(strength = 1): void {
    if (!this.active) return
    const now = this.context.currentTime, role = this.composer.role
    if (strength >= 1) this.cue('release')
    else if (this.growth >= OPENS.climb && now - this.lastCue > SURGE_COOLDOWN && role !== 'climb' && role !== 'release') this.cue('surge')
    else this.synth.impact(undefined, strength)
  }

  /** Step down to the lighter instruments after two strained readings in a row. */
  private strained(bad: boolean): void {
    this.strain = this.active && bad ? this.strain + 1 : 0
    if (!this.settings && this.strain >= 2 && !this.setting(scoreLite)) { params.set(scoreLite.def.id, true); steppedDown = true }
  }
  /** Start the count of strained readings again, from two seconds on. */
  private settle(): void { this.strain = 0; this.underrunEvents = -1; this.nextPoll = this.context.currentTime + 2 }
  /** Chrome's other counter: output frames the device was left without. Polled every two seconds. */
  private pollUnderruns(now: number): void {
    const stats = (this.context as { playbackStats?: { underrunEvents?: number; fallbackFramesEvents?: number } }).playbackStats
    if (!stats || now < this.nextPoll) return
    this.nextPoll = now + 2
    const events = stats.underrunEvents ?? stats.fallbackFramesEvents ?? 0
    if (this.underrunEvents >= 0) this.strained(events - this.underrunEvents >= 2)
    this.underrunEvents = events
    this.underruns = events
  }

  /** A single encounter in sustained themed flight; the legacy timer follows altitude and wind. */
  private weather(input: ScoreInput, now: number, themed: boolean): void {
    const on = this.setting(scoreWeather) && this.active && input.playing
    // Something closing at 30 m/s raises the telemetry beep about a semitone and a half: a real Doppler shift, exaggerated threefold.
    const rawClosing = on ? this.convoy[0]?.closing ?? 0 : 0
    const closing = Number.isFinite(rawClosing) ? rawClosing : 0
    this.synth.doppler = 1 + Math.max(-0.3, Math.min(0.3, closing * DOPPLER_SCALE))
    if (themed) {
      if (!input.airborne) this.flightWeatherSpent = false
      else if (!this.flightWeatherSpent) {
        if (!on || input.submerged > 0 || (input.air ?? 1) <= 0 ||
            this.setting(muted) || this.setting(musicMuted) || this.setting(masterVolume) <= 0 || this.setting(musicVolume) <= 0) {
          this.flightWeatherSpent = true
        } else if (this.airTime >= WEATHER_FLIGHT_SECONDS) {
          // A flight that reaches the threshold during cooldown misses its encounter.
          this.flightWeatherSpent = true
          if (now >= this.nextFlightWeather) {
            this.nextFlightWeather = now + WEATHER_FLIGHT_COOLDOWN
            this.synth.whistler(now, 1650, 820, 1.45, this.flightWeatherChance() * 0.8 - 0.4, 0.28)
          }
        }
      }
      return
    }
    if (!on || now < this.nextWeather) return
    const lift = this.mood.lift, place = this.chance() * 1.6 - 0.8
    if (lift > 0.45 && this.chance() < 0.4) this.synth.chorus(now + 0.05, 3 + Math.floor(this.chance() * 4), place)
    else this.synth.whistler(now + 0.05, 5000 + this.chance() * 3000, 700 + this.chance() * 500, 0.8 + this.chance() * 0.9, place)
    // Every 7 to 23 seconds on the ground, every 2 to 7 high up.
    this.nextWeather = now + (4 + this.chance() * 10) / (0.6 + 1.5 * lift + unit(input.wind ?? 0))
  }

  private resolveProfile(input: ScoreInput): SoundscapeProfile | null {
    if (input.profile !== undefined) return input.profile
    if (!input.playing) return getSoundscapeVariation('lobby', this.setting(lobbyStyle))
    if (this.setting(biomeSoundscapes) && input.biome) {
      try {
        const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(AUDIO_VARIATION_STORAGE_KEY)
        if (raw !== this.variationRecord) {
          this.variationRecord = raw
          this.savedVariations = raw ? readSavedVariations() : {}
        }
      } catch { /* Storage is optional. */ }
      return getSoundscapeVariation(input.biome, this.savedVariations[input.biome] ?? this.setting(biomeVariation))
    }
    return null
  }

  private readonly levelScratch = levels({ intensity: 0, lift: 0, darkness: 0, triumph: 0 })

  update(input: ScoreInput, knownNow?: number): void {
    const now = knownNow ?? this.context.currentTime
    if (!Number.isFinite(now)) return
    this.pollUnderruns(now)
    const lite = this.setting(scoreLite)
    const network = lite || this.setting(scoreNetworkHall)
    if (lite !== this.synth.lite || network !== this.synth.network) {
      // Swap the instruments: fade the old set out and let the new one take the next sixteenth.
      const old = this.synth
      old.setLevel(0, 0.4)
      const entry = {
        synth: old,
        timer: setTimeout(() => { this.retiring.delete(entry); old.dispose() }, 1500),
      }
      this.retiring.add(entry)
      this.synth = new ScoreSynth(this.context, this.output, lite, network)
      // Carry the audition mix across the swap before scheduling the first notes.
      if (this.settings) Object.assign(this.synth.trim, old.trim)
      this.synth.setLevel(this.active ? 1 : 0, 0.6)
    }
    const elapsed = Number.isFinite(this.last) ? Math.max(0, now - this.last) : 0
    const dt = Math.min(0.25, elapsed)
    this.last = now
    const activeProfile = this.resolveProfile(input)
    const theme = input.playing ? worldThemeFor(activeProfile) : null
    if (!theme || !this.active || activeProfile?.id !== this.activeProfile?.id || elapsed > LOOKAHEAD * 3) this.resetTravel()
    this.activeProfile = activeProfile
    this.composer.setProfile(activeProfile)
    const m = this.mood, scale = this.setting(scoreEnergy)
    if (theme && this.active) m.travel = this.travel.update(dt, input.speed, input.throttle, input.travelOverride)
    const speed = unit(input.speed * (1 / 60))
    m.energy = follow(m.energy, unit(speed * 0.85 + unit(Math.abs(input.throttle)) * 0.15), speed > m.energy ? 1.2 : 5, dt)
    if (m.heat > 0) {
      m.heat *= Math.exp(-dt * (1 / 9))
      if (m.heat < 1e-5) m.heat = 0
    }
    this.tension = follow(this.tension, this.match.contested ? 1 : 0, 1.5, dt)
    const lift = input.airborne ? unit(input.clearance * 0.0125) * 0.7 + unit(input.altitude * 0.0025) * 0.3 : unit(input.altitude * (1 / 600)) * 0.3
    const depth = unit(input.submerged * (1 / 0.6))
    m.lift = follow(m.lift, input.playing ? lift : 0.25, 2.5, dt)
    m.depth = follow(m.depth, input.playing ? depth : 0, 0.25, dt)
    m.triumph = follow(m.triumph, input.playing ? unit((this.match.holding ? 0.6 : 0) + this.match.progress * 0.5) : 0, 3, dt)
    // The build: growth rises over the build time in play and is 0 in the lobby, or follows lab scrub override.
    this.growth = input.growthOverride !== undefined && Number.isFinite(input.growthOverride)
      ? unit(input.growthOverride)
      : (input.playing && this.active ? Math.min(1, this.growth + dt / Math.max(1, this.setting(scoreBuildTime))) : 0)
    this.lobby = !input.playing
    const hour = input.hourOverride !== undefined && Number.isFinite(input.hourOverride) ? input.hourOverride : worldHour()
    const lead = leadPresence(input.playing, hour, this.setting(leadVolume), this.setting(leadDaylight), this.setting(leadLobby))
    this.presence = follow(this.presence, lead, PRESENCE_TAU, dt)
    // Foreground phrases should reach their daylight level before their first bar.
    this.travelPresence = theme ? follow(this.travelPresence, lead, 1.2, dt) : 0
    m.intensity = follow(m.intensity, input.playing ? Math.min(intensityCeiling(this.growth), unit((0.12 + 0.5 * m.energy + 0.8 * m.heat + 0.25 * this.tension) * scale)) : LOBBY_INTENSITY, 1, dt)
    m.darkness = follow(m.darkness, input.playing ? unit(0.34 + 0.6 * m.heat + 0.55 * unit(input.lava) + 0.2 * depth - 0.3 * m.lift - 0.25 * m.triumph) : 0.1, 2, dt)

    // Leaving the ground: after a moment of real flight the music surges toward a release.
    const flying = input.playing && input.airborne && input.clearance > 12
    const was = this.airTime
    this.airTime = flying ? this.airTime + dt : 0
    if (this.active && this.growth >= OPENS.climb && was < 1.2 && this.airTime >= 1.2 && now - this.lastCue > SURGE_COOLDOWN && this.composer.role !== 'climb' && this.composer.role !== 'release') this.cue('surge')

    // Pressing Play no longer surges: the piece starts its slow build from the bare opening.
    // Back in the lobby, whatever section was playing gives way to the still opening.
    if (this.active && !input.playing && this.wasPlaying && this.composer.role !== 'still') this.cue('still')
    this.wasPlaying = input.playing

    // Convoy harmony: the three nearest vehicles carry parts, fading out between 30 and 300 m.
    // The game refreshes these every few frames, in arrays it reuses, and may leave them out in
    // between. So copy what arrives and hold it for half a second before treating it as gone.
    if (input.convoy) {
      const n = Math.min(3, input.convoy.length)
      if (this.convoy.length !== n) { this.convoy.length = n; this.convoyDirty = true }
      for (let i = 0; i < n; i++) {
        const v = input.convoy[i]
        const dist = Number.isFinite(v.distance) ? Math.max(0, v.distance) : 1000
        const pan = Number.isFinite(v.pan) ? Math.max(-1, Math.min(1, v.pan)) : 0
        const cl = Number.isFinite(v.closing) ? v.closing! : 0
        const slot = this.convoy[i]
        if (slot) {
          if (slot.distance !== dist || slot.pan !== pan || slot.closing !== cl) {
            slot.distance = dist; slot.pan = pan; slot.closing = cl
            this.convoyDirty = true
          }
        } else {
          this.convoy[i] = { distance: dist, pan, closing: cl }
          this.convoyDirty = true
        }
      }
      this.convoyAt = now
    } else if (this.convoy.length && now - this.convoyAt > 0.5) { this.convoy.length = 0; this.convoyDirty = true }
    if (input.relief) {
      const n = Math.min(16, input.relief.length)
      let changed = this.relief === null || this.reliefScratch.length !== n
      this.reliefScratch.length = n
      for (let i = 0; i < n; i++) {
        const h = input.relief[i]
        if (this.reliefScratch[i] !== h) { this.reliefScratch[i] = h; changed = true }
      }
      this.relief = this.reliefScratch
      if (changed) this.reliefDirty = true
      this.reliefAt = now
    } else if (this.relief && now - this.reliefAt > 0.5) {
      this.relief = null
      this.reliefDirty = true
    }
    if (this.setting(scoreConvoy) && input.playing) {
      if (this.convoyDirty || this.synth.convoy !== this.synthConvoy) {
        this.convoyDirty = false
        const n = this.convoy.length
        this.synthConvoy.length = n
        for (let i = 0; i < n; i++) {
          const v = this.convoy[i]
          const level = unit(1 - (v.distance - 30) * (1 / 270))
          const pan = Math.max(-1, Math.min(1, v.pan)) * 0.8
          const slot = this.synthConvoy[i]
          if (slot) { slot.level = level; slot.pan = pan }
          else this.synthConvoy[i] = { level, pan }
        }
        this.synth.convoy = this.synthConvoy
      }
    } else if (this.synth.convoy !== null) this.synth.convoy = null
    const contourOn = this.setting(scoreTerrain) && input.playing
    if (this.reliefDirty || contourOn !== this.lastContourOn) {
      this.reliefDirty = false
      this.lastContourOn = contourOn
      this.composer.setContour(contourOn ? this.relief : null)
    }
    this.synth.air = input.playing ? unit(input.air ?? 1) : 1
    this.synth.wind = follow(this.synth.wind, input.playing ? unit(input.wind ?? 0) : 0, 1, dt)
    this.weather(input, now, theme !== null)

    const level = levels(m, this.levelScratch, this.activeProfile?.tempoRange)
    const targetBpm = theme ? theme.restBpm + (theme.cruiseBpm - theme.restBpm) * unit(m.travel ?? 0) : level.bpm
    const scaledBpm = Math.max(20, Math.min(240, targetBpm * this.setting(scoreTempo)))
    this.bpm = follow(Number.isFinite(this.bpm) ? this.bpm : 88, scaledBpm, 4, dt)
    // The release arrives at once and fades over the section that follows it.
    this.release = follow(this.release, this.composer.role === 'release' && this.active ? 1 : 0, this.composer.role === 'release' ? 0.4 : 5, dt)
    const arc = this.arcScratch
    arc.tension = this.composer.tension; arc.release = this.release; arc.lead = this.presence
    arc.profile = activeProfile
    arc.travel = theme ? m.travel : undefined
    arc.travelLead = this.travelPresence
    arc.still = this.composer.role === 'still'
    arc.warmth = input.warmthOverride
    arc.shimmer = input.shimmerOverride
    if (this.lobby) {
      const ls = this.lobbyScratch ??= { glass: 0, shimmer: 0, hall: 0, pad: 0, pluck: 0 }
      const p = activeProfile
      const glassScale = this.setting(lobbyGlass) / LOBBY_GLASS_DEFAULT
      const shimmerScale = this.setting(lobbyShimmer) / LOBBY_SHIMMER_DEFAULT
      const hallScale = this.setting(lobbyHall) / LOBBY_HALL_DEFAULT
      const padScale = this.setting(lobbyPad) / LOBBY_PAD_DEFAULT
      ls.glass = (p ? p.glassGain : LOBBY_GLASS_DEFAULT) * glassScale
      ls.shimmer = (input.shimmerOverride !== undefined ? unit(input.shimmerOverride) : (p ? p.shimmerGain : LOBBY_SHIMMER_DEFAULT)) * shimmerScale
      ls.hall = (p ? p.hallSend : LOBBY_HALL_DEFAULT) * hallScale
      ls.pad = padScale
      ls.pluck = Math.max(this.setting(lobbyPluck), p?.lobbyPulse ? p.pluckGain : 0)
      arc.lobby = ls
    } else arc.lobby = undefined
    this.synth.setLevels(level, m.depth, this.setting(scoreReverb), arc, now)
    if (!this.active) return
    // After a stall (a hidden tab, a long frame) start again from now; never play catch-up.
    if (this.nextTime < now - 0.05) { this.nextTime = now + 0.06; this.stalls++ }
    const duration = 15 / Math.max(20, Number.isFinite(this.bpm) ? this.bpm : 88)
    while (this.nextTime < now + LOOKAHEAD) {
      const step = this.composer.step(m)
      this.onStep?.(this.nextTime, duration, this.composer.stepInBar)
      // One tag beam per sixteenth, each a chord tone higher than the last: rapid beams become a rising run.
      let tag: number | undefined
      if (this.tagHead < this.tags.length) {
        tag = this.tags[this.tagHead++]
        if (this.tagHead === this.tags.length) { this.tags.length = 0; this.tagHead = 0 }
      }
      if (tag !== undefined) {
        if (this.nextTime - this.lastTag > 2) this.tagIndex = 0
        this.lastTag = this.nextTime
        step.tag = { midi: this.composer.tone(this.tagIndex++, 72), velocity: unit(0.45 + tag * 1.4), steps: 1 }
      }
      this.synth.play(step, this.nextTime, duration)
      if (this.phraseTimes) {
        const phrase = theme && !this.synth.descending ? this.composer.worldPhrase : null
        if (phrase !== this.queuedPhrase) {
          this.advanceWorldPhrase(now)
          this.phraseTimes.push({ time: this.nextTime, phrase })
          this.queuedPhrase = phrase
        }
      }
      this.nextTime += duration
    }
  }

/** The dive into a world: see ScoreSynth.beginDescent. */
  beginDescent(seconds: number): void { this.resetTravel(); this.synth.beginDescent(seconds) }
  resetDescent(): void { this.synth.resetDescent() }
  get descending(): boolean { return this.synth.descending }
  dispose(): void {
    this.active = false
    this.offCapacity?.(); this.offCapacity = undefined
    this.offState?.(); this.offState = undefined
    for (const entry of this.retiring) { clearTimeout(entry.timer); entry.synth.dispose() }
    this.retiring.clear()
    this.synth.dispose()
  }
}
