import { nearestImage, wrapDelta } from '../../shared/wrap'
import { UnderwaterAmbience, type UnderwaterAcousticExtras } from './UnderwaterAmbience'
import { activeTropicWhales } from '../world/creatures/seaFauna/activeWhales'
import type { WhaleVoice } from '../world/creatures/seaFauna/whales'
import { newWaterProperties } from '../world/water/waterProperties'
import { CavernAcoustics, cavernAcousticsAt, cavernWindAttenuation, seaCaveEnclosureAt, thermalVentProximityAt, type CavernSample } from './CavernAcoustics'
import { hoverJumpFeedback, underwaterAmbience } from '../../shared/previewParams'
import { omegaSpeed } from '../../shared/omegaParams'
import { holdGain } from './holdGain'
import { kRate } from './kRate'
import { clampAudioHz } from './nyquist'
import { airGain, atmoAirDensityNow } from './atmoAcoustics'
import { AtmosphericMix } from './AtmosphericMix'
import { audioAtmosphericAcoustics, descentWarp, wildlifeVolume, yetiVolume } from './params'
import type { Rey } from '../vehicles/rey/Rey'
import { feelWater, hapticPulse, landingFeel } from './haptics'
import { synthDescentWhoosh, type DescentWhoosh } from './DescentWhoosh'
import { synthRoomArrival } from './RoomArrival'
import { touchdownFall } from '../world/water/spraySim'
import * as THREE from 'three/webgpu'
import type { System } from '../core/Game'
import { discharge, volcanicSky } from '../world/weather/volcanicSky'
import { params, worldGravity, worldSeed } from '../../shared/params'
import { recipeIdForLook, type RecipeId } from '../../shared/recipes'
import { Engine, SLIP_ALLOW, unit, whiteBuffer, type MotionAudio } from './Engine'
import { BiomeAmbience } from './BiomeAmbience'
import { PlanetaryMicroBeds, type PlanetaryMicroBedInput } from './PlanetaryMicroBeds'
import { CUE_NEAR, HORN_HZ, HORN_MAJOR, HORN_MINOR, synthCue, type Cue, type CueOptions } from './Cues'
import { HORN_LONGEST, HornVoice } from './HornVoice'
import { HORN_HOLD_MS, HORN_HZ_MAX, HORN_HZ_MIN } from '../../shared/protocol'
import { hornLevel } from './params'
/** The most horns held at once that are worth hearing: a crowd leaning on them must leave room for everything else. */
const HORNS_AT_ONCE = 6
interface HeldHorn {
  voice: HornVoice
  /** Its pitch as pressed, Hz, kept to while no music is playing here. */
  sent: number
  /** The chord it is on now. */
  root: number
  minor: boolean
  /** Which part of the chord it takes (`convoyHorn`). */
  part: number
  /** The note of the bots' tune it has filled in, as a scale degree: then it keeps to that and no chord. */
  degree?: number
  /** Where it is, for another player's. */
  at?: () => Position | undefined
  node: AudioNode
}
/** Another player's pitch, held to the range a horn has. */
const heardHorn = (hz: number): number => Number.isFinite(hz) ? Math.min(HORN_HZ_MAX, Math.max(HORN_HZ_MIN, hz)) : HORN_HZ
/**
 * Musical convoy (#869): the two notes of horn number `voice` on a chord whose root is `rootHz`.
 * Three horns share the chord between them: the root and its third (the plain horn), the third
 * and the fifth, and the fifth with the root above it, set an octave down so the three overlap
 * in one register. Any two together are notes of the one chord. Writes into `into`.
 */
export function convoyHorn(voice: number, rootHz: number, minor: boolean, into: CueOptions): CueOptions {
  const third = minor ? HORN_MINOR : HORN_MAJOR, part = Number.isFinite(voice) ? ((Math.trunc(voice) % 3) + 3) % 3 : 0
  if (part === 1) { into.hz = rootHz * third; into.ratio = 1.5 / third }
  else if (part === 2) { into.hz = rootHz * 0.75; into.ratio = 4 / 3 }
  else { into.hz = rootHz; into.ratio = third }
  return into
}
/** The notes a bot tune's players sound together, each against a single horn: a chord is heard as louder than one. */
const TUNE_LEVEL = .8
/** Its notes by one bot alone, 3 dB over that: by ear, in the running game, a motor revving close by swallowed them. */
const TUNE_SOLO_LEVEL = 1.13
/** Metres past which a bot tune's horn is too faint to be worth making. */
const TUNE_REACH = 250
/** Metres from the first bot within which a honk can fill the gap it left in a tune: as near as they play to anybody. */
const TUNE_JOIN = 80
/** Metres above the surface at which a vehicle's bottom counts as going in (issue 498). */
const ENTRY_BAND=.3
/**
 * How loud a vehicle's entry splash is (issue 498): heavier and faster is louder. By the square
 * root of its mass against the buggy's (30) and its impact speed (all of its falling speed and part
 * of its speed along the water), bounded.
 */
export function entryLevel(mass:number,vel:{x:number;y:number;z:number}):number{
  const m=Number.isFinite(mass)&&mass>0?mass:30
  const size=Math.max(.7,Math.min(2.2,Math.sqrt(m/30)*.6+.4))
  return Math.max(.3,Math.min(1.8,size*(.45+entrySpeed(vel)*.06)))
}
/** The speed (m/s) a vehicle meets the surface with: all of its fall, and part of its speed along the water. */
function entrySpeed(vel:{x:number;y:number;z:number}):number{
  const vy=Math.min(0,Number.isFinite(vel.y)?vel.y:0),h2=(Number.isFinite(vel.x)?vel.x*vel.x:0)+(Number.isFinite(vel.z)?vel.z*vel.z:0)
  return Math.sqrt(vy*vy+.2025*h2)
}
/** Seconds clear of the water before a skip's touchdown splashes again. */
const SKIP_SPLASH_GAP=.15
/**
 * A tyre striking the water (issue 78; every wheel, issue 498) splashes on its own, at most once
 * every 0.15 s per tyre (vehicleWaterFx.ts) and once a WHEELS_SPLASH_GAP across all of them, so a
 * walk across the water is a patter of separate splashes rather than a machine gun.
 */
const WHEELS_SPLASH_GAP=.06
/**
 * Coming out of the water (the exit splash, src/world/water/spraySim.ts): a hull's centre, or a
 * Zorb ball's top, this far under arms it, so a hull riding the swell never sounds; it sounds as
 * the centre rises back through the surface faster than EMERGE_RISE m/s.
 */
const EMERGE_UNDER=1.3,EMERGE_RISE=.3
import { synthFootstep, type FootSurface } from './Footsteps'
import { CONTACT_FLOOR, ContactLimiter, CrashWatcher, ScrapeVoice, contactStrength, createImpactCeiling, impactStrength, synthImpact, type ImpactKind } from './Impacts'
const UI_CUES = new Set<Cue>(['click', 'capture', 'win', 'tag', 'tick', 'join', 'leave', 'contested', 'lost'])
const TRANSIENT_LIMIT = 32
const ACTION_TRANSIENT_LIMIT = TRANSIENT_LIMIT - 4
/** Another rider's footsteps are heard within this many metres. */
const FOOTSTEP_HEARING = 35
const UI_TRANSIENT_LIMIT = TRANSIENT_LIMIT - 2
import { synthMaterialize, synthMaterializeDrop, synthZorbPulse, type MaterializeVoice } from './VehicleCues'
import type { SurfaceKind } from '../world/terrain/surface'
import { synthHoverJump, synthHoverLanding } from './VehicleCues'
import {
  WorldAudio, lavaProximity, sampleAlpineAscentAmbience,
  coastProximity, type AlpineAscentAmbience, type AudioTerrain, type WorldAudioMix,
} from './WorldAudio'
import type { Vehicle } from '../vehicles/Vehicle'
import type { Cyber } from '../vehicles/cyber/Cyber'
import { airThrottleArmed } from '../vehicles/chassis/BrushDrivetrain'
import { Score, biomeSoundscapes, lobbyStyle, scoreConvoy, scoreReportLine, scoreSeed, scoreTerrain, type MatchMood } from './score/Score'
import { nowPlayingTitle } from './params'
import { readSavedVariations, setSavedVariationIndex } from './score/soundscapes'
import { applySubmerge } from './score/ScoreSynth'
import { WeatherWind } from './weatherWind'
import { LandmarkVoice } from './landmarkVoice'
import { PortVoice } from './portVoice'
import { ChimeSong } from './song/ChimeSong'
import { worldPeople } from '../world/people'
import { chimeStage } from './song/chimeStage'
import { HarpVoice } from './song/HarpVoice'
import { drumStage, harpStage } from './song/harpStage'
import { dropStage } from './song/sevenDrops'
import { DropVoice } from './song/DropVoice'
import { SongVoice } from './song/SongVoice'
import { songMusicDip, songVolume } from './song/params'
import { songStage, vocalCircle } from './song/stage'
// Seats the camp's family round its song as soon as this loads, whether or not sound is on.
import './song/yetiCircle'
import { dayNow } from '../world/sky/dayCycle'
import { BaseHumVoice } from './BaseHum'
import { newBaseHumSample, type BaseHumSample } from '../world/architecture/baseHum'
import { CREATURE_SOUND_HOOVES, CREATURE_SOUND_LOON, CREATURE_SOUND_SLAP,
  CREATURE_SOUND_GIGGLE, CREATURE_SOUND_CLATTER, CREATURE_SOUND_REDWOOD, onCreatureSound, wildlifeHorn } from '../world/creatureSounds'
import { YETI_EARLY, YETI_LATE, YETI_PHRASE_MAX, onYetiPhrase, type YetiPhrase } from '../world/yetiSpeech'
import { YetiTalkers } from './YetiTalkers'
import { synthYetiVoice } from './YetiVoice'
import { struckTimber } from '../world/terrain/timber'
import { landmarkResonance } from '../world/terrain/landmarkResonance'
import { portSound } from '../world/spaceport/portSound'
import { senseConvoy, senseRelief, type ConvoyVoice } from './scoreSenses'
import { botTunes, hornConvoy } from './params'
import { HornBandPlayer, hornTune, OWN_HORN, replyLift, type HornPlayer, type HornSound } from './hornTunes'
import { MODES } from './score/Composer'
import { worldThemeFor } from './score/WorldThemes'
import { audioContext, declareAudioSession, hadGesture, markSoundStarted, onGesture } from './unlock'
import { cuesVolume, worldVolume, remoteVolume, crossfade, effectsVolume, footstepVolume, masterVolume, musicMuted, musicVolume, muted, panningModel, playOnSilent } from './params'
import { voiceVolume, voiceRange, voiceDuck, voiceDuckAttack, voiceDuckRelease, voiceWorld } from '../../shared/params'
import { VehicleLiquidFx, type LiquidFxSink } from '../world/water/vehicleWaterFx'
import type { VoiceChannel } from '../../shared/voice'
import { cameraMediumFor, waterUnderwater } from '../world/water/underwater'
import { deviceClassSync } from '../core/device'

/** Metres a deer's footfalls and a loon's wail carry. */
export const HOOVES_REACH = 45, LOON_REACH = 280
/** Metres a Yeti's speech carries, and how many are heard at once: fewer on phones and tablets (#1087). */
export const YETI_REACH = 40, YETIS_AT_ONCE = 4, YETIS_AT_ONCE_PHONE = 2
const AIR_CUES = new Set<Cue>(['footSlap', 'giggle', 'clatter', 'hooves', 'loon', 'splash', 'emerge', 'lava', 'thunderFire', 'thunderBurst', 'thunderCrackle', 'yoinkGust'])

export type Sound = 'laserShot' | 'laserHit' | 'materialize'
export interface Position { x: number; y: number; z: number }

const SPEECH_NEAR_DISTANCE = 40
const SPEECH_MAX_GAIN = 2
const SPEECH_GAIN_TIME = 0.025
/**
 * How far water closes over a Nearby voice at full depth (#868). The world's own lowpass closes to
 * 320 Hz, which leaves a motor a rumble but takes every consonant from a voice: two players side by
 * side under water would hear a mumble and think voice was broken.
 */
const SPEECH_WATER_HZ = 1200
/** Move a Nearby voice's lowpass to this depth, 0 above the surface to 1 well under it, as fast as the world's own (applySubmerge). */
function sinkSpeech(water: BiquadFilterNode, depth: number, now: number): void {
  const hz = 20_000 * (SPEECH_WATER_HZ / 20_000) ** unit(depth)
  water.frequency.setTargetAtTime(clampAudioHz(water, hz, 1), now, 0.08)
}
// The dip under heard speech (#854, audio.voiceDuck): depth at the slider's top. How fast the game
// steps back and returns is on the registry (audio.voiceDuckAttack, audio.voiceDuckRelease): a
// quick attack keeps the first word clear; the slow release stops the mix pumping between sentences.
const DUCK_MAX_DB = 12
/** How slowly the score moves between its lobby and its world level, as a setTargetAtTime constant in seconds. */
const MUSIC_ENTRY_TIME = 0.8
/** A registry time in milliseconds as a setTargetAtTime constant in seconds, never zero or non-finite. */
const duckSeconds = (ms: number, fallback: number) => Math.max(0.005, (Number.isFinite(ms) ? ms : fallback) / 1000)
/** Below this applied gain a voice counts as unheard for who-is-talking marks (about 36 dB under full). */
const SPEECH_AUDIBLE_GAIN = 0.03

/** Metres the camera sits below a real liquid surface; 0 above liquid, on dry ground, or on ice. */
export function cameraSubmersion(position: Position, terrain?: Pick<AudioTerrain, 'liquidHeightAt' | 'liquidKindAt'>): number {
  if (!terrain || !finitePos(position)) return 0
  if (terrain.liquidKindAt && !terrain.liquidKindAt(position.x, position.z)) return 0
  const liquid = terrain.liquidHeightAt?.(position.x, position.z, position.y) ?? -Infinity
  return Number.isFinite(liquid) && liquid > position.y ? liquid - position.y : 0
}
// Owner's rule, 15 November 2026: no audio files ship. The generated score (src/audio/score)
// is the only music, in the lobby and in play, and these three sounds are synthesised
// (src/audio/Cues.ts). The names are the ones the networking and gear code already call.
const cueFor: Record<Sound, Cue> = { laserShot: 'beam', laserHit: 'tagged', materialize: 'materialize' }
/**
 * In the lobby the score is the only thing sounding, and it plays its quiet opening state:
 * measured at about -28 dBFS, too faint on a laptop or a phone. It is lifted there and eases
 * back over a couple of seconds when play begins and engines, wind and drums join. 8 dB since
 * 16 November 2026 (6 before), making up the 2.5 dB the sparser lobby score lost.
 */
const LOBBY_LIFT = 2.5
/**
 * Seconds for the whole mix to rise from silence the first time sound starts, and the least
 * the score takes to fade in then. Arriving sound eases in; it never bursts.
 */
const ARRIVAL_FADE = 3
const ARRIVAL_SCORE_FADE = 6
/** Smooth logarithmic fade-out on tab background/pause and smooth fade-in on return (#543). */
export const AUDIO_BG_FADE_OUT = 0.9
export const AUDIO_BG_FADE_IN = 0.5
/** Time-constant divisor so `setTargetAtTime(0, now, seconds / 5)` reaches < -43 dB by `seconds`. */
export const AUDIO_FADE_TAU_DIVISOR = 5
/** Small non-zero floor for smooth fade-in ramps from silence. */
export const AUDIO_FADE_FLOOR = 0.0001

/** Schedule a smooth logarithmic (exponential) master gain fade-out without clicking (#543). */
export function scheduleMasterFadeOut(gain: AudioParam, now: number, seconds: number): void {
  if (!Number.isFinite(now)) return
  holdGain(gain, now)
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  if (safeSeconds <= 0) {
    gain.setValueAtTime(0, now)
    return
  }
  const tau = Math.max(0.02, safeSeconds / AUDIO_FADE_TAU_DIVISOR)
  gain.setTargetAtTime(0, now, tau)
}

/** Schedule a smooth logarithmic (exponential) master gain fade-in back to `target` (#543). */
export function scheduleMasterFadeIn(gain: AudioParam, now: number, target: number, seconds: number): void {
  if (!Number.isFinite(now)) return
  const safeTarget = Number.isFinite(target) && target > 0 ? target : 0
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  if (safeSeconds <= 0 || safeTarget <= 0) {
    gain.cancelScheduledValues(now)
    gain.setValueAtTime(safeTarget, now)
    return
  }
  const current = Number.isFinite(gain.value) && gain.value > AUDIO_FADE_FLOOR ? gain.value : 0
  gain.cancelScheduledValues(now)
  gain.setValueAtTime(current, now)
  const tau = Math.max(0.02, safeSeconds / 4)
  gain.setTargetAtTime(safeTarget, now, tau)
}
/** One frame: the opening starts on the frame after the veil lifts, so its sound waits that long. */
const BANG_FRAME = 1 / 60
/** Match the terrain classifier, including snow and roads within a world. */
const IMPACT_SURFACE: Record<SurfaceKind, ImpactKind> = {
  dust: 'dust', sand: 'sand', grass: 'soil', mud: 'mud', snow: 'snow', ice: 'ice',
  glass: 'glass', regolith: 'dust', rock: 'rock', road: 'rock', track: 'soil',
}
/** Storage key of the retired track selector. Removed on start so old choices cannot linger. */
const RETIRED_TRACK_KEY = 'mira.musicTrack'

export class GameAudio implements System {
  private context?: AudioContext
  private master?: GainNode
  private loadingGain?: GainNode
  private loadingHolds = 0
  private readonly loadingListeners = new Set<(held: boolean) => void>()
  private worldOut?: GainNode
  private music?: GainNode
  private scoreBus?: GainNode
  private geckoMix = 0
  private labMusic?: GainNode
  private effects?: GainNode
  private engineBus?: GainNode
  /**
   * Weather wind, landmark voices, the hum of a base and the Yetis' song reach the world output through here. Each
   * sets its own level, so this bus sits at unity and carries only the dip under speech (#854).
   */
  private ambientBus?: GainNode
  private engine?: Engine
  private cavernAcoustics?: CavernAcoustics
  private cueBus?: GainNode
  private uiCueBus?: GainNode
  private vehicleImpactCeiling?: { input: AudioNode; retain: () => void; release: () => void; dispose: () => void }
  private worldBus?: GainNode
  private remoteBus?: GainNode
  private ambience?: UnderwaterAmbience
  private readonly waterProps = newWaterProperties()
  private marineAt = -Infinity
  private biomeAmbience?: BiomeAmbience
  private planetaryBeds?: PlanetaryMicroBeds
  private readonly planetaryBedInput: PlanetaryMicroBedInput = { biome: 'lobby', wind: 0, lavaProximity: 0, submerged: 0, transmission: 1, windAtten: 1, enabled: false }
  private world?: WorldAudio
  private weatherWind?: WeatherWind
  /** The landmark's chord (landmarkVoice.ts). */
  private landmark?: LandmarkVoice
  private portVoice?: PortVoice
  /** The space bases' machine hum (BaseHum.ts) and where it was last sampled. */
  private baseHum?: BaseHumVoice
  private baseHumSample?: BaseHumSample
  /** Vocal circles only. The Yeti instruments share the ambient bus below. */
  private song?: SongVoice
  /** The Chime's voice (song/ChimeSong.ts, #1095), built the first time one stands in the world. */
  private chime?: ChimeSong
  /** The Yetis' ice harp (song/HarpVoice.ts, #1437), built the first time one is played near by. */
  private harp?: HarpVoice
  private drum?: HarpVoice
  private drops?: DropVoice
  private score?: Score
  /** Lowpass on the whole mix, closed while the camera is under a liquid surface. */
  private submerge?: BiquadFilterNode
  private local?: Vehicle
  // What the score hears beyond the player's own motion (scoreSenses.ts). Sampled every
  // tenth frame into arrays that are kept, so nothing is allocated while the game runs.
  private readonly convoy: ConvoyVoice[] = []
  private readonly reliefHeights: number[] = []
  private relief: number[] | undefined
  private readonly convoyMemory = new WeakMap<Vehicle, number>()
  private readonly others: Vehicle[] = []
  private senseSeen?: Set<Vehicle>
  private senseFrame = 0
  private sensedAt = 0
  private terrain?: AudioTerrain
  private vehicleSource: () => readonly Vehicle[] = () => []
  private readonly remote = new Map<Vehicle, {engine:Engine;panner:PannerNode;px:number;py:number;pz:number}>()
  private readonly cueStops = new Set<() => void>()
  private readonly events = new Map<Vehicle,{wings:boolean;landed:boolean;liquid:'lava'|'water'|null;planingAt:number;under:boolean;deepest:number;steps?:number}>()
  /** Each vehicle's tyre strikes already heard, when each tyre last splashed, and when any did. */
  private readonly wheelHeard = new WeakMap<Vehicle,{last:number;any:number}>()
  private readonly wheelPoint = new THREE.Vector3()
  private readonly materializing = new Map<object, MaterializeVoice>()
  private readonly expiredCharges = new WeakSet<object>()
  private readonly crashes = new CrashWatcher()
  private impactSeed = 0
  private readonly contacts = new ContactLimiter()
  /** Scrapes of the player against each vehicle it is touching, and when each was last fed. */
  private readonly scrapes = new Map<Vehicle, { voice: ScrapeVoice; panner: { node: AudioNode; dispose: () => void }; at: number }>()
  private nextSpatial = 0
  private rollingSample?: Position & { surface?: SurfaceKind }
  private stopRollingTerrainWatch?: () => void
  private lavaNear = 0
  private shoreNear = 0
  private waterfallNear = 0
  private match: MatchMood | null = null
  private readonly voices = new Set<AudioBufferSourceNode>()
  /** Taps the final output so a check can prove the mix is audible. Never read during play. */
  private meter?: AnalyserNode
  private meterData?: Float32Array<ArrayBuffer>
  private readonly forward = new THREE.Vector3()
  private readonly up = new THREE.Vector3()
  private readonly right = new THREE.Vector3()
  private readonly position = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private disposed = false
  private readonly stopGestures: () => void
  private readonly unsubscribe: () => void
  enabled = false
  /** Failed assets are reported without preventing the game from starting. */
  readonly errors: string[] = []
  motion: MotionAudio = { speed: 0, throttle: 0, airborne: false }
  private remoteMotion?: MotionAudio
  private worldExtras?: WorldAudioMix
  private ascentAmbience?: AlpineAscentAmbience
  private heardScratch?: {
    playing: boolean; speed: number; throttle: number; airborne: boolean; clearance: number; altitude: number
    submerged: number; lava: number; convoy: ConvoyVoice[]; relief: number[] | undefined; wind: number; air?: number; biome?: RecipeId
  }
  private labDucked = false
  private nearestScratch?: Vehicle[]
  private nearestSeen?: Set<Vehicle>

  constructor(private readonly camera: THREE.Camera) {
    // The recorded tracks are gone, and with them the choice between them.
    try { localStorage.removeItem(RETIRED_TRACK_KEY) } catch { /* Audio does not require storage. */ }
    // Every gesture anywhere on the page (unlock.ts listens from the loading view on, in the
    // capture phase) resumes the context there and then, as Safari requires. A touch going down
    // is refused and the touch lifting is accepted, so each gesture must try again, not only the first.
    this.stopGestures = onGesture(this.onGesture)
    this.declareSession()
    const savedLobby = readSavedVariations().lobby
    if (savedLobby !== undefined) params.set(lobbyStyle.def.id, savedLobby)
    this.unsubscribe = params.onChange((id) => {
      if (id === lobbyStyle.def.id) setSavedVariationIndex('lobby', lobbyStyle.value)
      if (id.startsWith('audio.')) { this.syncMix(); this.declareSession() }
      if (id === worldSeed.def.id || id === scoreSeed.def.id) this.score?.setSeed(scoreSeed.value || worldSeed.value)
    })
    // A hidden tab stops rendering frames: smoothly fade the whole master mix down over ~0.9 s
    // before suspending the clock, and fade back in cleanly when returning (#543).
    document.addEventListener('visibilitychange', this.onVisibility)
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.onPageHide)
    // Build the mix while the page is still loading, so the first tap has nothing to wait for.
    // If the visitor already tapped during the loading view, or the browser lets this site play
    // without one, start now instead of waiting for another gesture.
    this.idle = whenIdle(() => this.prepare())
    if (hadGesture()) void this.unlock().catch(error => this.errors.push(String(error)))
  }
  private readonly idle: number
  private readonly onGesture = () => {
    if (this.disposed || (this.paused && !this.speechHoldsClock) || (this.context && this.silenced)) return
    const context = this.context ?? this.pending ?? audioContext()
    if (context && context.state !== 'running') void context.resume().catch(() => {})
    if (!this.context) void this.unlock().catch(error => this.errors.push(String(error)))
  }
  private offPrepareState?: () => void
  private offStartState?: () => void
  private offResumeState?: () => void
  private backgrounded = false
  private bgTimer?: ReturnType<typeof setTimeout>
  private readonly onPageHide = () => {
    this.fadeToBackground()
  }
  private fadeToBackground(): void {
    if (this.disposed || this.backgrounded) return
    this.backgrounded = true
    this.stopDuet()
    this.offResumeState?.(); this.offResumeState = undefined
    this.rollingSample = undefined
    this.stopRoomArrival?.()
    this.score?.synth.setLevel(0, AUDIO_BG_FADE_OUT)
    this.levelSpeech(AUDIO_BG_FADE_OUT / AUDIO_FADE_TAU_DIVISOR)
    clearTimeout(this.bgTimer)
    const context = this.context
    // Hidden during a pause that kept the clock for speech: stop it once speech has faded.
    if (this.paused) this.bgTimer = setTimeout(() => this.syncPausedClock(), AUDIO_BG_FADE_OUT * 1000 + 80)
    if (!context || !this.master || this.paused || this.silenced) return
    const now = context.currentTime
    scheduleMasterFadeOut(this.master.gain, now, AUDIO_BG_FADE_OUT)
    // Defer resetting active voices and suspending the context until the logarithmic fade reaches silence.
    this.bgTimer = setTimeout(() => {
      if (!this.backgrounded || this.disposed) return
      this.crashes.reset()
      this.sweepScrapes(true, false)
      void context.suspend().catch(() => {})
    }, AUDIO_BG_FADE_OUT * 1000 + 80)
  }
  private returnFromBackground(): void {
    if (this.disposed) return
    const wasBackgrounded = this.backgrounded
    this.backgrounded = false
    clearTimeout(this.bgTimer)
    this.score?.synth.setLevel(1, AUDIO_BG_FADE_IN)
    this.levelSpeech(AUDIO_BG_FADE_IN / 4)
    // Back on a page the player had paused: speech needs its clock again.
    this.syncPausedClock()
    const context = this.context
    if (!context || !this.master || this.paused || this.silenced) return
    const rise = () => {
      if (this.paused || this.backgrounded || this.disposed || !this.master) return
      const target = muted.value ? 0 : masterVolume.value
      scheduleMasterFadeIn(this.master.gain, context.currentTime, target, AUDIO_BG_FADE_IN)
    }
    if (context.state === 'running') {
      this.offResumeState?.(); this.offResumeState = undefined
      if (wasBackgrounded) rise()
      return
    }
    this.waitRunning(context, rise)
    void context.resume().catch(() => {})
  }
  private waitRunning(context: AudioContext, onRunning: () => void): void {
    this.offResumeState?.()
    const ran = () => {
      if (context.state !== 'running') return
      this.offResumeState?.(); this.offResumeState = undefined
      onRunning()
    }
    this.offResumeState = () => context.removeEventListener('statechange', ran)
    context.addEventListener('statechange', ran)
  }
  private readonly onVisibility = () => {
    if (document.hidden) this.fadeToBackground()
    else this.returnFromBackground()
  }
  /** True until sound has started: the browser is waiting for a first tap or key press. */
  get waitingForGesture(): boolean { return !this.context && !this.disposed }
  get state(): AudioContextState | 'locked' { return this.context?.state ?? 'locked' }
  /**
   * Level of the final output over the last 2048 samples, in dBFS (RMS). -Infinity while
   * locked or silent. For checks and the audition page; it costs nothing until it is read.
   */
  get outputLevel(): number {
    if (!this.meter || !this.meterData) return -Infinity
    this.meter.getFloatTimeDomainData(this.meterData)
    let sum = 0
    for (const sample of this.meterData) sum += sample * sample
    return 10 * Math.log10(sum / this.meterData.length)
  }
  /** On iPhone, play through the ring/silent switch only while the game has sound to play (unlock.ts). */
  private declareSession(): void { declareAudioSession(playOnSilent.value && !muted.value && masterVolume.value > 0) }
  get isMuted(): boolean { return muted.value }
  setMuted(value: boolean): void { params.set(muted.def.id, value) }

  /**
   * Called from the first click or key press, which must stay cheap: it is often the tap
   * that enters a world. The context and the whole graph are built earlier, in idle time
   * while the page loads (`prepare`), so the gesture only resumes the context, which Safari
   * requires to happen inside it. If no idle time came first, the context is created here
   * and the graph is built just after the gesture, a step at a time. `context` is published
   * only once it is running with a complete graph, so nothing else sees a half-built mix
   * and nothing schedules onto a suspended clock.
   */
  unlock(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.context) return this.paused || this.silenced ? Promise.resolve() : this.context.resume()
    return this.unlocking ??= this.start().finally(() => { if (!this.context) this.unlocking = undefined })
  }
  private unlocking?: Promise<void>
  /** A context made ahead of the gesture, still suspended, and the graph being built on it. */
  private pending?: AudioContext
  private graph?: Promise<void>
  /**
   * Main-thread milliseconds of the first unlock, for the performance lane: `gesture` is what
   * the tap itself pays, `score` and `voices` are graph building (in idle time when `ahead`).
   */
  readonly unlockCost = { gesture: 0, voices: 0, score: 0, ahead: false }
  /** Build the suspended context and graph before any gesture. Safe to call more than once. */
  prepare(): void {
    if (this.disposed || this.context || this.pending || this.unlocking) return
    const context = audioContext()
    if (!context) return
    this.pending = context
    this.unlockCost.ahead = true
    this.graph = this.buildGraph(context)
    // Some browsers let a site play without a gesture (one the visitor uses often, an installed
    // app), and a context made after a gesture starts running. Do not assume it is blocked.
    // The state can turn to running a moment after creation, so watch it as well as reading it.
    const allowed = () => {
      if (this.context || this.disposed) {
        this.offPrepareState?.(); this.offPrepareState = undefined
        return
      }
      if (context.state === 'running') {
        this.offPrepareState?.(); this.offPrepareState = undefined
        void this.unlock().catch(error => this.errors.push(String(error)))
      }
    }
    this.offPrepareState?.()
    this.offPrepareState = () => context.removeEventListener('statechange', allowed)
    context.addEventListener('statechange', allowed)
    allowed()
  }
  private async start(): Promise<void> {
    const mark = performance.now()
    const context = this.pending ??= audioContext()
    if (!context) return
    void context.resume().catch(() => {})
    this.unlockCost.gesture = performance.now() - mark
    await (this.graph ??= this.buildGraph(context))
    // Wait for the clock to run. If this was not a gesture the browser accepts (a touch going
    // down, or no gesture yet), the next one resumes the context and this carries on.
    if (context.state !== 'running' && !this.disposed) await new Promise<void>(resolve => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        context.removeEventListener('statechange', check)
        if (this.offStartState === done) this.offStartState = undefined
        resolve()
      }
      const check = () => { if (context.state === 'running' || this.disposed) done() }
      this.offStartState?.()
      this.offStartState = done
      context.addEventListener('statechange', check)
    })
    this.offPrepareState?.(); this.offPrepareState = undefined
    if (this.disposed) return
    this.context = context; this.pending = undefined
    this.syncMix()
    // Arriving sound fades in from silence: the whole mix over a few seconds, the score slower.
    const now = context.currentTime, master = this.master!.gain
    master.cancelScheduledValues(now); master.setValueAtTime(0, now)
    // Nothing to download, so the lobby has music from the first gesture.
    this.score?.setActive(true, Math.max(crossfade.value, ARRIVAL_SCORE_FADE))
    const bang = this.pendingBang
    this.pendingBang = undefined
    if (!(bang?.stillOpening() && this.beginIfRunning(bang.seconds, false)) && !this.paused) {
      master.linearRampToValueAtTime(muted.value ? 0 : masterVolume.value, now + ARRIVAL_FADE)
    }
    markSoundStarted()
  }
  private pendingBang?: { seconds: number; stillOpening: () => boolean }
  /** When the Big Bang's sound was scheduled to be heard on the audio and page clocks. */
  bangAt?: { context: number; page: number }

  /** Arm the opening while the tap gate owns the veil. */
  begin(popSeconds: number, stillOpening: () => boolean): Promise<void> {
    if (this.disposed || this.bangAt || !stillOpening()) return Promise.resolve()
    if (this.context) {
      this.beginIfRunning(popSeconds)
      return Promise.resolve()
    }
    this.pendingBang = { seconds: popSeconds, stillOpening }
    return this.unlock()
  }

  /** Schedule at the reveal without queuing audio that could arrive after the opening. */
  beginIfRunning(popSeconds: number, smoothScore = true): boolean {
    const context = this.context, master = this.master?.gain, score = this.score
    if (this.bangAt || this.disposed || this.paused || this.backgrounded || this.enabled || this.loadingHolds > 0 ||
        this.silenced || this.musicSilenced || context?.state !== 'running' || !master || !score ||
        !Number.isFinite(popSeconds) || popSeconds <= 0) return false
    const now = context.currentTime
    const latency = Math.min(0.1, Math.max(0, context.outputLatency || context.baseLatency || 0))
    const start = now + Math.max(0.01, BANG_FRAME - latency)
    // The lobby may already be fading in. Hold its current level and reach full gain
    // by the first frame without a discontinuity in the speaker gain.
    holdGain(master, now)
    master.linearRampToValueAtTime(masterVolume.value, start)
    score.synth.bang(start, start + popSeconds, smoothScore)
    this.bangAt = { context: start + latency, page: performance.now() + (start + latency - now) * 1000 }
    return true
  }
  /** Forget a Big Bang start that did not happen in time: sound arriving later fades in as usual. */
  cancelBegin(): void { this.pendingBang = undefined }
  /** The mix, in three steps with the page given a turn between them so no frame is held up. */
  private async buildGraph(context: AudioContext): Promise<void> {
    let mark = performance.now()
    const lap = () => { const now = performance.now(), took = now - mark; mark = now; return took }
    const breathe = async () => { await new Promise<void>(resolve => setTimeout(resolve)); mark = performance.now() }
    await breathe(); if (this.disposed || this.pending !== context) return
    const limiter = context.createDynamicsCompressor()
    limiter.threshold.value = -6; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = .003; limiter.release.value = .15
    const ceiling=context.createWaveShaper(),curve=new Float32Array(4097)
    for(let i=0;i<curve.length;i++){const x=i/(curve.length-1)*2-1,a=Math.abs(x);curve[i]=Math.sign(x)*(a<=.8?a:.8+.15*(1-Math.exp(-(a-.8)/.15)))}
    ceiling.curve=curve;ceiling.oversample=deviceClassSync()!=='desktop'?'none':'2x'
    this.submerge = context.createBiquadFilter(); this.submerge.type = 'lowpass'; this.submerge.frequency.value = clampAudioHz(context, 20000, 1)
    kRate(this.submerge.frequency, this.submerge.Q) // glided on entering and leaving water; see kRate.ts
    this.meter = context.createAnalyser(); this.meter.fftSize = 2048; this.meterData = new Float32Array(this.meter.fftSize)
    // Silent until the arrival fade raises it (start). The graph may be built on a clock that is
    // already running (a key or tap during loading), and nothing may sound at full level meanwhile.
    this.master = context.createGain(); this.master.gain.value = 0
    this.master.connect(limiter).connect(ceiling)
    // Room voice joins at the limiter, beside master and not through it (#966): master's gain is
    // the arrival, pause and background fade, and a paused player still hears the room. Speech
    // keeps the limiter, the ceiling, the meter and the loading hold.
    this.speechBus = context.createGain(); this.speechBus.gain.value = this.silenced || this.backgrounded ? 0 : masterVolume.value
    this.speechBus.connect(limiter)
    this.speechNear = context.createGain(); this.speechInWorld = undefined; this.routeSpeech()
    this.connectLoadingOutput(context, ceiling, this.meter)
    this.worldOut = context.createGain(); this.worldOut.connect(this.submerge).connect(this.master)
    this.music = context.createGain(); this.music.gain.value = musicMuted.value ? 0 : musicVolume.value * (this.enabled ? 1 : LOBBY_LIFT)
    this.labMusic = context.createGain(); this.labMusic.gain.value = this.labDucked ? 0 : 1
    this.music.connect(this.labMusic).connect(this.worldOut)
    this.effects = context.createGain(); this.effects.connect(this.worldOut)
    this.airMix = new AtmosphericMix(context, this.worldOut)
    this.vehicleImpactCeiling = createImpactCeiling(context, this.effects)
    this.cueBus = context.createGain(); this.cueBus.connect(this.worldOut)
    this.uiCueBus = context.createGain(); this.uiCueBus.connect(this.master)
    this.worldBus = context.createGain(); this.worldBus.connect(this.airMix.filter)
    this.remoteBus = context.createGain(); this.remoteBus.connect(this.airMix.filter)
    // The score first: it is what the lobby plays, so it should be the first thing ready.
    this.scoreBus = context.createGain()
    this.scoreBus.connect(this.music)
    this.score = new Score(context, this.scoreBus, scoreSeed.value || worldSeed.value)
    this.score.setMatch(this.match)
    this.unlockCost.score = lap()
    await breathe(); if (this.disposed || this.pending !== context) return
    // The player's own motor has no volume slider: its bus sits at unity and carries only the dip
    // under speech (#854), applied here once, ahead of both the output and the cavern send.
    this.engineBus = context.createGain(); this.engineBus.gain.value = this.duck(); this.engineBus.connect(this.worldOut)
    this.engine = new Engine(context, this.engineBus)
    this.cavernAcoustics = new CavernAcoustics(context, this.worldOut, this.engine.noise)
    this.engineBus.connect(this.cavernAcoustics.input)
    this.effects.connect(this.cavernAcoustics.input)
    this.remoteBus.connect(this.cavernAcoustics.input)
    this.speechInWorld = undefined; this.routeSpeech() // the cavern send exists only from here
    this.world = new WorldAudio(context, this.worldBus, this.engine.noise)
    this.biomeAmbience = new BiomeAmbience(context, this.worldBus, this.engine.noise)
    this.planetaryBeds = new PlanetaryMicroBeds(context, this.worldBus, this.engine.noise, worldSeed.value)
    this.ambientBus = context.createGain(); this.ambientBus.gain.value = this.duck(); this.ambientBus.connect(this.worldOut)
    this.weatherWind = new WeatherWind(context, this.ambientBus)
    this.landmark = new LandmarkVoice(context, this.ambientBus)
    this.portVoice = new PortVoice(context, this.effects)
    this.baseHum = new BaseHumVoice(context, this.ambientBus, this.engine.noise)
    this.stopCreatureSounds?.()
    this.stopCreatureSounds = onCreatureSound((kind, x, y, z, knock) => this.creatureSound(kind, x, y, z, knock))
    this.stopYetis?.()
    this.stopYetis = onYetiPhrase({ phrase: phrase => this.yetiPhrase(phrase), cancel: speaker => this.yetis.stop(speaker) })
    this.unlockCost.voices = lap()
  }
  /** Release every node of the mix. The context itself is closed by the caller. */
  private dropGraph(): void {
    this.terrain?.alienBase?.silence()
    this.resetFireMix()
    this.stopCreatureSounds?.(); this.stopCreatureSounds = undefined
    this.stopYetis?.(); this.stopYetis = undefined; this.yetis?.stopAll()
    if (this.loadingGain) {
      this.loadingGain.context.removeEventListener('statechange', this.onLoadingClockChange)
      this.loadingGain.disconnect()
      this.loadingGain = undefined
    }
    this.ambience?.dispose(); this.ambience = undefined
    for (const voice of [...this.materializing.values()]) voice.stop()
    for (const source of this.voices) { try { source.stop() } catch { /* already stopped */ } }
    for(const stop of [...this.cueStops])stop()
    this.scrapes.clear();this.contacts.reset()
    for(const voice of this.remote.values()){voice.engine.dispose(true);voice.panner.disconnect()}
    this.remote.clear();this.events.clear();this.world?.dispose();this.biomeAmbience?.dispose();this.biomeAmbience=undefined;this.planetaryBeds?.dispose();this.planetaryBeds=undefined;this.weatherWind?.dispose();this.weatherWind=undefined;this.landmark?.dispose();this.landmark=undefined;this.portVoice?.dispose();this.portVoice=undefined;this.song?.dispose();this.song=undefined;this.chime?.dispose();this.chime=undefined;this.harp?.dispose();this.harp=undefined;this.drum?.dispose();this.drum=undefined;this.baseHum?.dispose();this.baseHum=undefined;this.score?.dispose();this.score=undefined;this.submerge?.disconnect();this.submerge=undefined;this.meter?.disconnect();this.meter=undefined
    this.drops?.dispose(); this.drops = undefined
    this.engine?.dispose(true); this.engine=undefined; this.world=undefined
    this.cavernAcoustics?.dispose(); this.cavernAcoustics=undefined
    this.vehicleImpactCeiling?.dispose(); this.vehicleImpactCeiling=undefined
    this.speechBus?.disconnect(); this.speechBus = undefined; this.speechCount = 0
    this.speechNear?.disconnect(); this.speechNear = undefined
    this.speechWater?.disconnect(); this.speechWater = undefined
    for(const bus of [this.master,this.worldOut,this.music,this.labMusic,this.effects,this.engineBus,this.ambientBus,this.cueBus,this.uiCueBus,this.worldBus,this.remoteBus])bus?.disconnect()
    this.master=this.worldOut=this.music=this.labMusic=this.effects=this.engineBus=this.ambientBus=this.cueBus=this.uiCueBus=this.worldBus=this.remoteBus=undefined
    if (this.acoustics) {
      this.acoustics.cavernEnclosure = 0; this.acoustics.cavernScale = 0; this.acoustics.windAtten = 1
      this.acoustics.reverbWet = 0; this.acoustics.ventProx = 0; this.acoustics.seaCaveEnclosure = 0
    }
    this.submergeDepth = 0
    this.submergeAt = NaN
    this.lastSubmergeDepth = NaN
    this.airMix?.dispose(); this.airMix = undefined
    this.voices.clear()
  }
  /** Resolves once the first unlock has built the mix. Nothing is downloaded or decoded. */
  async ready(): Promise<void> { await this.unlocking }
  /** The score plays in the lobby and in play alike; it hears which through `enabled`. */
  setLobbyVisible(visible: boolean): void {
    if (!visible) return
    // Back in the lobby the visit is over: the next world entry tells its title again (#848).
    this.announcedTitle = null; this.toldTitle = null
    this.rollingSample = undefined
    this.stopRoomArrival?.()
    this.ambience?.dispose(); this.ambience = undefined; this.marineAt = -Infinity
    if (this.loadingHolds === 0) this.score?.resetDescent()
    this.clearWorldStateForLobby()
  }
  /** Unmuffle the master lowpass and silence world voices immediately on returning to the Lobby. */
  private clearWorldStateForLobby(): void {
    this.terrain?.alienBase?.silence()
    this.submergeDepth = 0
    this.lavaNear = 0
    this.shoreNear = 0
    this.waterfallNear = 0
    this.nextSpatial = 0
    if (this.ascentAmbience) this.ascentAmbience.active = false
    const now = this.context?.currentTime
    if (now === undefined) return
    this.submergeAt = now
    if (this.submerge && this.lastSubmergeDepth !== 0) {
      this.lastSubmergeDepth = 0
      this.sink(0, now)
    }
    this.airMix?.update(undefined, now)
    if (this.score?.mood) this.score.mood.depth = 0
    if (!this.enabled) {
      this.yetis?.stopAll()
      this.engine?.update(this.motion, false, now, 1)
      if (this.remote) for (const voice of this.remote.values()) voice.engine.update(this.remoteMotion ?? this.motion, false, now)
      this.world?.update(0, false, undefined, now)
      this.biomeAmbience?.update('lobby', 0, 0, 0, false, 0, now)
      this.weatherWind?.update(this.position, this.rotation, now, false, undefined, 0)
      if (this.planetaryBeds) {
        const pi = this.planetaryBedInput
        pi.biome = 'lobby'; pi.wind = 0; pi.lavaProximity = 0; pi.hearthProximity = 0; pi.submerged = 0; pi.enabled = false
        this.planetaryBeds.update(pi, now)
        this.planetaryBeds.reseed(worldSeed.value)
      }
      this.landmark?.update(landmarkResonance, this.position, this.rotation, false, now, 0, 1)
      this.portVoice?.update(portSound, this.position, this.rotation, false, now)
      this.song?.update(songStage.circles, this.position, false, now, dayNow())
      this.chime?.update(this.position, false, now, dayNow())
      this.stopDuet()
      this.drops?.dispose()
      if (this.baseHumSample) this.baseHum?.update(this.baseHumSample, this.position, this.rotation, false, now, 0, 1)
      this.cavernAcoustics?.update(0, 0, 0, false, 0, now)
    }
  }
  private descentWhoosh?: DescentWhoosh
  /** Fade every speaker path, including the score's sustained oscillators, before world loading can block frames. */
  /**
   * With `descentSeconds` (a dive into a world) and the warp preview on, the first hold fades
   * over the dive instead (issue 453): the score slows and dims (Score.beginDescent), a whoosh
   * plays, and the speaker gain reaches exact zero at `now + descentSeconds`, all scheduled now
   * on the audio clock. With no options, or with the clock stopped, it is the 0.12 s cut.
   */
  holdLoadingAudio(options?: { descentSeconds?: number }): () => void {
    if (++this.loadingHolds === 1) {
      this.rollingSample = undefined
      this.score?.resetTravel?.()
      this.stopRoomArrival?.()
      this.endHorns()
      if (!this.warpLoadingOutput(options?.descentSeconds)) this.fadeLoadingOutput(0, .12)
      this.sweepScrapes(true)
      for (const listener of this.loadingListeners) listener(true)
    }
    let released = false
    return () => {
      if (released) return
      released = true
      if (--this.loadingHolds === 0) {
        // The output is silent here, so the score returns to its plain self unheard.
        this.descentWhoosh?.cut(0); this.score?.resetDescent()
        this.fadeLoadingOutput(1, .45)
        for (const listener of this.loadingListeners) listener(false)
      }
    }
  }
  /**
   * A dive skipped by a tap or a key: silence within 0.12 s on the audio clock, whoosh included,
   * before the world's building can block a frame. Nothing happens unless a hold is in place.
   */
  cutLoadingFade(): void {
    if (this.loadingHolds === 0) return
    this.fadeLoadingOutput(0, .12)
    this.descentWhoosh?.cut(.12)
  }
  /** The dive's fade, if it can run: every ramp and stop scheduled now. False leaves the plain cut to the caller. */
  private warpLoadingOutput(seconds?: number): boolean {
    const output = this.loadingGain, context = this.context
    if (!seconds || !(seconds > 0) || !descentWarp.value || !output || !context || this.disposed || this.paused || this.silenced || context.state !== 'running') return false
    const now = output.context.currentTime, end = now + seconds
    const fadeOutStart = Math.max(now, end - .2)
    holdGain(output.gain, now)
    // A deferred join can hand the flight a silent output. Bring it up under the start
    // of the whoosh and hold it there until the existing end fade.
    output.gain.linearRampToValueAtTime(1, Math.min(now + .12, fadeOutStart))
    output.gain.setValueAtTime(1, fadeOutStart)
    output.gain.linearRampToValueAtTime(0, end)
    this.score?.beginDescent(seconds)
    if (this.uiCueBus && cuesVolume.value > 0 && this.cueStops.size < TRANSIENT_LIMIT) {
      this.descentWhoosh?.stop()
      // White noise: the band sweeps to 2.4 kHz, where the engine's red noise has almost nothing.
      const whoosh = this.descentWhoosh = synthDescentWhoosh(context, this.uiCueBus, whiteBuffer(context), seconds, () => {
        this.cueStops.delete(whoosh.stop); if (this.descentWhoosh === whoosh) this.descentWhoosh = undefined
      })
      this.cueStops.add(whoosh.stop)
    }
    return true
  }
  /** HTML media speakers used for voice diagnostics bypass the game mix and must follow the same hold. */
  onLoadingAudioChange(listener: (held: boolean) => void): () => void {
    this.loadingListeners.add(listener)
    listener(this.loadingHolds > 0)
    return () => this.loadingListeners.delete(listener)
  }
  private connectLoadingOutput(context: AudioContext, mix: AudioNode, meter: AnalyserNode): void {
    const output = this.loadingGain = context.createGain()
    output.gain.value = this.loadingHolds > 0 ? 0 : 1
    mix.connect(output)
    output.connect(context.destination)
    output.connect(meter)
    context.addEventListener('statechange', this.onLoadingClockChange)
  }
  // A clock suspended midway through the fade must resume silently while the hold still owns the output.
  private readonly onLoadingClockChange = (): void => {
    if (this.loadingHolds > 0) this.fadeLoadingOutput(0, 0)
  }
  private fadeLoadingOutput(level: number, seconds: number): void {
    const output = this.loadingGain
    if (!output) return
    const now = output.context.currentTime
    holdGain(output.gain, now)
    if (seconds === 0 || (level === 0 && output.context.state !== 'running')) output.gain.setValueAtTime(level, now)
    else output.gain.linearRampToValueAtTime(level, now + seconds)
  }
  private paused = false
  private pauseTimer?: ReturnType<typeof setTimeout>
  /**
   * Muted (or the master at zero): after the fade the clock stops, as for a pause, so the
   * worklets, engine voices and panners use no processor time. Unmuting starts it again.
   */
  private get silenced(): boolean { return muted.value || masterVolume.value <= 0 }
  /** The music is off: after its fade the score and all its instruments are taken down. */
  private get musicSilenced(): boolean { return musicMuted.value || musicVolume.value <= 0 }
  /**
   * Called with a world composition's title when it becomes audible (#848): once per visit to a
   * themed world, when its music is first heard. Unmuting later does not repeat it. Never in the lobby.
   */
  onNowPlaying?: (title: string) => void
  private announcedTitle: string | null = null
  /** The last title told to the player this visit: a mute toggle must not tell them again. */
  private toldTitle: string | null = null
  /** The composition the player can hear now, or null. */
  get nowPlaying(): string | null { return this.announcedTitle }
  private syncNowPlaying(): void {
    const title = this.enabled && !this.silenced && !this.musicSilenced && this.context?.state === 'running' ? this.score?.worldTitle ?? null : null
    if (title === this.announcedTitle) return
    this.announcedTitle = title
    if (!title || title === this.toldTitle) return
    this.toldTitle = title
    if (nowPlayingTitle.value) this.onNowPlaying?.(title)
  }
  /** True while the clock is stopped because sound is muted (not paused). */
  private hushed = false
  private hushTimer?: ReturnType<typeof setTimeout>
  private scoreTimer?: ReturnType<typeof setTimeout>
  get isPaused(): boolean { return this.paused }
  /** Where received speech plays: beside master, so the pause fade does not silence it (#966). */
  private speechBus?: GainNode
  /** Every Nearby voice leaves through here, on its way to speechBus. Everyone voices go there directly. */
  private speechNear?: GainNode
  /** The water between a Nearby voice and the listener, while audio.voiceWorld is on (#868). */
  private speechWater?: BiquadFilterNode
  /** The setting speechNear is wired for: undefined until routed. */
  private speechInWorld?: boolean
  /** Speech streams attached now (attachSpeech). */
  private speechCount = 0
  /**
   * Send Nearby speech through the world (audio.voiceWorld, the default), or straight to the speech
   * bus when the player switched that off. Through the world means a lowpass that closes with the
   * listener's own depth under a liquid (sinkSpeech), and the cavern's reverberation (#868). It has
   * its own lowpass, beside the world's, because the world's output ends at master, which a pause
   * fades to silence while voice goes on (#966). The cave's reverberation does end there, so a
   * paused player hears the voice without the ring.
   */
  private routeSpeech(): void {
    const near = this.speechNear, bus = this.speechBus
    if (!near || !bus) return
    const world = voiceWorld.value === true
    if (world === this.speechInWorld) return
    this.speechInWorld = world
    near.disconnect()
    this.speechWater?.disconnect(); this.speechWater = undefined
    if (!world) { near.connect(bus); return }
    const context = near.context, water = this.speechWater = context.createBiquadFilter()
    water.type = 'lowpass'; water.frequency.value = clampAudioHz(context, 20000, 1)
    kRate(water.frequency)
    sinkSpeech(water, this.submergeDepth, context.currentTime)
    near.connect(water).connect(bus)
    if (this.cavernAcoustics) near.connect(this.cavernAcoustics.input)
  }
  /** Close the world's lowpass, and the Nearby voices' own when they have one, to this depth. */
  private sink(depth: number, now: number): void {
    applySubmerge(this.submerge!, depth, now)
    if (this.speechWater) sinkSpeech(this.speechWater, depth, now)
  }
  /**
   * The player's own pause keeps voice (#966). Speech plays on the audio clock, so while the page
   * is visible and someone's speech is attached, a pause fades the game to silence but leaves the
   * clock running. With nobody attached the clock stops, as it always did. A hidden page stops it
   * whoever is attached (the microphone stops then too), and so does the game's own mute.
   */
  private get speechHoldsClock(): boolean { return this.speechCount > 0 && !this.backgrounded && !this.silenced }
  /** Paused, and something the clock rule reads has changed: start or stop the clock to match. */
  private syncPausedClock(): void {
    const context = this.context
    if (!context || !this.paused || this.disposed) return
    if (this.speechHoldsClock) { if (context.state !== 'running') void context.resume().catch(() => {}) }
    // A pause still fading stops the clock itself when its fade is done.
    else if (context.state === 'running' && this.pauseTimer === undefined) void context.suspend().catch(() => {})
  }
  /** Speech follows the master volume and the game mute, paused or not, and fades out with a hidden page. */
  private levelSpeech(tau: number): void {
    const bus = this.speechBus
    if (!bus) return
    const now = bus.context.currentTime
    holdGain(bus.gain, now)
    bus.gain.setTargetAtTime(this.silenced || this.backgrounded ? 0 : masterVolume.value, now, tau)
  }
  /**
   * The game is paused (a second Escape, or the tab went to the background): smoothly fade the
   * whole mix to silence with a logarithmic curve, then stop the audio clock so worklets use
   * no processor time (#543). Active voices glide down with the master bus instead of cutting off.
   */
  pause(seconds = AUDIO_BG_FADE_OUT): void {
    if (this.paused || this.disposed) return
    this.paused = true
    this.stopDuet()
    this.fireMixAt = undefined
    this.endHorns()
    this.offResumeState?.(); this.offResumeState = undefined
    this.rollingSample = undefined
    this.score?.resetTravel?.()
    this.stopRoomArrival?.()
    clearTimeout(this.bgTimer)
    clearTimeout(this.pauseTimer)
    const context = this.context
    if (!context || !this.master) {
      this.crashes.reset(); this.sweepScrapes(true, true)
      return
    }
    const now = context.currentTime
    scheduleMasterFadeOut(this.master.gain, now, seconds)
    if (seconds <= 0) {
      this.pauseTimer = undefined
      this.crashes.reset(); this.sweepScrapes(true, true)
      this.syncPausedClock()
      return
    }
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = undefined
      if (!this.paused || this.disposed) return
      this.crashes.reset(); this.sweepScrapes(true, false)
      this.syncPausedClock()
    }, seconds * 1000 + 80)
  }
  /** Back from a pause: start the clock, then smoothly bring the mix up from silence (#543). */
  resume(seconds = AUDIO_BG_FADE_IN): void {
    if (!this.paused || this.disposed) return
    this.paused = false; clearTimeout(this.pauseTimer); this.pauseTimer = undefined
    const context = this.context
    if (!context || !this.master) return
    // Muted in the last moment of a pause that kept the clock for speech: the clock stops here.
    if (this.silenced) { this.hushed = true; void context.suspend()?.catch(() => {}); return }
    // Unmuting while paused leaves `hushed` from before the pause; clear it now so update() runs.
    this.hushed = false
    clearTimeout(this.hushTimer)
    const rise = () => {
      if (this.paused || this.backgrounded || this.disposed || !this.master) return
      // The clock may have run on through the pause for speech (#966).
      this.score?.pickUp?.()
      const now = context.currentTime
      this.master.gain.cancelScheduledValues(now); this.master.gain.setValueAtTime(0, now)
      scheduleMasterFadeIn(this.master.gain, now, muted.value ? 0 : masterVolume.value, seconds)
    }
    if (context.state === 'running') { this.offResumeState?.(); this.offResumeState = undefined; rise(); return }
    // Back from the background, iOS may refuse to restart the clock without a tap. The next tap
    // restarts it (onGesture), and the mix must rise then: it used to stay at the pause's silence
    // with the clock running, so the game was mute until the page was reloaded.
    this.waitRunning(context, rise)
    void context.resume().catch(() => {})
  }
  /** Stop the clock a moment after a mute (once the fade is done); start it on unmute. */
  private syncHush(): void {
    const context = this.context
    if (!context) return
    clearTimeout(this.hushTimer)
    if (this.paused) {
      if (!this.silenced) this.hushed = false
      // Muting lets speech reach silence first; unmuting starts the clock at once.
      if (this.silenced) this.hushTimer = setTimeout(() => this.syncPausedClock(), 200)
      else this.syncPausedClock()
      return
    }
    if (this.silenced) {
      this.stopDuet()
      this.endHorns()
      this.hushTimer = setTimeout(() => { if (this.silenced && !this.paused && !this.disposed) { this.hushed = true; void context.suspend()?.catch(() => {}) } }, 200)
    } else if (this.hushed || context.state !== 'running') {
      this.hushed = false
      void context.resume().catch(() => {})
    }
  }
  /**
   * Music off: once its gain has faded, dispose the score so its worklets and oscillators stop.
   * Music back on: a new score starts from its opening, fading in like an arrival.
   */
  private syncScore(): void {
    const context = this.context
    if (!context || !this.music) return
    clearTimeout(this.scoreTimer)
    if (this.musicSilenced) {
      if (this.score) this.scoreTimer = setTimeout(() => { if (!this.disposed && this.musicSilenced && this.score) { this.score.dispose(); this.score = undefined } }, 400)
    } else if (!this.score) {
      this.score = new Score(context, this.scoreBus!, scoreSeed.value || worldSeed.value)
      this.score.setMatch(this.match)
      this.score.setActive(true, crossfade.value)
    }
  }
  /** Whether the last mix was set for play or for the lobby. */
  private mixedFor = false
  /** The portal owns a temporary envelope separate from the player's music and master settings. */
  setLabAudioDuck(ducked: boolean): void {
    if (this.labDucked === ducked) return
    this.labDucked = ducked
    const node = this.labMusic
    if (!node || this.disposed) return
    const now = node.context.currentTime
    holdGain(node.gain, now)
    if (node.context.state !== 'running') {
      node.gain.setValueAtTime(ducked ? 0 : 1, now)
      return
    }
    node.gain.linearRampToValueAtTime(ducked ? 0 : 1, now + (ducked ? 0.32 : 0.45))
  }
  /** How present the loudest heard voice is, 0 none to 1 close or on Everyone (#854). */
  private speechPresence = 0
  /**
   * Room voice reports how present the speech the player hears is: 0 when nobody audible is
   * speaking, 1 for a voice at full level. Vehicles, the world and music step back by up to
   * audio.voiceDuck of 12 dB in proportion, and return when the speech ends.
   */
  setSpeechPresence(presence: number): void {
    const next = Number.isFinite(presence) ? Math.min(1, Math.max(0, presence)) : 0
    if (next === this.speechPresence) return
    const rising = next > this.speechPresence
    this.speechPresence = next
    const context = this.context
    if (!context || this.disposed) return
    const now = context.currentTime, time = rising ? duckSeconds(voiceDuckAttack.value, voiceDuckAttack.def.default) : duckSeconds(voiceDuckRelease.value, voiceDuckRelease.def.default), duck = this.duck()
    // No holdGain here: where it has to read gain.value it can jump to a stale level, at every phrase.
    // Entering a world while a friend talks: the louder lobby score still fades out as slowly as in syncMusicLevel.
    this.music!.gain.setTargetAtTime(this.musicLevel(), now, now < this.entryFadeUntil ? Math.max(time, MUSIC_ENTRY_TIME) : time)
    this.effects!.gain.setTargetAtTime(effectsVolume.value * duck, now, time)
    this.engineBus?.gain.setTargetAtTime(duck, now, time)
    // Gameplay cues dip; interface cues have their own bus and stay at full level.
    this.cueBus?.gain.setTargetAtTime(cuesVolume.value * duck, now, time)
    this.ambientBus?.gain.setTargetAtTime(duck, now, time)
    this.worldBus!.gain.setTargetAtTime(worldVolume.value * duck, now, time)
    this.remoteBus!.gain.setTargetAtTime(remoteVolume.value * duck, now, time)
  }
  /** The gain the dipped buses are multiplied by right now. */
  private duck(): number {
    const depth = Number.isFinite(voiceDuck.value) ? Math.min(1, Math.max(0, voiceDuck.value)) : 0
    return 10 ** (-(depth * DUCK_MAX_DB * this.speechPresence) / 20)
  }
  private fireMixAt?: number
  private entryFadeUntil = 0
  private fireMix = 0
  private listeningAtFire = false

  private resetFireMix(): void {
    this.fireMix = 0
    this.listeningAtFire = false
    this.fireMixAt = undefined
  }

  /**
   * The score's level under the dip for a singer nearby and the one for heard speech (#854). Only the
   * deeper of the two applies: a friend talking at a fire must not push the music down twice.
   */
  private musicLevel(): number {
    if (this.musicSilenced) return 0
    const song = this.enabled ? 10 ** (-this.fireMix * songMusicDip.value / 20) : 1
    return musicVolume.value * Math.min(this.duck(), song) * (this.enabled ? 1 : LOBBY_LIFT)
  }

  private syncMusicLevel(now: number): void {
    if (!this.enabled || this.musicSilenced) this.resetFireMix()
    // The link can start beside a singer. Let the louder lobby score settle first.
    if (this.enabled && !this.mixedFor) this.entryFadeUntil = now + 3
    holdGain(this.music!.gain, now)
    this.music!.gain.setTargetAtTime(this.musicLevel(), now, this.mixedFor === this.enabled ? 0.03 : MUSIC_ENTRY_TIME)
    this.mixedFor = this.enabled
  }

  private stopDuet(): void {
    this.harp?.silence()
    this.drum?.silence()
  }

  /** Once per frame: the Yetis at their fire and the Chime, and the one dip in the score for either. */
  private updateSingers(now: number, submerged: number, transmission: number): void {
    const hear = this.enabled && submerged <= 0 && songVolume.value > 0 && worldVolume.value > 0
    if (hear && this.context && this.ambientBus) {
      // The first singer can arrive well after the fire lights. Wait for a seat
      // before building the voices, even if the listener arrived at dusk.
      if (!this.song && songStage.circles.some(vocalCircle)) {
        this.song = new SongVoice(this.context, this.ambientBus, this.engine?.noise)
      }
      if (!this.chime && chimeStage.present) this.chime = new ChimeSong(this.context, this.ambientBus)
      if (!this.harp && harpStage.part?.notes.length) this.harp = new HarpVoice(this.context, this.ambientBus)
      if (!this.drum && drumStage.part?.notes.length) this.drum = new HarpVoice(this.context, this.ambientBus, drumStage)
      if (!this.drops && dropStage.circle) this.drops = new DropVoice(this.context, this.ambientBus)
    }
    if (!this.song && !this.chime && !this.harp && !this.drum && !this.drops) return
    const room = dayNow(), size = this.worldSize()
    this.song?.update(songStage.circles, this.position, hear, now, room, worldVolume.value, transmission, size)
    this.chime?.update(this.position, hear && !this.silenced, now, room, worldVolume.value, transmission, size, this.motion.throttle)
    const play = hear && !this.silenced && !this.backgrounded && !this.paused && this.context?.state === 'running'
    this.harp?.update(this.position, play, now, worldVolume.value, transmission, size)
    this.drum?.update(this.position, play, now, worldVolume.value, transmission, size)
    const level = hear && !this.silenced ? songVolume.value * worldVolume.value : 0
    this.drops?.update(this.position, level, room, size, transmission)
    this.followFireSong(now, !!this.song?.nearby || !!this.chime?.nearby || !!this.harp?.nearby || !!this.drum?.nearby || !!this.drops?.nearby)
  }

  /** Fade over two seconds of play. A pause may leave the audio clock running for chat. */
  private followFireSong(now: number, nearby: boolean): void {
    if (!this.enabled || this.musicSilenced || !this.music) return this.resetFireMix()
    if (now < this.entryFadeUntil) return
    // Separate arrival and departure speeds keep a crawling buggy from rocking the mix.
    this.listeningAtFire = nearby && this.motion.speed < (this.listeningAtFire ? 3 : 1)
    const dt = Math.max(0, now - (this.fireMixAt ?? now))
    this.fireMixAt = now
    const next = this.listeningAtFire ? Math.min(1, this.fireMix + dt / 2) : Math.max(0, this.fireMix - dt / 2)
    if (next === this.fireMix) return
    this.fireMix = next
    if (songMusicDip.value > 0) this.music.gain.setTargetAtTime(this.musicLevel(), now, .03)
  }

  private syncMix(): void {
    if (!this.context) return
    if (this.silenced || cuesVolume.value <= 0) this.stopRoomArrival?.()
    const now = this.context.currentTime
    // A pause or background fade owns the master gain until it ends; other buses follow their sliders.
    if (!this.paused && !this.backgrounded) {
      holdGain(this.master!.gain, now)
      this.master!.gain.setTargetAtTime(muted.value ? 0 : masterVolume.value, now, 0.03)
    }
    this.levelSpeech(0.03)
    this.routeSpeech()
    this.syncMusicLevel(now)
    // Speech the player hears keeps its dip through a settings change (setSpeechPresence).
    const duck = this.duck()
    this.syncHush(); this.syncScore()
    this.effects!.gain.setTargetAtTime(effectsVolume.value * duck, now, 0.03)
    this.engineBus?.gain.setTargetAtTime(duck, now, 0.03)
    this.ambientBus?.gain.setTargetAtTime(duck, now, 0.03)
    this.cueBus!.gain.setTargetAtTime(cuesVolume.value * duck,now,.03)
    this.uiCueBus!.gain.setTargetAtTime(cuesVolume.value,now,.03)
    this.worldBus!.gain.setTargetAtTime(worldVolume.value * duck,now,.03)
    this.remoteBus!.gain.setTargetAtTime(remoteVolume.value * duck,now,.03)
  }
  get voiceContext(): AudioContext | undefined { return this.context }
  /** Procedural UI sounds share the player's cue and master volume controls. */
  get cueOutput(): GainNode | undefined { return this.uiCueBus }

  /**
   * Spatial speech uses the game listener, and passes through the world's water and caves when
   * audio.voiceWorld is on (routeSpeech). Global speech goes straight to the speech bus. Both
   * keep playing through the player's own pause (speechHoldsClock).
   * Pass muted=true to silence either channel. A missing position also silences spatial speech.
   */
  attachSpeech(stream: MediaStream) {
    const context = this.context
    const bus = this.speechBus
    if (!context || !bus) return
    this.speechCount++
    this.syncPausedClock()
    let attached = true
    const source = context.createMediaStreamSource(stream)
    // Chromium can leave a received track silent in Web Audio until a media element
    // consumes it (crbug.com/933677). The element stays muted in both channels.
    const playback = new Audio()
    playback.muted = true
    playback.srcObject = stream
    void playback.play().catch(() => {})
    const gain = context.createGain()
    gain.gain.value = 0
    const panner = context.createPanner()
    panner.panningModel = panningModel()
    // Speech uses its own rolloff curve. The panner supplies direction only.
    panner.rolloffFactor = 0
    panner.connect(this.speechNear ?? bus)
    source.connect(gain)
    let routedChannel: VoiceChannel = 'spatial'
    let targetGain: number | undefined
    /** The distance factor last applied: 1 close or on Everyone, 0 silenced. */
    let presence = 0
    gain.connect(panner)
    // Who-is-talking marks (#852) read the received speech here, before distance and volume.
    // The analyser feeds nothing onward: it is a meter, not a route.
    const analyser = context.createAnalyser()
    analyser.fftSize = 256
    source.connect(analyser)
    const samples = new Float32Array(analyser.fftSize)

    return {
      /**
       * Mean square of the speech this listener can hear right now, 0 when it is silenced
       * (muted, voice volume zero, or a Nearby speaker out of range), so a mark never shows
       * someone talking whom the player cannot hear. The game's own mute and a master volume of
       * zero count too: they suspend the audio clock, and a stopped analyser keeps handing back
       * its last block, which would freeze a mark on.
       */
      level: (): number => {
        if (this.silenced || context.state !== 'running') return 0
        if (targetGain === undefined || targetGain < SPEECH_AUDIBLE_GAIN) return 0
        analyser.getFloatTimeDomainData(samples)
        let energy = 0
        for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i]
        return energy / samples.length
      },
      position: (point?: Position, channel: VoiceChannel = 'spatial', muted = false) => {
        const now = context.currentTime
        const listener = this.speechListener
        if (muted || voiceVolume.value === 0 || (channel === 'spatial' && (!point || !listener))) {
          if (targetGain !== undefined) {
            gain.gain.cancelScheduledValues(now)
            gain.gain.setValueAtTime(0, now)
            targetGain = undefined
          }
          presence = 0
          return
        }

        if (channel !== routedChannel) {
          gain.disconnect()
          gain.connect(channel === 'global' ? bus : panner)
          routedChannel = channel
        }

        let level = voiceVolume.value * SPEECH_MAX_GAIN
        const full = level
        if (channel === 'spatial' && point && listener) {
          if (!finitePos(point)) return
          const size = this.worldSize()
          const dx = wrapDelta(listener.x, point.x, size), dy = point.y - listener.y, dz = wrapDelta(listener.z, point.z, size)
          // Web Audio still listens at the camera for world sounds. Give it the direction heard from the speech listener.
          panner.positionX.value = this.position.x + dx
          panner.positionY.value = this.position.y + dy
          panner.positionZ.value = this.position.z + dz
          const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
          const tail = 1 - unit((distance - SPEECH_NEAR_DISTANCE) / (voiceRange.value - SPEECH_NEAR_DISTANCE))
          // Smoothstep gives both the near plateau and the outer edge a gentle slope.
          level *= tail * tail * (3 - 2 * tail)
        }
        presence = full > 0 ? level / full : 0
        if (level !== targetGain) {
          gain.gain.setTargetAtTime(level, now, SPEECH_GAIN_TIME)
          targetGain = level
        }
      },
      /** How present this voice is for the listener, 0 silenced to 1 at full level: scales the dip under speech (#854). */
      presence(): number { return targetGain === undefined ? 0 : presence },
      dispose: () => {
        playback.pause()
        playback.srcObject = null
        source.disconnect()
        analyser.disconnect()
        gain.disconnect()
        panner.disconnect()
        // Once per speaker, and never against a graph built after this one was dropped.
        if (!attached || this.speechBus !== bus) return
        attached = false
        this.speechCount--
        this.syncPausedClock()
      },
    }
  }

  private worldSize(): number {
    const size = this.terrain?.data?.size ?? this.terrain?.size ?? 0
    return Number.isFinite(size) && size > 0 ? size : 0
  }

  /** An animal link can follow a creature indefinitely. Nearby conversation stays with the driver (#1434). */
  private get speechListener(): Position | undefined {
    const here = this.camera?.userData?.animalLens ? this.local?.object.position : this.position
    return here && finitePos(here) ? here : undefined
  }

  /** Metres the room must allow for a speech listener away from the vehicle (Stationary or photo camera). */
  get listenerReach(): number {
    const own = this.local?.object.position, here = this.speechListener
    if (!own || !here || own === here || !finitePos(own)) return 0
    const size = this.worldSize()
    return Math.hypot(wrapDelta(here.x, own.x, size), own.y - here.y, wrapDelta(here.z, own.z, size))
  }

  private output(position?: Position, bus: AudioNode = this.effects!): { node: AudioNode; dispose: () => void } {
    if (!position || !finitePos(position)) return { node: bus, dispose() {} }
    const size = this.worldSize()
    const sx = size > 0 && Number.isFinite(this.position.x) ? nearestImage(position.x, this.position.x, size) : position.x
    const sz = size > 0 && Number.isFinite(this.position.z) ? nearestImage(position.z, this.position.z, size) : position.z
    const panner = this.context!.createPanner()
    panner.panningModel = panningModel(); panner.distanceModel = 'inverse'; panner.refDistance = CUE_NEAR; panner.maxDistance = 600; panner.rolloffFactor = 1
    panner.positionX.value = sx; panner.positionY.value = position.y; panner.positionZ.value = sz
    panner.connect(bus)
    return { node: panner, dispose: () => panner.disconnect() }
  }
  /** Move an `output` to where its sound is now, at its nearest image on a wrapping world. */
  private placePanner(node: AudioNode, at: Position): void {
    const panner = node as Partial<PannerNode>
    if (!panner.positionX || !panner.positionY || !panner.positionZ || !finitePos(at)) return
    const size = this.worldSize()
    panner.positionX.value = size > 0 && Number.isFinite(this.position.x) ? nearestImage(at.x, this.position.x, size) : at.x
    panner.positionY.value = at.y
    panner.positionZ.value = size > 0 && Number.isFinite(this.position.z) ? nearestImage(at.z, this.position.z, size) : at.z
  }
  /**
   * The tag beam, the tagged confirmation and a vehicle materializing. For materialize,
   * `options.seconds` stretches the building swoosh to the length of the spawn hold.
   */
  play(sound: Sound, position?: Position, options?: CueOptions): void {
    // Paused too: the clock can run through a pause for voice (speechHoldsClock), and the mix is silent.
    if (this.paused || this.loadingHolds > 0 || this.context?.state !== 'running' || this.cueStops.size >= ACTION_TRANSIENT_LIMIT) return
    // A tag beam near the listener is what the score hears as a chase. A tag counts for more.
    if (this.enabled && sound !== 'materialize') {
      let near = 1
      if (position && finitePos(position)) {
        const size = this.worldSize()
        const sx = size > 0 && Number.isFinite(this.position.x) ? nearestImage(position.x, this.position.x, size) : position.x
        const sz = size > 0 && Number.isFinite(this.position.z) ? nearestImage(position.z, this.position.z, size) : position.z
        const dx = sx - this.position.x, dy = position.y - this.position.y, dz = sz - this.position.z
        near = unit(1 - (Math.sqrt(dx * dx + dy * dy + dz * dz) - 40) * (1 / 360))
      }
      this.score?.combat((sound === 'laserHit' ? 0.3 : 0.14) * near)
    }
    // Inverse panning clamps at maxDistance. Distance alone cannot prove silence.
    if (position && effectsVolume.value <= 0 && this.effects?.gain.value === 0) return
    const output = this.output(position)
    // When the score plays a note for each tag beam, the beam ducks under it by about 9 dB:
    // the note carries the music, the beam still says where it came from. The tagged sound
    // stays at full level, since it is the confirmation.
    const duck = sound === 'laserShot' && !musicMuted.value && params.get('audio.score.tagNotes')?.value ? this.context.createGain() : null
    if (duck) { duck.gain.value = 0.35; duck.connect(output.node) }
    let stop: () => void
    stop = synthCue(this.context, duck ?? output.node, cueFor[sound], this.engine!.noise, () => { this.cueStops.delete(stop); duck?.disconnect(); output.dispose() }, options)
    this.cueStops.add(stop)
  }
  /** Called by the actual hop event, including nearby remote and bot hops. */
  zorbPulse(position: Position): void {
    if (this.disposed || this.paused || !this.enabled || this.context?.state !== 'running' || this.cueStops.size >= ACTION_TRANSIENT_LIMIT) return
    const output = this.output(position)
    let stop: () => void
    stop = synthZorbPulse(this.context, output.node, () => { this.cueStops.delete(stop); output.dispose() })
    this.cueStops.add(stop)
  }
  private stopRoomArrival?: () => void
  private revealingRoomArrival = false
  /** Play on an uncovered direct arrival. Keep the local materialization visual without its second sound. */
  roomArrival(reveal: () => void): void {
    this.startRoomArrival()
    this.revealingRoomArrival = true
    try { reveal() } catch (error) { this.stopRoomArrival?.(); throw error }
    finally { this.revealingRoomArrival = false }
  }

  private startRoomArrival(): void {
    const context = this.context, output = this.uiCueBus
    if (!output || context?.state !== 'running' || !this.enabled || this.loadingHolds > 0 ||
        this.disposed || this.paused || this.backgrounded || this.silenced || cuesVolume.value <= 0 || this.cueStops.size >= TRANSIENT_LIMIT) return
    this.stopRoomArrival?.()
    let stop: () => void
    try {
      stop = synthRoomArrival(context, output, whiteBuffer(context), () => {
        this.cueStops.delete(stop)
        this.stopRoomArrival = undefined
      })
    } catch (error) {
      this.errors.push(String(error))
      return
    }
    this.cueStops.add(stop)
    this.stopRoomArrival = stop
  }

  /** Follow the switch lifecycle; cancellation must not sound like a successful drop. */
  materialize(cue: 'materializeStart' | 'materializeRelease' | 'materializeCancel', position: Position, vehicle: object, holdSeconds?: number): void {
    const previous = this.materializing.get(vehicle)
    const expired = this.expiredCharges.delete(vehicle)
    if (cue === 'materializeCancel') { previous?.stop(); return }
    if (cue === 'materializeRelease' && !expired) { previous?.release(); return }
    previous?.stop()
    if (this.revealingRoomArrival && vehicle === this.local) return
    if (this.disposed || this.paused || !this.enabled || this.context?.state !== 'running' || this.cueStops.size >= ACTION_TRANSIENT_LIMIT) return
    const output = this.output(position)
    if (cue === 'materializeRelease') {
      const stop = synthMaterializeDrop(this.context, output.node, () => {
        this.materializing.delete(vehicle); this.cueStops.delete(stop); output.dispose()
      })
      this.materializing.set(vehicle, { release() {}, stop })
      this.cueStops.add(stop)
      return
    }
    const voice = synthMaterialize(this.context, output.node, this.engine!.noise, expired => {
      if (expired) this.expiredCharges.add(vehicle)
      this.materializing.delete(vehicle); this.cueStops.delete(voice.stop); output.dispose()
    }, holdSeconds)
    this.materializing.set(vehicle, voice); this.cueStops.add(voice.stop)
  }
  /**
   * A blow of `strength` m/s. Landings and terrain crashes pass the surface beneath them; a
   * 'vehicle' blow is a contact whose speed is already known and goes through `vehicleContact`.
   */
  impact(strength: number, position?: Position, kind: ImpactKind = 'vehicle', hull = this.local?.kind): void {
    if (kind === 'vehicle') { this.vehicleContact(undefined, strength, position); return }
    if (!this.enabled || this.paused || this.local?.zorbed || this.context?.state !== 'running' || !Number.isFinite(strength) || strength <= 2 || this.cueStops.size >= ACTION_TRANSIENT_LIMIT) return
    const output = this.output(position)
    let stop: () => void
    stop = synthImpact(this.context, output.node, { kind, hull, strength: impactStrength(strength), seed: ++this.impactSeed }, () => {
      this.cueStops.delete(stop); output.dispose()
    })
    this.cueStops.add(stop)
  }
  /**
   * The player's vehicle running into `other` (src/audio/Impacts.ts, vehicleClash). The blow is
   * sized by the closing speed along the line between the two, so a glancing touch at speed is
   * not a crash; a caller that already knows the speed (a relayed shove) passes `speed`. It
   * sounds between the two vehicles, both hulls ring, and ContactLimiter thins a pile-up.
   */
  vehicleContact(other?: Vehicle, speed?: number, position?: Position): void {
    const me = this.local
    if (!this.enabled || this.paused || me?.zorbed || this.context?.state !== 'running' || this.cueStops.size >= ACTION_TRANSIENT_LIMIT) return
    let closing = speed ?? 0, at = position
    const pair = me && other && alive(me) && alive(other) ? this.pair(me, other) : null
    if (pair) { if (speed === undefined) closing = Math.max(pair.along, 0.4 * pair.total); at ??= pair.at }
    if (!Number.isFinite(closing) || closing < CONTACT_FLOOR) return
    const strength = contactStrength(closing), now = this.context.currentTime
    const gain = this.contacts.admit(other ?? 'relayed', strength, now)
    if (!gain) return
    this.crashes.suppress()
    hapticPulse(landingFeel(closing))
    const impactCeiling = this.vehicleImpactCeiling
    const ceilingBus = impactCeiling?.input
    impactCeiling?.retain()
    const output = this.output(at, ceilingBus ?? this.effects!)
    let stop: () => void
    stop = synthImpact(this.context, output.node, { kind: 'vehicle', hull: me?.kind, other: other?.kind, strength, gain, seed: ++this.impactSeed }, () => {
      this.cueStops.delete(stop); output.dispose(); impactCeiling?.release()
    }, ceilingBus ? { sharedCeiling: true } : undefined)
    this.cueStops.add(stop)
  }
  /** Called every physics step while the player's vehicle touches `other`: the scrape as they slide. */
  vehicleRub(other: Vehicle): void {
    const me = this.local
    if (!this.enabled || this.paused || !me || me.zorbed || !alive(me) || !alive(other) || this.context?.state !== 'running') return
    const pair = this.pair(me, other)
    this.slideSound(me, other, pair.at, pair.slide, unit(0.3 + Math.max(0, pair.along) / 3))
  }
  private slideSound(me: Vehicle, other: Vehicle, point: Position, speed: number, pressure: number): void {
    if (this.context?.state !== 'running') return
    const now = this.context.currentTime
    let scrape = this.scrapes.get(other)
    if (!scrape) {
      if (speed < 1 || this.scrapes.size >= 3 || this.cueStops.size >= ACTION_TRANSIENT_LIMIT) return
      const panner = this.output(point)
      const stop = () => voice.stop()
      const voice = new ScrapeVoice(this.context, panner.node, me.kind, ++this.impactSeed, () => {
        this.cueStops.delete(stop); panner.dispose(); if (this.scrapes.get(other)?.voice === voice) this.scrapes.delete(other)
      })
      this.cueStops.add(stop)
      this.scrapes.set(other, scrape = { voice, panner, at: now })
    }
    scrape.at = now
    this.placePanner(scrape.panner.node, point)
    scrape.voice.update(speed, pressure)
  }
  /** Release scrapes whose contact has ended (no `vehicleRub` for a few steps). */
  private sweepScrapes(all = false, immediate = false): void {
    const now = this.context?.currentTime ?? 0
    for (const [other, scrape] of this.scrapes) if (all || now - scrape.at > 0.1 || !alive(other)) { if (immediate) scrape.voice.stop(); else scrape.voice.release(); this.scrapes.delete(other) }
  }
  private pairAt?: Position
  private pairScratch?: { along: number; slide: number; total: number; at: Position }
  /** Relative motion of the player and `other`: closing speed along the line between them, sliding speed across it, total, and the point between them. */
  private pair(me: Vehicle, other: Vehicle): { along: number; slide: number; total: number; at: Position } {
    const pa = me.body.translation(), pb = other.body.translation(), va = me.body.linvel(), vb = other.body.linvel()
    const size = this.worldSize()
    const bx = size > 0 && Number.isFinite(pb.x) && Number.isFinite(pa.x) ? nearestImage(pb.x, pa.x, size) : pb.x
    const bz = size > 0 && Number.isFinite(pb.z) && Number.isFinite(pa.z) ? nearestImage(pb.z, pa.z, size) : pb.z
    const dx = bx - pa.x, dy = pb.y - pa.y, dz = bz - pa.z, dSq = dx * dx + dy * dy + dz * dz
    const rx = va.x - vb.x, ry = va.y - vb.y, rz = va.z - vb.z, totalSq = rx * rx + ry * ry + rz * rz
    const total = Math.sqrt(totalSq)
    const along = dSq > 1e-6 ? (rx * dx + ry * dy + rz * dz) / Math.sqrt(dSq) : total
    const at = (this.pairAt ??= { x: 0, y: 0, z: 0 })
    if (dSq < 144) { at.x = (pa.x + bx) * 0.5; at.y = (pa.y + pb.y) * 0.5; at.z = (pa.z + bz) * 0.5 }
    else { at.x = pa.x; at.y = pa.y; at.z = pa.z }
    const out = (this.pairScratch ??= { along: 0, slide: 0, total: 0, at })
    out.along = along
    out.slide = Math.sqrt(Math.max(0, totalSq - along * along))
    out.total = total
    out.at = at
    return out
  }
  /**
   * One boot coming down (#883). The rider's own steps always sound; another rider's only when
   * near, and only while there is room among the short sounds, so a crowd on foot stays a crowd.
   */
  private footstep(v: Vehicle, p: Position, liquid: number, liquidKind: string | null, vel?: { x: number; y: number; z: number }): void {
    const level = footstepVolume.value
    if (!this.enabled || this.paused || v.zorbed || !(level > 0) || this.context?.state !== 'running') return
    const own = v === this.local
    if (this.cueStops.size >= ACTION_TRANSIENT_LIMIT - (own ? 2 : 8)) return
    if (!own) {
      // The nearest copy of the stepper on a wrapped world, as output() places it: a rider just across the seam is near.
      const size = this.worldSize(), wrap = size > 0 && Number.isFinite(this.position.x + this.position.z)
      const dx = (wrap ? nearestImage(p.x, this.position.x, size) : p.x) - this.position.x, dy = p.y - this.position.y
      const dz = (wrap ? nearestImage(p.z, this.position.z, size) : p.z) - this.position.z
      if (!(dx * dx + dy * dy + dz * dz < FOOTSTEP_HEARING * FOOTSTEP_HEARING)) return
    }
    const sole = p.y - Math.max(0, v.restHeight?.() ?? 0)
    const ground = this.groundImpact(p)
    // A splash is water's sound: a boot in shallow lava keeps the voice of the ground under it.
    const surface: FootSurface = liquidKind === 'water' && liquid > sole + 0.02 ? 'water' : ground === 'vehicle' ? 'rock' : ground
    // Another rider's steps arrive from the fixed step with no velocity handed in: read the body's, as the events above do.
    const lv = vel ?? v.body.linvel()
    const speed = Math.hypot(lv.x, lv.z)
    const output = this.output(p)
    let stop: () => void
    stop = synthFootstep(this.context, output.node, {
      surface, strength: Math.min(1, Math.max(0, (speed - 1) / 6)), seed: ++this.impactSeed,
    }, () => { this.cueStops.delete(stop); output.dispose() }, level)
    this.cueStops.add(stop)
  }
  private groundImpact(position: Position): ImpactKind {
    // Inside a cave the floor is rock (terrain.groundAt, #724).
    const surface = this.terrain?.groundAt?.(position.x, position.y, position.z) ?? this.terrain?.surfaceAt?.(position.x, position.z) ?? 'rock'
    return IMPACT_SURFACE[surface]
  }
  setPlayer(vehicle:Vehicle,terrain:AudioTerrain):void {
    if (this.local !== vehicle) this.hornUp()
    if (terrain !== this.terrain) {
      this.terrain?.alienBase?.silence()
      this.shoreNear = 0
      this.ambience?.dispose(); this.ambience = undefined; this.marineAt = -Infinity
      this.lavaNear = 0; this.waterfallNear = 0; this.nextSpatial = 0; if (this.baseHumSample) this.baseHumSample.near = 0
      if (this.ascentAmbience) this.ascentAmbience.active = false
      this.stopRollingTerrainWatch?.()
      this.stopRollingTerrainWatch = terrain.onRegenerate?.(() => {
        this.rollingSample = undefined
        // A brush stroke (#1508) may have moved water: it is listened for again at once, and nothing playing stops.
        if (terrain.regeneratedByReshape?.()) { this.nextSpatial = 0; return }
        this.shoreNear = 0
        this.lavaNear = 0; this.waterfallNear = 0; this.nextSpatial = 0; if (this.baseHumSample) this.baseHumSample.near = 0
        if (this.ascentAmbience) this.ascentAmbience.active = false
        this.ambience?.dispose(); this.ambience = undefined; this.marineAt = -Infinity
      })
    }
    this.rollingSample = undefined
    this.local=vehicle;this.terrain=terrain;this.events.clear();this.crashes.reset()
  }
  setVehicles(source:()=>readonly Vehicle[]):void {this.vehicleSource=source}
  /** The match as the score hears it: holding the hill is triumph, a contested hill is tension. */
  setMatch(match:MatchMood|null):void {this.match=match;this.score?.setMatch(match)}
  private readonly readVehiclePos = (v: Vehicle) => v.object.position
  private readonly readTerrainHeight = (x: number, z: number) => this.terrain!.heightAt(x, z)
  /** The other vehicles and the ground ahead, for the score. Removed vehicles are never read. */
  private sense(knownNow?: number, knownLocalVel?: { x: number; y: number; z: number }):void {
    const now=knownNow ?? this.context!.currentTime,seconds=now-this.sensedAt;this.sensedAt=now
    if(this.enabled&&scoreConvoy.value){
      this.others.length=0
      const seen=(this.senseSeen??=new Set());seen.clear()
      for(const v of this.vehicleSource()){
        if(v!==this.local&&!seen.has(v)&&alive(v)){seen.add(v);this.others.push(v)}
      }
      // Remote vehicles are already placed at their nearest image on a wrapping world.
      senseConvoy(this.convoy,this.position,this.forward,this.up,this.others,this.readVehiclePos,this.convoyMemory,seconds,this.worldSize())
    }else if(this.convoy.length)this.convoy.length=0
    const local=this.local
    this.relief=this.enabled&&scoreTerrain.value&&local&&alive(local)&&this.terrain?senseRelief(this.reliefHeights,local.object.position,knownLocalVel ?? local.body.linvel(),this.readTerrainHeight):undefined
  }
  cue(cue:Cue,position?:Position,options?:CueOptions,remote=false):void {
    const ui = !position && !remote && UI_CUES.has(cue)
    const limit = ui ? (cue === 'tick' || cue === 'win' ? TRANSIENT_LIMIT : UI_TRANSIENT_LIMIT) : 16
    if(this.context?.state!=='running'||this.cueStops.size>=limit)return
    if(cue==='tag')this.score?.combat(.5)
    else if(cue==='capture'||cue==='win')this.score?.accent(cue==='win'?1:.6)
    const route = this.cueRoute(cue, position, remote)
    if (!route) return
    let stop:()=>void
    stop=synthCue(this.context,route.node,cue,this.engine!.noise,()=>{this.cueStops.delete(stop);route.dispose()},options)
    this.cueStops.add(stop)
  }
  /** Where a cue goes: through the air and from its position when it has one. Null when it could not be heard. */
  private cueRoute(cue: Cue, position: Position | undefined, remote: boolean): { node: AudioNode; dispose(): void } | null {
    const external = audioAtmosphericAcoustics.value && position && (remote || AIR_CUES.has(cue)) && this.airMix
    const volume = external ? cuesVolume.value : 1
    if (volume <= 0 || (position && cuesVolume.value <= 0 && this.cueBus?.gain.value === 0)) return null
    // Gear cues have several independently-shaped envelopes. Trim the completed one-shot,
    // rather than changing the splash's size or only one of a thunderclap's peaks.
    const trim = external ? this.context!.createGain() : undefined
    // A cue on the atmospheric filter takes the speech dip in its own trim, as it starts: the
    // filter also carries buses that are already dipped, so it is never dipped as a whole.
    if (trim && external) { trim.gain.value = volume * this.duck(); trim.connect(external.filter) }
    const bus = trim ?? (!position && UI_CUES.has(cue) ? (this.uiCueBus ?? this.cueBus!) : this.cueBus!)
    const out = position ? this.output(position, bus) : { node: bus, dispose() {} }
    return { node: out.node, dispose() { out.dispose(); trim?.disconnect() } }
  }
  /**
   * The local vehicle's horn (#847, #1039): two notes pitched from the chord the music is on, so
   * it plays in key, or a fixed pitch with the music off. It sounds from here until `hornUp`, at
   * a level that leaves the motor in front.
   *
   * A player who has muted their own sound still honks for everyone else: the horn is something
   * you say to other players, and they have not muted you.
   */
  hornDown(): void {
    if (this.local?.kind === 'rey') return
    const running = this.context?.state === 'running'
    if (this.paused) return
    if (this.local) wildlifeHorn(this.local.object.position)
    if (!running && !this.silenced) return
    this.hornUp()
    const hz = this.score?.hornHz ?? HORN_HZ
    chimeStage.part?.choir?.horn(dayNow(), worldPeople()[0], hz)
    this.hornDownAt = performance.now()
    this.terrain?.geckoConcert?.honk()
    if (running) this.holdHorn(OWN_HORN, hz, this.hornVoice?.() ?? 0, HORN_LONGEST)
    this.terrain?.alienBase?.flight.honk(hz)
    this.onHornDown?.(hz)
  }
  /** The horn's key, its row or the finger on the vehicle was let go. A tap still sounds a whole toot. */
  hornUp(): void {
    if (this.hornDownAt === undefined) return
    const ms = performance.now() - this.hornDownAt
    this.hornDownAt = undefined
    this.heldHorns?.get(OWN_HORN)?.voice.release()
    this.onHornUp?.(ms)
  }
  private hornDownAt?: number
  /** The wave bit reaches everyone, even when closer engines fill the mix. */
  remoteReyHello(position: Position): void {
    if (this.enabled && !this.paused && this.context?.state === 'running') this.cue('reyHello', position, undefined, true)
  }
  /** Called as the local horn starts, or would have with the sound unmuted, with its pitch: networking relays it from here. */
  onHornDown?: (hz: number) => void
  /** Called as it is let go, with how long it was held, ms. */
  onHornUp?: (ms: number) => void
  /**
   * Which part of the chord this player's horn takes in a musical convoy (#869): networking
   * answers with their place among the people in the room, the same place others hear them by.
   * Nobody else there, or no room at all, is place 0, the plain horn.
   */
  hornVoice?: () => number
  /**
   * Another player's horn, heard from their vehicle at `position`. `hz` is the pitch they heard.
   * A listener whose own music is playing hears it on their own chord instead, so it is in key
   * for them too; with the music off it sounds at the sender's pitch. Follows the air, the
   * cue limit, pause and mute like any other positioned cue. `voice` is the sender's place
   * among the people in the room: in a musical convoy (#869) it picks their part of the chord.
   *
   * This is the single toot of a game from before horns were held (#1039).
   */
  remoteHorn(position: Position, hz: number, voice = 0): void {
    wildlifeHorn(position)
    if (this.context?.state !== 'running' || this.paused || !this.enabled) return
    convoyHorn(hornConvoy.value ? voice : 0, this.score?.hornHz ?? heardHorn(hz), this.score?.hornMinor === true, this.remoteHornOptions)
    this.remoteHornOptions.level = hornLevel.value
    this.cue('horn', position, this.remoteHornOptions, true)
  }
  private readonly remoteHornOptions: CueOptions = { hz: HORN_HZ }
  /**
   * Bots play tune `tune` on their horns together (issue 1023), starting `wait` seconds from
   * now: `players` says where each one's horn is, first in line first. In the key and time of
   * this listener's own music, or the tune's own with the music off. Each note is a horn like
   * any other: placed at its vehicle, thinned by the air, and dropped at the cue limit.
   */
  hornTune(tune: number, players: readonly HornPlayer[], wait = 0): void {
    const context = this.context
    if (!botTunes.value || !this.enabled || this.paused || context?.state !== 'running') return
    const theme = this.score?.playing ? worldThemeFor(this.score.soundscape) : null
    this.tunesAt = performance.now()
    this.tunes.start(hornTune(tune, theme), players, context.currentTime + Math.max(0, wait))
  }
  private readonly tunes = new HornBandPlayer()
  private readonly tuneOptions: CueOptions = {}
  private tunesAt = 0
  private readonly tuneSound: HornSound = (player, degree, upper, time, seconds, alone) => this.tuneNote(player, degree, upper, time, seconds, alone)
  private tuneNote(player: HornPlayer, degree: number, upper: number, time: number, seconds: number, alone: boolean): void {
    const at = player(), o = this.tuneOptions
    if (!at || !finitePos(at)) return
    // The band is near somebody, not always near this listener.
    const away = this.distanceTo(at)
    if (!(away < TUNE_REACH)) return
    const first = alone ? this.tunes.first?.() : undefined
    o.hz = this.tuneHz(degree); o.ratio = this.tuneHz(upper) / o.hz
    o.delay = time - this.context!.currentTime; o.seconds = seconds; o.level = hornLevel.value * (alone ? TUNE_SOLO_LEVEL : TUNE_LEVEL) * (first && finitePos(first) ? replyLift(this.distanceTo(first), away) : 1)
    this.cue('horn', at, o, true)
  }
  /** Horn `from` sounds at `at`: the note of the bots' tune it fills in, if they are close by and have left it one. */
  private tuneHonk(from: number, at: Position): number | undefined {
    const first = this.tunes?.first?.()
    return first && finitePos(first) && this.distanceTo(first, at) < TUNE_JOIN ? this.tunes.honk(from, this.context!.currentTime) : undefined
  }
  /** Metres from the listener, or from `here`, to the nearest image of `at`. */
  private distanceTo(at: Position, here: Position = this.position): number {
    const size = this.worldSize()
    return Math.hypot((size > 0 ? nearestImage(at.x, here.x, size) : at.x) - here.x, at.y - here.y, (size > 0 ? nearestImage(at.z, here.z, size) : at.z) - here.z)
  }
  /** With no music, G major: the pitch the plain horn has then. */
  private tuneHz(degree: number): number {
    return this.score?.degreeHz(degree) ??
      HORN_HZ * 2 ** ((MODES.major[((degree % 7) + 7) % 7] + 12 * Math.floor(degree / 7)) / 12)
  }
  private readonly tuneStep = (time: number, seconds: number, position: number): void => this.tunes.step(time, seconds, position, this.tuneSound, this.context!.currentTime)
  /** Each frame, before the music schedules its next sixteenths. */
  private updateTunes(now: number): void {
    const score = this.score, playing = this.tunes?.playing === true
    if (playing) {
      // A pause, a mute or a hidden tab stops the frames that call this. Whoever was playing has
      // long moved on by the time they return, so the tune is over rather than picked up again.
      const wall = performance.now(), away = wall - this.tunesAt > 1500
      this.tunesAt = wall
      if (away || !this.enabled || !botTunes.value) { this.tunes.stop(); return }
    }
    if (score) score.onStep = playing ? this.tuneStep : undefined
    if (playing && !score?.playing) this.tunes.free(now, .1, this.tuneSound)
  }
  /**
   * Player `from` is holding their horn (#1039): heard from wherever `at` says their vehicle is,
   * until `remoteHornUp`, until `at` has no answer (they left, or were muted here), or until the
   * longest a room passes on, whichever comes first.
   */
  remoteHornDown(from: number, at: () => Position | undefined, hz: number, voice = 0): void {
    const place = at()
    if (place) wildlifeHorn(place)
    chimeStage.part?.choir?.horn(dayNow(), at(), heardHorn(hz))
    if (this.context?.state !== 'running' || this.paused || !this.enabled) return
    this.holdHorn(from, heardHorn(hz), voice, HORN_HOLD_MS / 1000, at)
  }
  /** They let go, having held it for `ms`: it sounds that long here however the messages were delayed on the way. */
  remoteHornUp(from: number, ms: number): void {
    const voice = this.heldHorns?.get(from)?.voice
    voice?.release(voice.startedAt + ms / 1000)
  }
  /** Every horn sounding now, by whose it is. */
  private readonly heldHorns = new Map<number, HeldHorn>()
  private holdHorn(from: number, hz: number, part: number, longest: number, at?: () => Position | undefined): void {
    this.heldHorns.get(from)?.voice.release()
    const position = at?.()
    // Your own horn always sounds. Another's gives way like any cue, and to the horns already going.
    if (at ? !position || this.cueStops.size >= 16 || this.heldHorns.size >= HORNS_AT_ONCE : this.cueStops.size >= TRANSIENT_LIMIT) return
    const route = this.cueRoute('horn', position, at !== undefined)
    if (!route) return
    const horn: HeldHorn = { voice: undefined!, sent: hz, root: this.score?.hornHz ?? hz, minor: this.score?.hornMinor === true, part: hornConvoy.value ? part : 0, at, node: route.node }
    horn.degree = this.tuneHonk(from, position ?? this.position)
    const note: CueOptions = convoyHorn(horn.part, horn.root, horn.minor, {})
    if (horn.degree !== undefined) { note.hz = this.tuneHz(horn.degree); note.ratio = this.tuneHz(horn.degree + 2) / note.hz }
    note.level = hornLevel.value
    const stop = () => horn.voice.stop()
    horn.voice = new HornVoice(this.context!, route.node, note, longest, () => {
      this.cueStops.delete(stop); route.dispose()
      if (this.heldHorns.get(from) === horn) this.heldHorns.delete(from)
    })
    this.cueStops.add(stop); this.heldHorns.set(from, horn)
  }
  /** Each frame: a held horn stays with its vehicle, and with the chord as the music moves on. */
  private updateHorns(): void {
    if (!this.heldHorns?.size) return
    for (const horn of this.heldHorns.values()) {
      if (horn.at) {
        const at = this.enabled ? horn.at() : undefined
        if (!at) { horn.voice.release(); continue }
        this.placePanner(horn.node, at)
      }
      if (horn.degree !== undefined) {
        if (this.tunes?.playing) continue
        // The tune is over: back to the chord.
        horn.degree = undefined; horn.root = NaN
      }
      const root = this.score?.hornHz ?? horn.sent, minor = this.score?.hornMinor === true
      if (root === horn.root && minor === horn.minor) continue
      horn.root = root; horn.minor = minor
      horn.voice.retune(convoyHorn(horn.part, root, minor, this.hornNote))
    }
  }
  private readonly hornNote: CueOptions = {}
  /** Let go of every horn and end every Yeti's phrase: the game paused, went quiet, or left for another world. */
  private endHorns(): void {
    this.yetis?.stopAll()
    this.hornUp()
    for (const horn of this.heldHorns?.values() ?? []) horn.voice.release()
  }
  private stopCreatureSounds?: () => void
  private hoovesAt = -Infinity
  private loonAt = -Infinity
  private slapAt = -Infinity
  private readonly creatureAt = { x: 0, y: 0, z: 0 }
  /**
   * An animal made a sound (#849, src/world/creatureSounds.ts): played from where it is, if it
   * is within earshot, the game is in play and the listener is not under water. Hooves carry
   * HOOVES_REACH metres and are heard at most every few seconds however many deer move.
   */
  private creatureSound(kind: number, x: number, y: number, z: number, knock?:Float32Array): void {
    const context = this.context
    if (!this.enabled || this.paused || context?.state !== 'running' || !(wildlifeVolume.value > 0) || this.submergeDepth > 0) return
    const wood = kind === CREATURE_SOUND_REDWOOD && knock
    const loon = kind === CREATURE_SOUND_LOON
    const game = kind === CREATURE_SOUND_SLAP ? 'footSlap' : kind === CREATURE_SOUND_GIGGLE ? 'giggle'
      : kind === CREATURE_SOUND_CLATTER ? 'clatter' : undefined
    if (!wood && !game && !loon && kind !== CREATURE_SOUND_HOOVES) return
    const size = this.worldSize(), at = this.creatureAt
    at.x = size > 0 ? nearestImage(x, this.position.x, size) : x; at.y = y
    at.z = size > 0 ? nearestImage(z, this.position.z, size) : z
    const dx = at.x - this.position.x, dy = y - this.position.y, dz = at.z - this.position.z
    const reach = wood ? 76 : game ? 23 : loon ? LOON_REACH : HOOVES_REACH
    if (!(dx * dx + dy * dy + dz * dz < reach * reach)) return
    const now = context.currentTime
    if (wood) {
      if (this.cueStops.size>=16) return
      // Use the same air, distance and pause controls as the other forest sounds.
      const route=this.cueRoute('hooves',at,false)
      if(!route) return
      const source=context.createBufferSource(), gain=context.createGain()
      const buffer=context.createBuffer(1,wood.length,48000)
      buffer.getChannelData(0).set(wood)
      source.buffer=buffer
      gain.gain.value=wildlifeVolume.value
      source.connect(gain).connect(route.node)
      const finish=()=>{
        source.onended=null
        source.disconnect()
        gain.disconnect()
        route.dispose()
        this.cueStops.delete(stop)
      }
      const stop=()=>{ source.stop();finish() }
      source.onended=finish
      this.cueStops.add(stop)
      source.start()
      return
    }
    if (game) {
      // Several animals can land on the same beat. Leave room for vehicle cues.
      if (game === 'footSlap') {
        if (now - this.slapAt < .033) return
        this.slapAt = now
      }
      this.cue(game, at, { level: wildlifeVolume.value })
      return
    }
    if (loon) { if (now - this.loonAt < 20) return; this.loonAt = now }
    else { if (now - this.hoovesAt < 3) return; this.hoovesAt = now }
    this.creatureOptions.level = wildlifeVolume.value
    this.cue(loon ? 'loon' : 'hooves', at, this.creatureOptions)
  }
  private readonly creatureOptions: CueOptions = { level: 1 }
  private stopYetis?: () => void
  private readonly yetis = new YetiTalkers()
  private readonly yetiSynth = synthYetiVoice
  /**
   * A Yeti speaks (#1087, src/world/yetiSpeech.ts): from its mouth, through the air and the
   * cave it stands in, at the World volume. YetiTalkers keeps the crowd down.
   */
  private yetiPhrase(phrase: Readonly<YetiPhrase>): void {
    const context = this.context, volume = yetiVolume.value * worldVolume.value
    if (!this.enabled || this.paused || this.silenced || this.loadingHolds > 0 || context?.state !== 'running' || !(volume > 0) || this.submergeDepth > 0) return
    // Before the wrap below, which puts a broken coordinate at the listener's own ear.
    if (!finitePos(phrase) || !Number.isFinite(phrase.level) || !Number.isFinite(phrase.size)) return
    if (!(phrase.level > 0) || !(phrase.duration > 0 && phrase.duration <= YETI_PHRASE_MAX) || !(phrase.elapsed <= YETI_LATE && phrase.elapsed >= -YETI_EARLY)) return
    const size = this.worldSize(), here = this.position
    const away = Math.hypot((size > 0 ? nearestImage(phrase.x, here.x, size) : phrase.x) - here.x, phrase.y - here.y,
      (size > 0 ? nearestImage(phrase.z, here.z, size) : phrase.z) - here.z)
    if (!(away < YETI_REACH) || !this.yetis.makeRoom(phrase.speaker, away, deviceClassSync() === 'desktop' ? YETIS_AT_ONCE : YETIS_AT_ONCE_PHONE)) return
    const trim = context.createGain()
    // Like a cue on that filter, a phrase takes the speech dip as it starts (#854).
    trim.gain.value = volume * this.duck(); trim.connect(this.airMix!.filter); if (this.cavernAcoustics) trim.connect(this.cavernAcoustics.input)
    const out = this.output(phrase, trim)
    let over: () => void = () => {}
    const stop = this.yetiSynth(context, out.node, whiteBuffer(context), phrase, context.currentTime + Math.max(0, -phrase.elapsed), () => { over(); out.dispose(); trim.disconnect() })
    over = this.yetis.add(phrase.speaker, away, stop)
  }
  /** The music line of Copy diagnostics. */
  get musicReportLine(): string { return scoreReportLine(this.score) }
  get diagnostics(){return {state:this.state,score:this.score?{playing:this.score.playing,mode:this.score.mode,tempo:Math.round(this.score.tempo),stalls:this.score.stalls,mood:{...this.score.mood},nodes:this.score.synth.nodeCount}:null,remoteVoices:this.remote.size,engineNodes:(this.engine?.nodeCount??0)+(this.cavernAcoustics?.nodeCount??0)+(this.biomeAmbience?.nodeCount??0)+(this.weatherWind?.nodeCount??0)+(this.landmark?.nodeCount??0)+(this.portVoice?.nodeCount??0)+(this.song?.nodeCount??0)+(this.chime?.nodeCount??0)+(this.harp?.nodeCount??0)+(this.drum?.nodeCount??0)+(this.drops?.nodeCount??0)+(this.baseHum?.nodeCount??0)+[...this.remote.values()].reduce((n,v)=>n+v.engine.nodeCount,0),oneShots:this.voices.size+this.cueStops.size,trackedVehicles:this.events.size,acoustics:this.acoustics?{...this.acoustics}:{cavernEnclosure:0,cavernScale:0,windAtten:1,reverbWet:0,ventProx:0,seaCaveEnclosure:0}}}
  private localVel?: { x: number; y: number; z: number }
  private remoteVel?: { x: number; y: number; z: number }
  private cavernSample?: CavernSample
  private underwaterExtras?: UnderwaterAcousticExtras
  private readonly singingMouth = (voice: WhaleVoice, member: number) => {
    const extras = this.underwaterExtras
    if (extras?.song?.singer === member) extras.mouth = voice.mouth
    else if (extras?.song && member < 2) extras.reply = voice.mouth
  }
  /** Live cavern, tunnel, hydrothermal vent, and sea-cave acoustic telemetry (#662 + #694). */
  readonly acoustics = {
    cavernEnclosure: 0,
    cavernScale: 0,
    windAtten: 1,
    reverbWet: 0,
    ventProx: 0,
    seaCaveEnclosure: 0,
  }
  private eventsTicked = false
  private lastLisPx = NaN; private lastLisPy = NaN; private lastLisPz = NaN
  private lastLisFx = NaN; private lastLisFy = NaN; private lastLisFz = NaN
  private lastLisUx = NaN; private lastLisUy = NaN; private lastLisUz = NaN
  private lastCamQx = NaN; private lastCamQy = NaN; private lastCamQz = NaN; private lastCamQw = NaN
  private submergeDepth = 0
  private submergeAt = NaN
  private lastSubmergeDepth = NaN
  private airMix?: AtmosphericMix
  private readRollingSurface(contact: Position | undefined, refresh: boolean): SurfaceKind | undefined {
    const terrain = this.terrain
    if (!contact || !terrain?.surfaceAt) {
      this.rollingSample = undefined
      return
    }
    const previous = this.rollingSample
    if (refresh) {
      const { x, y, z } = contact
      const wet = terrain.liquidKindAt?.(x, z) && (terrain.liquidHeightAt?.(x, z, y) ?? -Infinity) > y
      // Heightfield colors do not describe a bridge deck or the surface inside a cave.
      const ground = wet ? undefined : terrain.heightAt?.(x, z)
      const inside = terrain.isInsideEnclosureAt ? terrain.isInsideEnclosureAt(x, y, z) : terrain.isInsideCavernAt?.(x, y, z)
      if (ground === undefined || !(Math.abs(y - ground) <= .35) || inside) {
        this.rollingSample = undefined
      } else if (!previous || previous.x !== x || previous.y !== y || previous.z !== z) {
        const sample = previous ?? (this.rollingSample = { x, y, z })
        sample.x = x; sample.y = y; sample.z = z
        sample.surface = terrain.surfaceAt(x, z)
      }
    }
    return this.rollingSample?.surface
  }

  private readVehicle(v:Vehicle, out:MotionAudio, saveLocalVel = false, saveRemoteVel = false, refreshRolling = false):MotionAudio {
    const velocity=v.body.linvel(),p=v.object.position
    // Only hovercraft engines (ground effect roar) and an airborne local vehicle (score lift) read clearance.
    const needsClearance=v.kind==='hovercraft'||(saveLocalVel&&v.wheelsGrounded===0)
    const ground=needsClearance?(this.terrain?.heightAt(p.x,p.z)??p.y):p.y
    if (saveLocalVel) { const lv = (this.localVel ??= { x: 0, y: 0, z: 0 }); lv.x = velocity.x; lv.y = velocity.y; lv.z = velocity.z }
    else if (saveRemoteVel) { const rv = (this.remoteVel ??= { x: 0, y: 0, z: 0 }); rv.x = velocity.x; rv.y = velocity.y; rv.z = velocity.z }
    let groundedCount=0,slip=0,contactCount=0
    let rollingPoint: Position | undefined
    if(v.wheelsGrounded>0){
      const allWheels=v.getWheelEffects?.()
      if(allWheels){
        contactCount=allWheels.length
        for(let i=0;i<allWheels.length;i++){
          const w=allWheels[i]
          if (w.grounded) {
            groundedCount++
            if (w.slip > slip) slip = w.slip
            if (saveLocalVel && !rollingPoint) {
              const p = w.point
              if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) rollingPoint = p
            }
          }
        }
      }
    }
    // A slide is the body moving sideways with at least two wheels down (Engine.ts, slipVoice).
    let slide=0
    if(groundedCount>=2&&(velocity.x!==0||velocity.y!==0||velocity.z!==0)){
      const q=v.object.quaternion
      const rx=1-2*(q.y*q.y+q.z*q.z),ry=2*(q.x*q.y+q.w*q.z),rz=2*(q.x*q.z-q.w*q.y)
      slide=Math.abs(velocity.x*rx+velocity.y*ry+velocity.z*rz)
    }
    // The ground colours the tyre scrub; it is looked up only while the body slides.
    const surface=slide>SLIP_ALLOW?(this.terrain?.groundAt?.(p.x,p.y,p.z)??this.terrain?.surfaceAt?.(p.x,p.z)):undefined
    out.repulsorLoad=v.object.userData?.repulsorLoad
    out.repulsorBurst=v.object.userData?.repulsorBurst
    out.thrusterLoad=v.object.userData?.thrusterLoad ?? 0
    // Launch mode (#922): the trucks carry a LaunchState, on the player's own truck and on every copy of another's.
    const launch=v.launch
    out.launchArmed=Boolean(launch?.armed)
    out.launchCharge=launch?.armed?launch.spin:0
    out.launchSurge=launch?.surgeLevel??0
    out.thrusterJets=v.object.userData?.thrusterJets ?? undefined
    out.grounded=v.wheelsGrounded>0
    const cyber = v.kind === 'cyber' ? v as Cyber : undefined
    // With fuel left, Cyber uses thruster attitude control instead of the wheel gyro.
    const thrusterControlled = cyber?.hasThrusters && cyber.thrusterFuel > 0
    const airAttitude = v.wingsOpen || thrusterControlled ? null : v.airAttitude
    // Network snapshots do not carry the owner's gyro spool or motor speed.
    // Braking can still command the gyro without driving the unloaded motor voice.
    out.airSpool = undefined
    out.wheelSpeed = 0
    if (!out.grounded && v.input.brakes && (airAttitude || thrusterControlled)) {
      out.airSpool = 0
    } else if (airAttitude && !v.zorb?.followsRemotePose) {
      out.airSpool = out.grounded ? 0 : airAttitude.spool
      if (!out.grounded) out.wheelSpeed = v.unloadedWheelSpeed
    }
    if(v.kind==='omega'){
      const om=v as { roofOpen?: number; crabLevel?: number; build?: { speed?: number } }
      out.roofOpen=om.roofOpen ?? 0
      out.crab=om.crabLevel ?? v.input.w
      out.topSpeed=omegaSpeed.value*(om.build?.speed ?? 1)
      let sub=0
      if(this.terrain?.liquidKindAt?.(p.x,p.z)==='water'){
        const surf=this.terrain.liquidHeightAt?.(p.x,p.z,p.y)??-Infinity
        if(Number.isFinite(surf))sub=THREE.MathUtils.clamp((surf-p.y)/1.5,0,1)
      }
      out.submerged=sub
    }else{
      out.roofOpen=0;out.crab=0;out.submerged=0;out.topSpeed=undefined
    }
    out.zorbed=v.zorbed
    out.kind=v.kind
    out.speed=Math.sqrt(velocity.x*velocity.x+velocity.y*velocity.y+velocity.z*velocity.z)
    out.throttle=v.thrustMuted?0:v.kind==='jet'?(v.wingsOpen&&v.input.brakes?0:Math.max(0,v.input.z)):v.input.y
    out.airborne=v.wheelsGrounded===0
    out.wings=v.wingsOpen
    out.airDrive = undefined
    if (saveLocalVel && out.airborne && !v.input.brakes && !v.zorbed && !v.zorb?.followsRemotePose &&
        (v.kind === 'buggy' || v.kind === 'buggy-syn3h') && airAttitude && Number.isFinite(airAttitude.airTime) && airAttitude.airTime > 0) {
      // Match the gyro's pedal deadzone and direction latch, including a deliberate reverse.
      const pedal = unit(Math.abs(out.throttle))
      if (pedal > .05 && airThrottleArmed(airAttitude, out.throttle)) out.airDrive = pedal
    }
    out.slip=slip
    out.slide=slide
    out.surface=surface
    const liquid = v.liquidState
    const immersed = ('inLiquid' in v && v.inLiquid === true) || (out.submerged ?? 0) > 0 ||
      (liquid?.hullWet ?? 0) > 0 || (liquid?.hull?.mean ?? 0) > 0 || (liquid?.lavaDepth ?? 0) > 0 || (liquid?.skipping ?? 0) > 0
    out.rollingContact = !immersed && contactCount > 0 ? groundedCount / contactCount : 0
    out.rollingSurface = undefined
    if (saveLocalVel) {
      const canRoll = this.enabled && !this.paused && !this.backgrounded && !this.loadingHolds &&
        !out.airborne && !out.zorbed && out.speed > 2 && out.rollingContact > 0 && slide <= SLIP_ALLOW
      out.rollingSurface = this.readRollingSurface(canRoll ? rollingPoint : undefined, refreshRolling)
    }
    out.altitude=Math.max(0,p.y)
    out.clearance=Math.max(0,p.y-ground)
    return out
  }
  private vehicleEvents(v:Vehicle,knownAlive = false,knownNow?: number,knownVel?: { x: number; y: number; z: number }):void {
    if (!knownAlive && !alive(v)) return
    const now=knownNow ?? this.context?.currentTime ?? 0,planing=(v.liquidState?.skipping??0)>0
    const p=v.object.position
    // Check liquidKindAt first so dry ground skips liquidHeightAt wave evaluation and avoids a second kind query.
    const rawKind=this.terrain?.liquidKindAt?.(p.x,p.z)??null
    const liquid=rawKind?(this.terrain?.liquidHeightAt?.(p.x,p.z,p.y)??-Infinity):-Infinity
    // A thick gloop going into lava, a splash going into a sea, lake or river: when the vehicle's
    // own bottom (where its origin rests above what carries it, Vehicle.restHeight) reaches the
    // surface, whatever its height (issue 498).
    const liquidKind=rawKind&&p.y-Math.max(0,v.restHeight?.()??0)<liquid+ENTRY_BAND?rawKind:null
    const previous=this.events.get(v)
    if(this.enabled&&!v.zorbed&&previous){
      if(previous.wings!==v.wingsOpen)this.cue(v.wingsOpen?'deploy':'retract',p,undefined,v!==this.local)
      if(v.landedThisStep&&!previous.landed){
        if (v === this.local && !this.paused) hapticPulse(landingFeel(v.landingImpact))
        const kind = this.groundImpact(p)
        const other = v !== this.local && audioAtmosphericAcoustics.value ? this.remote.get(v) : undefined
        if (!other) this.impact(v.landingImpact,p,kind,v.kind)
        else if (this.context?.state === 'running' && !this.paused && Number.isFinite(v.landingImpact) &&
                 v.landingImpact > 2 && effectsVolume.value > 0 && this.cueStops.size < ACTION_TRANSIENT_LIMIT) {
          const stop = synthImpact(this.context, other.panner, {
            kind, hull: v.kind, strength: impactStrength(v.landingImpact), seed: ++this.impactSeed,
          }, () => this.cueStops.delete(stop), { level: effectsVolume.value })
          this.cueStops.add(stop)
        }
      }
      const entered=liquidKind&&!previous.liquid
      if(liquidKind&&v===this.local&&!this.paused)feelWater(entered?entrySpeed(knownVel??v.body.linvel()):0)
      if(entered)this.cue(liquidKind==='lava'?'lava':'splash',p,{level:entryLevel(v.mass,knownVel??v.body.linvel())})
      // A skip touching down (src/vehicles/skip.ts): planing again after a moment clear of the
      // water, which the entry above misses when the hop never rose a metre. As loud as the hit.
      // A tyred hull splashes at each tyre instead (wheelSplashes).
      else if(this.wheelSplashes(v,now)){/* heard at the tyres */}
      else if(planing&&now-previous.planingAt>SKIP_SPLASH_GAP){const vy=(knownVel??v.body.linvel()).y;if(vy< -touchdownFall(worldGravity.value))this.cue('splash',p,{level:THREE.MathUtils.clamp(Math.abs(vy)*0.25,.25,1.2)})}
    }
    // Coming out going up: water running off, quieter than the entry, more of a rush, louder the
    // faster and deeper. A Zorb's ball is what breaches, the loudest of them; it counts zorbed too.
    const col=v.zorbed&&v.zorb?.collider&&v.zorb.radius>0&&(v.zorb.collider.isValid?.()??true)?v.zorb.collider:null
    const r=col?v.zorb.radius:0,c=col?col.translation():p
    let sea=liquid,inWater=false
    if(r){
      const zKind=this.terrain?.liquidKindAt?.(c.x,c.z)??null
      if(zKind==='water'){sea=this.terrain?.liquidHeightAt?.(c.x,c.z,c.y)??-Infinity;inWater=Number.isFinite(sea)}
    }else if(rawKind==='water'){
      inWater=Number.isFinite(sea)
    }
    // Metres the centre is under the surface; a ball counts from its top.
    const depth=inWater?sea-c.y-r:-Infinity
    let under=previous?.under??false,deepest=previous?.deepest??0
    if(!inWater){under=false;deepest=0}
    else if(depth>EMERGE_UNDER){under=true;deepest=Math.max(deepest,depth)}
    else if(under&&depth<(r?-r:0)){
      const rise=(knownVel??v.body.linvel()).y
      if(this.enabled&&rise>EMERGE_RISE)this.cue('emerge',p,{level:THREE.MathUtils.clamp(rise/4*(1+.08*Math.min(30,deepest)),.2,1.2)*(r?1.6:1)})
      under=false;deepest=0
    }
    // The local vehicle owns its own rail voice. Contact loss uses the same fade as a rub.
    if (v === this.local && this.enabled && !this.paused && !v.zorbed && v.railContact) {
      const vel = knownVel ?? v.body.linvel()
      this.slideSound(v, v, v.railContact, Math.hypot(vel.x, vel.z) * 0.65, 0.35)
    }
    const steps = v.footfalls ?? 0
    if (previous && steps !== (previous.steps ?? steps)) this.footstep(v, p, liquid, rawKind, knownVel)
    if (previous) previous.steps = steps
    const nextPlaningAt=planing?now:previous?.planingAt??-Infinity
    const next = previous ?? {wings:v.wingsOpen,landed:v.landedThisStep,liquid:liquidKind,planingAt:nextPlaningAt,under,deepest,steps}
    if (previous) {
      next.wings=v.wingsOpen;next.landed=v.landedThisStep;next.liquid=liquidKind
      next.planingAt=nextPlaningAt;next.under=under;next.deepest=deepest
    } else this.events.set(v, next)
    if (v.kind === 'rey') {
      const rider = v as Rey
      const history: typeof next & { waving?: boolean; greetings?: number; jumps?: number; landings?: number; helloAt?: number; breathAt?: number } = next
      const hello = (!history.waving && rider.waving) || rider.greetings > (history.greetings ?? rider.greetings)
      const jump = rider.jumps > (history.jumps ?? rider.jumps)
      const land = rider.landings > (history.landings ?? rider.landings)
      history.waving = rider.waving
      history.greetings = rider.greetings
      history.jumps = rider.jumps
      history.landings = rider.landings
      if (previous && this.enabled && !this.paused && !v.zorbed && this.context?.state === 'running') {
        if (hello && v === this.local && now - (history.helloAt ?? -Infinity) > .55) {
          history.helloAt = now
          this.cue('reyHello', p)
        }
        if ((jump || land) && v === this.local && now - (history.breathAt ?? -Infinity) > .22) {
          history.breathAt = now
          this.cue(jump ? 'reyJump' : 'reyLand', p)
        }
      }
    }
    if (v.kind === 'hovercraft') {
      // This history belongs to the current listener's vehicle record. A newly audible bot
      // starts with its present sequence, so a jump from before it entered range stays silent.
      const jump: typeof next & { sequence?: number; lastJumpAt?: number; landings?: number; lastLandingAt?: number } = next
      const seq = v.object.userData.hoverJumpSeq ?? 0
      const advanced = jump.sequence !== undefined && seq > jump.sequence
      jump.sequence = seq
      if (advanced && hoverJumpFeedback.value && this.enabled && !this.paused && !v.zorbed &&
          this.context?.state === 'running' && effectsVolume.value > 0 && this.cueStops.size < ACTION_TRANSIENT_LIMIT &&
          now - (jump.lastJumpAt ?? -Infinity) >= .25) {
        const remote = this.remote.get(v)?.panner
        const air = v === this.local ? this.airMix?.filter : remote
        const hull = v === this.local ? this.worldOut : remote
        if (air && hull && this.engine) {
          jump.lastJumpAt = now
          const stop = synthHoverJump(this.context, air, hull, this.engine.noise, () => this.cueStops.delete(stop), effectsVolume.value * (v === this.local ? this.duck() : 1))
          this.cueStops.add(stop)
        }
      }
      // A touchdown on the cushion after a real drop (#1159), counted by the craft itself: Hovercraft.watchLanding.
      const landings = v.object.userData.hoverLandSeq ?? 0
      const landed = jump.landings !== undefined && landings > jump.landings
      jump.landings = landings
      if (landed && this.enabled && !this.paused && !v.zorbed && now - (jump.lastLandingAt ?? -Infinity) >= .5) {
        jump.lastLandingAt = now
        const speed = v.object.userData.hoverLandSpeed ?? 0
        // The cushion gives where wheels do not, so it is felt half as hard as the same landing on tyres.
        if (v === this.local) hapticPulse(landingFeel(speed) * .5)
        const remote = this.remote.get(v)?.panner
        const air = v === this.local ? this.airMix?.filter : remote
        const hull = v === this.local ? this.worldOut : remote
        if (air && hull && this.engine && this.context?.state === 'running' && effectsVolume.value > 0 && this.cueStops.size < ACTION_TRANSIENT_LIMIT) {
          const stop = synthHoverLanding(this.context, air, hull, this.engine.noise, impactStrength(speed), () => this.cueStops.delete(stop), effectsVolume.value * (v === this.local ? this.duck() : 1))
          this.cueStops.add(stop)
        }
      }
    }
  }
  /**
   * A splash at each tyre that struck the water since this vehicle was last heard (issue 78, generic
   * in issue 498): every wheel the vehicle reports (Vehicle.getWaterWheels), by the same tyre-bottom
   * crossing the water effects splash at (vehicleWaterFx.ts wheelStrikes), louder the harder it went
   * in, at most once a WHEELS_SPLASH_GAP across the tyres. True when the
   * vehicle has tyres in the water (its hull's own touchdown cue then stays quiet).
   */
  private wheelSplashes(v:Vehicle,now:number):boolean {
    const terrain=this.terrain
    if(!terrain||!v.getWaterWheels||!v.body)return false
    let h=this.wheelHeard.get(v)
    if(!h){h={last:now,any:-Infinity};this.wheelHeard.set(v,h);return false}
    const dt=now-h.last;h.last=now
    if(!(dt>0))return now-h.any<SKIP_SPLASH_GAP
    const fx=this.strikeFx??(this.strikeFx=new VehicleLiquidFx(terrain,this.strikeSink))
    fx.time=now
    const p=v.body.translation(),n=fx.place(v,p,0,0)
    if(!n)return false
    this.strikeVehicle=v;this.strikeHeard=h;this.strikeNow=now
    fx.wheelStrikes(v,dt,n,v.body.linvel())
    this.strikeVehicle=null;this.strikeHeard=null
    return now-h.any<SKIP_SPLASH_GAP
  }
  private strikeFx:VehicleLiquidFx|null=null
  private strikeVehicle:Vehicle|null=null
  private strikeHeard:{last:number;any:number}|null=null
  private strikeNow=0
  /** Hears a tyre's strike: the effects' own detection, turned into a splash cue. */
  private readonly strikeSink:LiquidFxSink={
    tyreDrop(){},tyreFoam(){},
    wheelSkip:(at,_dx,_dz,into)=>{
      const h=this.strikeHeard,now=this.strikeNow
      // Each tyre strikes at most once a 0.15 s already (vehicleWaterFx.ts); across them, a patter.
      if(!h||now-h.any<WHEELS_SPLASH_GAP)return
      h.any=now
      this.cue('splash',this.wheelPoint.set(at.x,at.y,at.z),{level:THREE.MathUtils.clamp(into/4,.2,1)})
    },
  }
  fixedUpdate(dt = 1 / 60): void {
    // A landing flag may clear before the next rendered frame on a slow device.
    if(!this.context || this.disposed || this.paused || this.loadingHolds > 0)return
    this.eventsTicked = true
    const now = this.context.currentTime
    if(this.scrapes.size)this.sweepScrapes(!this.enabled)
    if(this.local){
      const v = this.local
      const localOk = alive(v)
      let localVel: { x: number; y: number; z: number } | undefined
      // Only local physics is authoritative. Remote interpolation can jump in velocity.
      if (localOk && this.enabled && !v.zorbed) {
        if (v.landedThisStep) this.crashes.suppress()
        localVel = v.body.linvel()
        const lost = this.crashes.step(v.body.translation(), localVel, dt)
        // Afloat, in the air or on its roof, a sudden change of speed may be a tow or a thruster: it was a
        // crash if the hull is against something.
        if (lost && (v.wheelsGrounded > 0 || (this.crashes.slowed && (struckTimber(v.body) || v.touchingSolid())))) { this.impact(lost, v.object.position, this.groundImpact(v.object.position), v.kind); hapticPulse(landingFeel(lost)) }
      } else this.crashes.reset()
      if (localOk) this.vehicleEvents(v, true, now, localVel)
    }
    if (this.remote.size > 0) {
      for (const [vehicle, voice] of this.remote) {
        if (!alive(vehicle)) {
          voice.engine.dispose()
          setTimeout(() => voice.panner.disconnect(), 80)
          this.remote.delete(vehicle)
          this.events.delete(vehicle)
          continue
        }
        this.vehicleEvents(vehicle, true, now)
      }
    }
  }
  private readonly nearestDist = new Float64Array(4)
  /** Lightweight pre-entry lobby tick so the adaptive score keeps scheduling while physics/render sleep (#505). */
  lobbyUpdate(): void {
    if (!this.context || this.disposed || this.paused || this.hushed || this.loadingHolds > 0) return
    if (this.enabled) { this.update(); return }
    const now = this.context.currentTime
    if (this.enabled !== this.mixedFor) this.syncMix()
    if (this.submerge && this.lastSubmergeDepth !== 0) {
      this.submergeDepth = 0
      this.submergeAt = now
      this.lastSubmergeDepth = 0
      this.sink(0, now)
    }
    const heard = this.heardScratch ?? (this.heardScratch = { playing: false, speed: 0, throttle: 0, airborne: false, clearance: 0, altitude: 0, submerged: 0, lava: 0, convoy: this.convoy, relief: undefined, wind: 0 })
    heard.playing = false; heard.speed = 0; heard.throttle = 0; heard.airborne = false
    heard.clearance = 0; heard.altitude = 0; heard.submerged = 0
    heard.lava = 0; heard.convoy = this.convoy; heard.relief = this.relief; heard.wind = 0; heard.air = 1
    this.score?.update(heard, now)
    this.announcedTitle = null; this.toldTitle = null
  }
  update(): void {
    // Nothing is scheduled onto a paused clock: it would all fire at once on resume.
    if (!this.context || this.disposed || this.paused || this.hushed || this.loadingHolds > 0) return
    const runEvents = !this.eventsTicked
    this.eventsTicked = false
    const now = this.context.currentTime
    if (this.enabled !== this.mixedFor) this.syncMix()
    const spatialDue = now >= this.nextSpatial
    const localAlive = !!(this.local && alive(this.local))
    if(localAlive){this.motion=this.readVehicle(this.local!,this.motion??(this.motion={speed:0,throttle:0,airborne:false}),true,false,spatialDue);if(runEvents)this.vehicleEvents(this.local!,true,now,this.localVel)}
    else { this.rollingSample = undefined; this.motion.rollingSurface = undefined }
    // Skip matrixWorld.decompose() when the camera sits directly in the scene root.
    if (!this.camera.parent || this.camera.parent.type === 'Scene') {
      this.position.copy(this.camera.position)
      this.rotation.copy(this.camera.quaternion)
    } else {
      this.camera.getWorldPosition(this.position)
      this.camera.getWorldQuaternion(this.rotation)
    }
    const renderedMedium = this.enabled && waterUnderwater.value ? cameraMediumFor(this.camera) : undefined
    const submerged = !this.enabled ? 0 : renderedMedium ? (renderedMedium.kind ? renderedMedium.depth : 0) : cameraSubmersion(this.position, this.terrain)
    const density = this.enabled && submerged <= 0 && audioAtmosphericAcoustics.value ? atmoAirDensityNow(this.position.y) : undefined
    const transmission = density === undefined ? 1 : airGain(density)
    this.airMix?.update(density, now)
    this.engine!.update(this.motion, this.enabled, now, transmission)
    const q = this.rotation
    const qx = q.x, qy = q.y, qz = q.z, qw = q.w
    const concert = this.terrain?.geckoConcert
    const mix = this.enabled && concert && this.music && !this.musicSilenced && !this.silenced
      ? concert.listen(this.context, this.music, this.position, 1 - 2 * (qy * qy + qz * qz),
          2 * (qx * qz - qw * qy), localAlive && this.motion.speed < .7)
      : 0
    if (mix !== this.geckoMix) {
      this.geckoMix = mix
      this.scoreBus?.gain.setTargetAtTime((1 - mix) ** 2, now, .16)
    }
    const rotChanged = qx !== this.lastCamQx || qy !== this.lastCamQy || qz !== this.lastCamQz || qw !== this.lastCamQw
    if (rotChanged) {
      this.lastCamQx = qx; this.lastCamQy = qy; this.lastCamQz = qz; this.lastCamQw = qw
      this.forward.set(-2 * (qx * qz + qw * qy), -2 * (qy * qz - qw * qx), -(1 - 2 * (qx * qx + qy * qy)))
      this.up.set(2 * (qx * qy - qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qw * qx))
    }
    if(spatialDue){
      this.nextSpatial=now+.2
      const nearest=(this.nearestScratch??=[]);nearest.length=0
      if(this.enabled){
        const seen=(this.nearestSeen??=new Set());seen.clear()
        const px=this.position.x,py=this.position.y,pz=this.position.z
        const size=this.worldSize()
        const dists=this.nearestDist
        const vehicles=this.vehicleSource()
        // Phones and tablets run 2 nearest remote engines within 140 m instead of 4 within 350 m,
        // cutting bot engine DSP in half while keeping nearby vehicles audible.
        const mobile=deviceClassSync()!=='desktop'
        const maxRemote=mobile?2:4,maxDistSq=mobile?19600:122500
        for(let i=0;i<vehicles.length;i++){
          const v=vehicles[i]
          if(v===this.local||seen.has(v)||!alive(v))continue
          seen.add(v)
          const vp=v.object.position
          const vx=size>0&&Number.isFinite(vp.x)&&Number.isFinite(px)?nearestImage(vp.x,px,size):vp.x
          const vz=size>0&&Number.isFinite(vp.z)&&Number.isFinite(pz)?nearestImage(vp.z,pz,size):vp.z
          const dx=vx-px,dy=vp.y-py,dz=vz-pz
          const d2=dx*dx+dy*dy+dz*dz
          if(!Number.isFinite(d2)||d2>=maxDistSq)continue
          let len=nearest.length
          if(len===maxRemote&&d2>=dists[maxRemote-1])continue
          let pos=len<maxRemote?len:maxRemote-1
          if(len<maxRemote)len++
          while(pos>0&&d2<dists[pos-1]){
            dists[pos]=dists[pos-1]
            nearest[pos]=nearest[pos-1]
            pos--
          }
          dists[pos]=d2
          nearest[pos]=v
          nearest.length=len
        }
      }
      for(const [v,voice] of this.remote){
        let keep=false
        for(let i=0;i<nearest.length;i++)if(nearest[i]===v){keep=true;break}
        if(!keep){voice.engine.dispose();setTimeout(()=>voice.panner.disconnect(),80);this.remote.delete(v);this.events.delete(v)}
      }
      // audio.hrtf (params.ts) is read here too, so a change reaches the voices already sounding.
      const model=panningModel()
      for(let i=0;i<nearest.length;i++){
        const v=nearest[i],voice=this.remote.get(v)
        if(voice){if(voice.panner.panningModel!==model)voice.panner.panningModel=model;continue}
        const panner=this.context.createPanner();panner.panningModel=model;panner.distanceModel='inverse';panner.refDistance=7;panner.rolloffFactor=1.5;panner.connect(this.remoteBus!);this.remote.set(v,{panner,engine:new Engine(this.context,panner,this.engine!.noise,false),px:NaN,py:NaN,pz:NaN})
      }
      this.lavaNear=this.terrain?lavaProximity(this.terrain,this.position):0
      this.shoreNear = this.enabled && biomeSoundscapes.value ? coastProximity(this.terrain, this.position) : 0
      this.waterfallNear=this.terrain?.waterfallProximity?.(this.position)??0
      const hum=this.baseHumSample??=newBaseHumSample()
      if(this.terrain?.spaceBaseHum)this.terrain.spaceBaseHum(this.position,hum);else hum.near=0
      const ascent = this.ascentAmbience ??= { active: false, exposure: 0, shore: 0 }
      sampleAlpineAscentAmbience(this.terrain, this.position, this.enabled ? submerged : 1, ascent)
    }
    // A bot or remote vehicle can be removed between the throttled nearest-list refreshes.
    // Reading a removed Rapier body corrupts the physics world, so drop its voice first.
    if (this.remote.size > 0) {
      const size = this.worldSize()
      const remoteMotion=this.remoteMotion??(this.remoteMotion={speed:0,throttle:0,airborne:false})
      for(const [v,voice] of this.remote){
        if(!alive(v)){voice.engine.dispose();setTimeout(()=>voice.panner.disconnect(),80);this.remote.delete(v);this.events.delete(v);continue}
        if(this.enabled){
          const p=v.object.position
          if(finitePos(p)){
            const sx = size > 0 && Number.isFinite(this.position.x) ? nearestImage(p.x, this.position.x, size) : p.x
            const sz = size > 0 && Number.isFinite(this.position.z) ? nearestImage(p.z, this.position.z, size) : p.z
            if(!(Math.abs(sx-voice.px)<=1e-2&&Math.abs(p.y-voice.py)<=1e-2&&Math.abs(sz-voice.pz)<=1e-2)){
              voice.px=sx;voice.py=p.y;voice.pz=sz
              voice.panner.positionX.value=sx;voice.panner.positionY.value=p.y;voice.panner.positionZ.value=sz
            }
          }
        }
        voice.engine.update(this.readVehicle(v,remoteMotion,false,runEvents),this.enabled,now);if(runEvents)this.vehicleEvents(v,true,now,this.remoteVel)
      }
    }
    this.updateHorns()
    const archDraft=this.enabled&&localAlive&&this.localVel?(this.terrain?.archDraftIntensity?.(this.local!.object.position,this.localVel)??0):0
    const worldExtras: WorldAudioMix = this.worldExtras ??= {}
    worldExtras.waterfall=this.waterfallNear;worldExtras.archDraft=archDraft
    // A quick dive can start and end between spatial samples. Invalidate the old
    // shore until we have sampled the listener's new position above water.
    const ascent = this.ascentAmbience
    if (ascent?.active && (!this.enabled || submerged > 0 || ascent.data !== this.terrain?.data)) {
      ascent.active = false
    }
    worldExtras.ascent = ascent?.active ? ascent : undefined
    worldExtras.storm = this.enabled && volcanicSky() === 3 && Number(params.get('world.atmosphere')?.value) > 0
      ? discharge(dayNow(), worldSeed.value) : undefined // the storm's rate is read inside, the same as the sky reads it
    this.world!.update(this.lavaNear,this.enabled,worldExtras,now)
    this.landmark?.update(landmarkResonance,this.position,this.rotation,this.enabled,now,worldVolume.value,transmission,this.worldSize())
    this.portVoice?.update(portSound, this.position, this.rotation,
      this.enabled && !this.backgrounded && !this.silenced && effectsVolume.value > 0, now)
    this.updateSingers(now, submerged, transmission)
    if(this.baseHumSample)this.baseHum?.update(this.baseHumSample,this.position,this.rotation,this.enabled,now,worldVolume.value,transmission)
    if (this.music) this.terrain?.alienBase?.listen(this.context, this.music,
      this.enabled && !this.musicSilenced && !this.silenced ? worldVolume.value : 0)
    const m=this.motion
    const cav = this.cavernSample ?? (this.cavernSample = { enclosure: 0, scale: 0, hasCrystals: 0 })
    // A cave rings only with air in it: none in the Moon's lava tubes, less in thin air (#705 phase 4).
    const caveAir = audioAtmosphericAcoustics.value ? airGain(atmoAirDensityNow(this.position.y)) : 1
    if (this.enabled && submerged <= 0 && this.terrain && caveAir > 0) {
      cavernAcousticsAt(this.terrain, this.position, cav)
      cav.enclosure *= caveAir; cav.hasCrystals *= caveAir
    } else { cav.enclosure = 0; cav.scale = 0; cav.hasCrystals = 0 }
    const windAtten = cavernWindAttenuation(cav.enclosure)
    const reverbWet = this.cavernAcoustics?.update(cav.enclosure, cav.scale, cav.hasCrystals, this.enabled && submerged <= 0, worldVolume.value * this.duck(), now, cav) ?? 0
    // The reef is on the listener's side of the surface low-pass. Keep its crackle audible.
    // The bed goes straight to the master, round every dipped bus: it takes the speech dip here (#854).
    const volume = underwaterAmbience.value * worldVolume.value * this.duck()
    let ventProx = 0
    let seaCaveEnc = 0
    if (submerged > 0 || volume > 0 || this.ambience) {
      const p = this.position
      const kind = submerged > 0 && (renderedMedium?.kind ?? this.terrain?.liquidKindAt?.(p.x, p.z))
      const waterDepth = kind === 'water' ? submerged : 0
      if (waterDepth > 0 && this.terrain) {
        ventProx = thermalVentProximityAt(this.terrain, p, waterDepth)
        seaCaveEnc = seaCaveEnclosureAt(this.terrain, p, waterDepth)
      }
      if (volume > 0 || this.ambience) {
        const depth = volume > 0 ? waterDepth : 0
        const whales = this.enabled ? activeTropicWhales() : null
        const song = whales?.song
        if ((depth > 0 || song) && !this.ambience) this.ambience = new UnderwaterAmbience(this.context, this.master!, this.engine!.noise, worldSeed.value)
        const extras: UnderwaterAcousticExtras = this.underwaterExtras ?? (this.underwaterExtras = {})
        extras.ventProximity = ventProx
        extras.seaCaveEnclosure = seaCaveEnc
        extras.song = song
        extras.mouth = undefined
        extras.reply = undefined
        if (song && whales) {
          extras.listener = p
          extras.size = this.worldSize()
          whales.voices(this.singingMouth)
        }
        // Whales only in water that carries them (#563 water/waterProperties.ts): asked twice a second while
        // under water, written into one reused object. Unknown or pending water carries none.
        if (depth <= 0) extras.marine = false
        else if (now - this.marineAt >= 0.5) {
          this.marineAt = now
          extras.marine = this.terrain?.waterPropertiesAt?.(p.x, p.z, this.waterProps)?.habitat.whales === true
        }
        this.ambience?.update(depth, depth > 0 && depth < 15 && this.terrain ? p.y - this.terrain.heightAt(p.x, p.z) : 20, volume, extras)
      }
    }
    if (this.acoustics) {
      this.acoustics.cavernEnclosure = cav.enclosure
      this.acoustics.cavernScale = cav.scale
      this.acoustics.windAtten = windAtten
      this.acoustics.reverbWet = reverbWet
      this.acoustics.ventProx = ventProx
      this.acoustics.seaCaveEnclosure = seaCaveEnc
    }
    if(this.senseFrame++%10===0)this.sense(now,localAlive?this.localVel:undefined)
    const wind=this.weatherWind!.update(this.position,this.rotation,now,this.enabled&&submerged<=0,density,cav.enclosure,worldExtras.ascent,this.worldSize())
    const biome = recipeIdForLook(params.get('terrain.look')?.value) ?? undefined
    const biomeBedGain = this.score?.soundscape?.ambienceGain ?? 0.7
    this.biomeAmbience?.updateSurf?.(this.master!, now, this.position.x, this.position.z,
      this.enabled && biomeSoundscapes.value && biome ? this.shoreNear * (1 - cav.enclosure) : 0,
      submerged, worldVolume.value * this.duck() * transmission, underwaterAmbience.value)
    this.biomeAmbience?.update(this.enabled && biomeSoundscapes.value && biome ? biome : 'lobby', m.altitude ?? 0, submerged, wind, this.enabled && biomeSoundscapes.value, biomeBedGain, now)
    if (this.planetaryBeds) {
      const pi = this.planetaryBedInput
      pi.biome = this.enabled && biomeSoundscapes.value && biome ? biome : 'lobby'
      pi.wind = wind
      pi.lavaProximity = this.lavaNear
      // Nearest burning Yeti hearth proximity (0..1 within 28 m, wrap-seam aware, 0 allocations, #1577).
      let hearthProx = 0
      const circles = songStage.circles
      if (circles.length > 0 && finitePos(this.position)) {
        const worldSz = this.worldSize()
        for (let i = 0; i < circles.length; i++) {
          const c = circles[i]
          if (!c.burning) continue
          const fx = worldSz > 0 ? nearestImage(c.fire.x, this.position.x, worldSz) : c.fire.x
          const fz = worldSz > 0 ? nearestImage(c.fire.z, this.position.z, worldSz) : c.fire.z
          const dx = fx - this.position.x, dy = c.fire.y - this.position.y, dz = fz - this.position.z
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
          const prox = unit(1 - d / 28) * (c.level ?? 1)
          if (prox > hearthProx) hearthProx = prox
        }
      }
      pi.hearthProximity = hearthProx
      pi.submerged = submerged
      pi.transmission = transmission
      pi.windAtten = windAtten
      pi.enabled = this.enabled && biomeSoundscapes.value
      this.planetaryBeds.update(pi, now)
    }
    // `convoy` and `relief` are optional inputs the score reads only when its toggles are on.
    const heard=this.heardScratch??(this.heardScratch={playing:false,speed:0,throttle:0,airborne:false,clearance:0,altitude:0,submerged:0,lava:0,convoy:this.convoy,relief:undefined,wind:0})
    heard.playing=this.enabled;heard.speed=m.speed;heard.throttle=m.throttle;heard.airborne=m.airborne
    heard.clearance=m.clearance??0;heard.altitude=m.altitude??0;heard.submerged=submerged
    heard.lava=this.lavaNear;heard.convoy=this.convoy;heard.relief=this.relief;heard.wind=submerged>0?0:wind
    heard.air=transmission
    heard.biome=biome
    this.updateTunes(now)
    this.score?.update(heard,now)
    this.syncNowPlaying()
    let submergeDepth: number
    if (this.score) {
      submergeDepth = this.score.mood.depth
      this.submergeDepth = submergeDepth
      this.submergeAt = now
    } else {
      const dt = Number.isFinite(this.submergeAt) ? Math.max(0, Math.min(0.2, now - this.submergeAt)) : 0.05
      this.submergeAt = now
      const target = this.enabled ? unit(submerged * (1 / 0.6)) : 0
      const prev = Number.isFinite(this.submergeDepth) ? this.submergeDepth : 0
      this.submergeDepth = prev + (target - prev) * (1 - Math.exp(-dt / 0.25))
      if (Math.abs(target - this.submergeDepth) < 1e-4) this.submergeDepth = target
      submergeDepth = this.submergeDepth
    }
    if (submergeDepth > 0) this.yetis?.stopAll()
    if (!(Math.abs(submergeDepth - this.lastSubmergeDepth) <= 1e-4)) {
      this.lastSubmergeDepth = submergeDepth
      this.sink(submergeDepth, now)
    }
    const l = this.context.listener, p = this.position, f = this.forward, u = this.up
    if (l.positionX) {
      if (finitePos(p) && !(Math.abs(p.x - this.lastLisPx) <= 1e-3 && Math.abs(p.y - this.lastLisPy) <= 1e-3 && Math.abs(p.z - this.lastLisPz) <= 1e-3)) {
        this.lastLisPx = p.x; this.lastLisPy = p.y; this.lastLisPz = p.z
        l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z
      }
      if (rotChanged && finitePos(f) && finitePos(u) && !(Math.abs(f.x - this.lastLisFx) <= 1e-4 && Math.abs(f.y - this.lastLisFy) <= 1e-4 && Math.abs(f.z - this.lastLisFz) <= 1e-4 &&
            Math.abs(u.x - this.lastLisUx) <= 1e-4 && Math.abs(u.y - this.lastLisUy) <= 1e-4 && Math.abs(u.z - this.lastLisUz) <= 1e-4)) {
        this.lastLisFx = f.x; this.lastLisFy = f.y; this.lastLisFz = f.z
        this.lastLisUx = u.x; this.lastLisUy = u.y; this.lastLisUz = u.z
        l.forwardX.value = f.x; l.forwardY.value = f.y; l.forwardZ.value = f.z
        l.upX.value = u.x; l.upY.value = u.y; l.upZ.value = u.z
      }
    } else if (finitePos(p) && finitePos(f) && finitePos(u)) { l.setPosition(p.x,p.y,p.z); l.setOrientation(f.x,f.y,f.z,u.x,u.y,u.z) }
  }
  dispose(): void {
    this.loadingListeners.clear()
    this.stopRollingTerrainWatch?.(); this.stopRollingTerrainWatch = undefined
    this.rollingSample = undefined
    this.disposed = true
    this.offPrepareState?.(); this.offPrepareState = undefined
    this.offStartState?.(); this.offStartState = undefined
    this.offResumeState?.(); this.offResumeState = undefined
    this.stopGestures(); this.unsubscribe(); document.removeEventListener('visibilitychange', this.onVisibility); if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.onPageHide)
    cancelIdle(this.idle); clearTimeout(this.pauseTimer); clearTimeout(this.bgTimer); clearTimeout(this.hushTimer); clearTimeout(this.scoreTimer)
    this.dropGraph()
    this.local=undefined;this.terrain=undefined;this.vehicleSource=()=>[]
    void this.context?.close()?.catch(() => {}); void this.pending?.close()?.catch(() => {}); this.pending = undefined
  }
}

function finitePos(p: Position): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
}

/** Idle time where the browser offers it (Safari does not), otherwise shortly after this task. */
function whenIdle(run: () => void): number {
  return typeof requestIdleCallback === 'function' ? requestIdleCallback(run, { timeout: 3000 }) : window.setTimeout(run, 300)
}
function cancelIdle(id: number): void {
  if (typeof cancelIdleCallback === 'function') cancelIdleCallback(id); else clearTimeout(id)
}

/** True while the vehicle's Rapier body is still in the world. A removed body must never be read. */
function alive(v: Vehicle): boolean {
  if (v.detached) return false
  try { return v.body.isValid() } catch { return false }
}
