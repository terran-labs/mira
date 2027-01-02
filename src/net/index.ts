/**
 * Seam: multiplayer. Called once after the local player exists.
 *
 * Mars Explorer's model, rebuilt: this client simulates only its own vehicle (and, on the
 * host, the bots) and sends their states 20 times a second; the room server relays them;
 * remote vehicles are played back from snapshot buffers and stay physical near us so ramming
 * works. Lasers, identity and the tag game ride on rare JSON messages.
 */
import { clientFacts, reportCrash, reportEvent, reportRoomEvent } from './analytics'
import { whaleSharkMovers } from '../world/water/whaleSharks/movers'
import { deviceFacts } from './deviceFacts'
import { longFrames } from '../core/longFrames'
import * as THREE from 'three/webgpu'
import { joinedText } from '../ui/toastText'
import { pausedNote } from '../ui/pausedNote'
import { ChatChannel } from './chat'
import type { VoiceControl, VoiceSwitches } from '../voice/VoiceControl'
import type { GameAudio } from '../audio'
import { roomLabel, canonicalRoom, isDefaultRoom } from '../core/roomAddress'
import { noteAlpineRoom } from '../core/alpineRooms'
import { resumesLegacyAlpineHost } from '../core/startWorld'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { alpineRevisionParam, weatherShared } from '../../shared/previewParams'
/** The highest terrain generation revision this client builds for its world's biome (Alpine only so far, #762). */
const TERRAIN_REVISION = alpineRevisionParam.def.max ?? 0
import { publicRecipeOf } from '../../shared/publicWorldIdentity'
import { createdPublicRoom, exactPublicBase, exactPublicRoom } from '../../shared/publicRooms'
import { clearPublicWorldClaim, publicOffer, publicWorldClaim, reopenPublicWorld } from './publicWorlds'
import { type ParamValue, params, worldNameSeed, worldSeed } from '../../shared/params'
import {
  BOT_ID_BASE,
  type BotPlayState,
  CLOSE_BUSY, CLOSE_FULL, CLOSE_RELEASE, CLOSE_ROOM_UNAVAILABLE,
  type ClientMessage,
  type DropReport,
  DEFAULT_COLORS,
  DEFAULT_SKIN,
  DEFAULT_TRIM,
  MAX_NAME_LENGTH,
  type GameState,
  type HillZone,
  MAX_BOTS,
  MODE_EXPLORE,
  MODE_KOTH,
  MODE_TAG,
  type PlayerInfo,
  PROTOCOL_VERSION,
  type ServerMessage,
  type WireState,
  type WireVehicleKind,
  type BotVehicleKind,
  cleanBotKind,
  shiftBotOverrides,
  cleanColor,
  cleanKind,
  cleanVehicleConfig,
  decodeState,
  encodeState,
  isBotId,
  parseJson,
  CLOSE_REPLACED,
} from '../../shared/protocol'
import type { Game, System } from '../core/Game'
import { createVehicle, type VehicleKind } from '../vehicles'
import { VehicleHidden, type Vehicle, type VehicleObjectEvents } from '../vehicles/Vehicle'
import { RoundCull } from '../vehicles/roundCull'
import type { Terrain, TerrainLandmark } from '../world/Terrain'
import { KIND_ALPINE } from '../world/terrain/settings'
import type { BotGearHooks as BotDecisionHooks } from '../bots/gear'
import { BotGear, botGearOptions } from '../gear/BotGear'
import { Lasers } from '../gear/Lasers'
import { noseWorld } from '../gear/nose'
import { Blast } from '../gear/blast'
import { beamAimDirection } from '../gear/aim'
import { laserInterval, lasersAllowed, laserSpeed } from '../gear/params'
import { GearRack } from '../gear/Gear'
import { Bungee } from '../gear/bungee/Bungee'
import type { CreatureTowHooks } from '../bots/play/CreatureEncounter'
import { Yoink } from '../gear/yoink/Yoink'
import { BigRed } from '../gear/BigRed'
import { RemoteCharges } from '../gear/remoteCharges'
import { ChargeAimReporter } from '../../shared/chargeAim'
import { BIN_FLOE_STATE } from '../../shared/protocol'
import { FloeSync } from './floeSync'
import { agreedCreatureEvent, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { decodeHornTune, encodeHornTune, TUNE_LEAD } from '../../shared/botTune'
import { receiveCreatureEvent, refuseCreatureEvent, resetCreatureEvents } from '../world/creatures/events'
import { Pesters } from '../gear/pester/Pesters'
import { PortalGun } from '../gear/portal/PortalGun'
import { pesterAllowed, pesterBump, pesterCooldown, pesterMax } from '../gear/pester/params'
import { bigRedAllowed, bigRedPush, bigRedSpeed } from '../gear/bigRedParams'
import { waterSound } from '../gear/waterShotLook'
import { thunderMapPing } from '../gear/thunderParams'
import { aimError as botAimError, fireRate as botFireRate, gameGear, grappleRate as botGrappleRate, skill as botSkill, thunderShare as botThunderShare } from '../bots/skills'
import { aimDirection } from '../bots/tactics'
import { botGameOptions } from './bots'
import { canFire as botTagBeams } from '../bots/params'
import { BotRamReporter } from './botRams'
import { RamContacts, type RamWorld } from './ramContacts'
import { botManagement, canModerate, type ModerationReason, type RoomKind } from '../../shared/moderation'
import type { ReportReasonId, ReportResult, ReportStatus } from '../../shared/report'
import { deviceLabelSync, deviceModel } from '../core/device'
import { localStore } from '../core/safeStorage'
import { GEAR_PIECES, GEAR_SEEN, type GearPiece } from '../core/lateGear'
import { CLOSE_EJECTED, cleanHornHz, cleanHornMs, type BanishChoice, type BotTraits, type BotTraitsPatch } from '../../shared/protocol'
import type { BotGearOption } from '../bots/gear'
import { seededRandom } from '../bots/random'
import { playWithMe } from '../bots/play/PlayDirector'
import { BoundsGuard } from '../modes/Tag'
// The "it" marker: one draw, and shown over the local player's own vehicle too.
import { ItMarker as TagMarker } from './ItMarker'
import { raceAuto, gameMode, kothKnockBonus, kothLaserPush, kothRespawnDelay, kothTargetScore, kothZoneRadius } from '../modes/params'
import { type HillTerrain, computeHillZone } from '../modes/hill'
import { HillMarker } from '../modes/HillMarker'
import { LocalRescue, StuckTimer, inStickyLiquid } from '../modes/Koth'
import { attachVehicleEffects } from '../vehicles/effects'
import { ServerClock } from './Clock'
import { Connection, closePreconnectedSocket, preconnectRoomSocket, serverUrl } from './Connection'
import { ParamOutbox } from './paramOutbox'
import type { ParamWireValue } from '../../shared/protocol'
import { VehicleNameplates as NameTags, type NameplateInfo as TagInfo } from '../ui/nameplates/VehicleNameplates'
import { terrainOcclusion } from '../ui/nameplates/terrain'
import { planetDayLength } from '../world/sky/dayCycle'
import { cloudsAlone, cloudsOfRoom, forgetClouds, takeRoomClouds } from '../world/weather/roomClouds'
import { currentPlanet } from '../world/planets'
import { applyRoomWorld, netExtrapolate, netInterpDelay, netMaxDelay, netProxyBlend, netProxyRadius, netSendRate } from './params'
import { createWorldEntry, reseatPosition, seatAfterRebuild, settleAfterReshape, worldIdentity } from '../core/worldEntry'
import { RemotePlayer } from './RemotePlayer'
import { pressHoldsFire } from './pointerFire'
import { LocalSeat } from './LocalSeat'
import { PausedHeartbeat } from './PausedHeartbeat'
import { announcedKind, needsRebuild } from './kinds'
import { type BotMatchInfo, bodyAlive, hillHold, liveBots, liveBotsInto } from './bots'
import { ShoveQueue, cleanShove, shoveFor } from './shove'
import { nearestImage, wrapCoord, wrapDelta, wrapDistance } from '../../shared/wrap'
import { flatDistXZ, HUMAN_CLEAR_RADIUS, resolveMaterializationSpot, STACK_RADIUS, type MaterializationOccupant, type MaterializationSurface } from '../world/terrain/spawn'
import { TERRAIN_PARAM_IDS } from '../world/terrain/settings'
import { setWaterClock, waterTime } from '../world/water/seaWaves'
import { RaceBridge, type RaceBots, type RacePresentation } from './races'
import { arrivalTurn, bodyWait, RemoteArrivals } from './arrivals'
import { TintTransition, type TintPair } from '../vehicles/tints'
import { onRescue } from '../core/rescueLog'
import { CREATOR_KEY_EVENT, helloCreatorField, setLocalPortal } from '../core/creatorKey'
import { hasCreatorAccess, setCreatorSession } from '../vehicles/available'
import { effectiveMapLayers, LANDMARK_DEFAULT_COLORS, shouldShowLandmark, type LandmarkKind, type MapLayerVisibility } from '../../shared/mapParams'
import { grappleGroundHeight } from '../gear/bungee/drape'
import { roomBuild } from '../build/roomBuild'
import { BUILDER_PARAMS, buildEveryone } from '../../shared/buildState'

/** The slice of GameAudio (src/audio) networking uses. */
export interface NetAudio {
  /** Set by networking: called as the local horn starts, with its pitch, and as it is let go, with how long it was held in ms (#847, #1039). */
  onHornDown?: (hz: number) => void
  onHornUp?: (ms: number) => void
  /** Another player's horn, heard from their vehicle (#847): one toot, from a game that cannot hold it. Optional, like `cue`. */
  remoteHorn?(position: { x: number; y: number; z: number }, hz: number, voice?: number): void
  /** Bots play a tune on their horns (#1023), each heard from where `players` says it is, `wait` seconds from now. */
  hornTune?(tune: number, players: readonly (() => { x: number; y: number; z: number } | undefined)[], wait: number): void
  /** Player `from` holds their horn, wherever `at` says they are, until they let go (#1039). */
  remoteHornDown?(from: number, at: () => { x: number; y: number; z: number } | undefined, hz: number, voice?: number): void
  remoteHornUp?(from: number, ms: number): void
  /** The local player's place among the people in the room, which picks their horn's part in a musical convoy (#869). */
  hornVoice?: () => number
  /** Metres from the camera, where the player listens, to their own vehicle (voice earshot, #856). */
  readonly listenerReach?: number
  voiceContext?: AudioContext
  unlock?: GameAudio['unlock']
  attachSpeech?: GameAudio['attachSpeech']
  onLoadingAudioChange?: GameAudio['onLoadingAudioChange']
  setSpeechPresence?: GameAudio['setSpeechPresence']
  play(sound: 'laserShot' | 'laserHit' | 'materialize', position?: { x: number; y: number; z: number }, options?: { level?: number }): void
  impact(strength: number, position?: { x: number; y: number; z: number }): void
  /**
   * The player's vehicle running into another (src/audio/Impacts.ts); `speed` when already
   * known, as for a relayed shove. Optional, like `cue`: without it a contact goes to `impact`.
   */
  vehicleContact?(other?: Vehicle, speed?: number): void
  /** Every physics step the player's vehicle touches another: the scrape as they slide. */
  vehicleRub?(other: Vehicle): void
  /** Short synthesised cues (src/audio/Cues.ts); optional so older audio builds still fit. */
  // Method syntax on purpose: the audio's own cue list is checked bivariantly, so this fits
  // before and after the Bungee cue names land there.
  cue?(name: string, position?: { x: number; y: number; z: number }): void
}

/**
 * The slice of the bot manager (src/bots) networking uses. Every client may have one, since
 * `bots.count` is a shared parameter; only the host's simulates and is replicated.
 * Networking sets `remote`. While it is true this client is not host: the manager should hold
 * no vehicles (its local quality cap must not decide the bot set); networking spawns its own
 * replicas from the host's roster and never touches the manager's vehicles.
 */
export interface NetBots extends RaceBots {
  readonly vehicles: readonly Vehicle[]
  /** Target bot count after room and quality caps; used to avoid shedding bots mid-rebuild. */
  readonly requested?: number
  remote?: boolean
  acquireBotVehicle?(kind: VehicleKind, position: THREE.Vector3, heading: number): Vehicle
  releaseBotVehicle?(vehicle: Vehicle): boolean
  /** Tell the bots what game is on (the host's manager acts on it). Null is free play. */
  setMatch?(match: BotMatchInfo<Vehicle> | null): void
  setGear?(hooks: BotDecisionHooks | null): void
  setCreatureTow?(hooks: CreatureTowHooks | null): void
  /** The host's bots and whom each is after (for aiming a bot's laser). */
  readonly brainList?: readonly { readonly vehicle: Vehicle; readonly target: Vehicle | null }[]
  /** Total human players currently in the room (1 when offline/solo). */
  setPlayerCount?(count: number): void
  /** Everyone the bots may play with: the host's own vehicle and every remote person's. */
  setTargets?(vehicles: readonly Vehicle[]): void
  /** Clear all host-applied bot overrides before replaying room state on welcome or host handoff. */
  clearBotOverrides?(): void
  /** A moderator's personality overrides for the bot at this place in the line-up (the host applies them). */
  setBotTraits?(index: number, traits: BotTraits): void
  /** Host override for a bot's vehicle at this place in the line-up. */
  setBotKind?(index: number, kind: string): boolean
  applyBotKindOverride?(index: number, kind: BotVehicleKind): void
  onBotBeforeSwap?: (index: number, vehicle: Vehicle) => void
  /** A moderator ejected the bot at this place: the host drops that very one. */
  ejectBot?(index: number): void
  /** The personality of the bot at this place, as it drives now (the host knows it). */
  traitsOf?(index: number): BotTraits | undefined
  /** Whether a vehicle may be gone after in a game now (not materializing, paused or just tagged). */
  gameAvailable?: (vehicle: Vehicle) => boolean
}

export interface PlayerColors {
  body: string
  accent: string
  /** The third colour (issue 529). Absent means gloss black (DEFAULT_TRIM). */
  trim?: string
  skin?: string
}

/** Max automatic overflow retries for viral `?meet=` arrivals before falling back locally (#1274). */
const MEET_OVERFLOW_RETRIES = 6
const MEET_BUSY_RETRIES = 5

/** The join status a full room leaves (onJoinStatus): the room refused us, nothing is wrong. */
export const ROOM_FULL_STATUS = 'No room available. Playing locally with bots.'

export interface NetContext {
  /** Client-only view state, supplied by main; no roster protocol changes. */
  nameplates?: { shell: HTMLElement; visible(): boolean; presentation(): boolean }
  game: Game
  terrain: Terrain
  /** The local player's vehicle. */
  player: Vehicle
  /** Player name from the start screen. Falls back to ?name= or a generated one. */
  name?: string
  /** Room name from the URL (?room=name). No parameter is the public room, internally 'lobby'. */
  room: string
  /** True when arriving via a `?meet=<animal>` link: enables burst retry resilience and meet routing (#1274). */
  meet?: boolean
  /** Canonical public base room to fall back to via `assign=1&meet=1` if a stale directory row fails (#1274). */
  meetFallbackRoom?: string
  /** Only the initial hello may propose Sierra for this named room. */
  proposeAlpineCreation?: boolean
  /**
   * Room voice (src/voice): its field diagnostic switches, read once at start, and hooks to
   * mount it into the Chat card's Voice tab. Without mountVoice there is no voice control at all.
   */
  voiceSwitches?: VoiceSwitches
  mountVoice?(body: HTMLElement, summary: () => string): (() => void) | void
  unmountVoice?(): void
  /** Where the mic button goes while driving (the shell's bottom stack), and whether the panels cover play. */
  voiceOverlay?: HTMLElement
  voicePanelsOpen?(): boolean
  /** Visible notice when a full room falls back to local play. */
  onJoinStatus?(message: string): void
  /** Keep the play address and resume target in sync before the replacement hello. */
  onPublicRoomRecovery?(room: string): void
  /**
   * Each welcome into the room (first entry and every rejoin). `movedTo` is the extra public planet
   * the server chose because those before it were full; null when the player had that seat already,
   * asked for that very room, or is on the first planet.
   */
  onWelcome?(movedTo: string | null, roomEntry: ReturnType<typeof createWorldEntry>): void
  /** Restore a valid in-play reload pose before publishing the first position. */
  restoreArrivalPose?(offline?: boolean): boolean
  /**
   * A start that takes the pad's place for this arrival, when the visit asked for one (`?meet=`).
   * The same safe start search runs round it, over the places it names `beside` it where somebody is there already.
   * Undefined, as it nearly always is, means the pad. `others` are the people already there. `again`: more of them have been heard
   * from since it was first asked, and nobody has seen the world yet; undefined then keeps the first answer, and null takes
   * it back for the pad. 'lifting': the same, as the cover lifts.
   */
  arrivalStart?(others: readonly { x: number; y: number; z: number }[], again?: boolean | 'lifting'): { position: THREE.Vector3; heading: number; deckY?: number; beside?: readonly { x: number; z: number }[] } | null | undefined
  /** Look in pieces for the start `arrivalStart` is about to be asked for. Undefined where there is none to look for. */
  arrivalLook?(others: readonly { x: number; y: number; z: number }[], again?: boolean | 'lifting'): Promise<void> | undefined
  /**
   * World arch (#993): true while the player's vehicle is held between worlds. The arrival is
   * not placed and no position is published until it is released, so a player on the far world
   * first sees the vehicle as it leaves the arch, moving.
   */
  arrivalHeld?(): boolean
  arrivalReleased?(): boolean
  arrivedByArch?(at: THREE.Vector3, velocity: WireState['v']): boolean
  /**
   * World arch (#993): true while a driver let go drives on over the far ground before the rest of that
   * world is built. The others there see them move, though the terrain is not `ready`.
   */
  arrivalDrivesOn?(): boolean
  /**
   * World arch (#993): a new remote vehicle came while a crossing's picture covers the screen. The
   * promise settles when the world is shown: until then it is parked, neither drawn nor solid. Null at
   * any other time, and in a world without the arch.
   */
  remoteUnseen?(vehicle: Vehicle): Promise<void> | null
  /** World arch (#993): true for one that waited so, as it is shown. It was there all along: no arrival cloud. */
  remoteSeen?(vehicle: Vehicle): boolean
  /**
   * World arch (#993): true when a remote vehicle that has just left was driving into this
   * world's arch. It is removed without the departure effect: it went through a door.
   */
  leftByArch?(vehicle: Vehicle): boolean
  /** Snap camera and invalidate temporal history after a local Portal Gun transit (#37). */
  onPortalTransit?(exitRotation: THREE.Quaternion, exitPosition: THREE.Vector3): void
  /** Reset transient vehicle modes (Zorb, wings, flight, heat) before a fresh spawn arrival. */
  onFreshArrival?(): void
  /** The host changed: the new host's id, the previous host's and why (newer rooms say). Once per change. */
  onHostChange?(id: number, from?: number, reason?: 'left' | 'away' | 'ejected'): void
  /** This player was ejected (or turned away as banished) from this world: the UI takes them to the lobby. */
  onEjected?(notice: { by: string; banish: BanishChoice; seconds: number | null }): void
  /** For moderators: this world's banishes, after asking (requestBanishes) or lifting one. */
  onBanishes?(list: { ref: string; name: string; seconds: number | null }[]): void
  /** For moderators: a banish could not be kept, the world's list is full of permanent ones. */
  onBanishRefused?(): void
  /** Vehicle kind chosen on the start screen. Falls back to `player.kind`, then 'buggy'. */
  kind?: VehicleKind
  /** Colours chosen on the start screen, as '#rrggbb'. */
  colors?: PlayerColors
  /** Sound effects; optional so networking runs without audio. */
  audio?: NetAudio
  /** Cosmetic arrival effect after a remote kind change; never holds replica physics. */
  onRemoteVehicleChanged?(vehicle: Vehicle): void
  /** First appearance after the replica reaches its spawn pose. */
  onRemoteArrival?(vehicle: Vehicle): void
  /**
   * A remote player or bot left: the departure effect (the arrival in reverse). The copy stays
   * in the game, undriven, until the returned promise settles, then is removed. Cosmetic only.
   */
  onRemoteVehicleLeaving?(vehicle: Vehicle): Promise<void> | void
  /** End a departure now (the same player or bot is back). Resolves its promise. */
  cancelRemoteDeparture?(vehicle: Vehicle): void
  /** Bot manager; optional, may also be attached later with `net.attachBots`. */
  bots?: NetBots
  /** The match display (shell.setMatchState): called on every game state change; null clears. */
  setMatchState?(state: MatchState | null): void
  /** Seeded name generator (src/ui/data/names.ts), injected so networking imports no UI. */
  names?(seed: string, kind: 'bot' | 'player' | 'world'): string
  /** A bot's hidden role, "Dust Clerk", for its voice; never shown as part of its name. */
  botRole?(seed: string): string
  /** Minimap markers for remote players, bots and the hill, a few times a second. */
  setMapEntities?(entities: MapMarker[]): void
  /** Text lines for the HUD (player list, scores, connection state). */
  setStatus(lines: string[]): void
}

/** The shell's match display contract. Scores and target are points (seconds held on the hill). */
export interface MatchState {
  mode: 'tag' | 'koth'
  holderName: string | null
  holderIsYou: boolean
  contested: boolean
  scores: { name: string; score: number; you?: boolean }[]
  target: number
  winner: string | null
  /** The winner's body colour, '#rrggbb', while there is a winner. */
  winnerColor?: string
  /** Whole seconds until the next round, while there is a winner. */
  nextRoundIn?: number
}

/** Same shape as the shell minimap's MapEntity. Heading is radians about +Y, 0 facing -Z. */
export interface MapMarker {
  x: number
  z: number
  heading: number
  color: string
  accent?: string
  kind?: 'person' | 'bot' | 'zone' | 'flare' | 'landmark' | 'surf'
  /** Landmark subtype for 3-tier vector iconography and layer filtering (#557). */
  landmark?: LandmarkKind
  feature?: TerrainLandmark['feature']
  /** The viewer hears this player speaking in room voice (#852). */
  speaking?: boolean
  /** A flare's remaining life, 1 new to 0 gone. */
  fade?: number
  zorbed?: boolean
  it?: boolean
  self?: boolean
}

/** Something that happened, for the HUD and for automated checks. */
export interface NetEvent {
  at: number
  text: string
}

/** Contact closer than this counts as touching. */
const CONTACT_DIST = 0.05
/** Physics steps of our own velocity kept: 0.6 s, the window a relayed push looks back over. */
const VEL_HISTORY = 30
const EMPTY_STUCK: Record<number, unknown> = {}
const FRAME_GAP_CAP = 1024

/** A relayed push is believed only from a vehicle within this distance on our screen, m. A
 * rammer's copy trails it by its speed times the playback delay, a few metres at most. */
const SHOVE_REACH = 15

/** Do not repeat a ram report for the same pair more often than this, in seconds. */
const RAM_REPEAT = 0.5
/** Heartbeat interval for a hidden tab, ms. Browsers allow about one timer a second there. */
const HEARTBEAT_MS = 1000
/** How long a new arrival waits to hear where the others stand, and the most one frame can count towards it (padWaitOver). */
const PAD_WAIT_MS = 250, PAD_WAIT_STEP_MS = 50
/** A gap this long since our last frame means our main thread, not the network, was slow. */
const LOCAL_STALL_MS = 250

/** Seconds between rebuilds of the status lines, match state and name tag text. */
const UI_INTERVAL = 0.2

/** Compact signature of the terrain generator parameters that gateway rings sit on (#987). */
function terrainGroundKey(): string {
  const parts: string[] = []
  for (const id of TERRAIN_PARAM_IDS) parts.push(`${id}=${params.get(id)?.value ?? ''}`)
  return parts.join('&')
}

// Every vehicle kind the game can build must be one the server accepts.
type KindsCovered = VehicleKind extends WireVehicleKind ? true : false
const kindsCovered: KindsCovered = true
void kindsCovered

/** Optional vehicle features another module is adding; called only if present. */
interface VehicleExtras {
  kind?: string
  config?: number
  setColors?(body: string, accent: string, trim?: string, skin?: string): void
}

/** Seconds a bot holds its fire at someone who was just tagged or knocked (the Foreman's "a couple of seconds"). */
const BOT_HOLD_AFTER_HIT = 2.5
/** Seconds between two bots' shots at the same target: they take turns, never all at once. */
const BOT_STAGGER = 1.5

/** The threats answer when no Pester is out (BotGearHooks.threats); shared, never written. */
const NO_THREATS: readonly never[] = []

export class NetClient implements System {
  readonly clock = new ServerClock()
  private readonly raceBridge: RaceBridge
  readonly conn: Connection
  private localAfterFull = false
  /** True while playing solo with local bots because the backend is offline or unreachable (#1332). */
  private localOffline = false
  joinStatus = ''
  /** Overflow public room handed out by the Worker ('lobby#2', 'public-alpine#2', etc.), when active. */
  private assignedRoom: string | null = null
  /** Public room that just refused us as full, so the next assign skips it. */
  private refusedRoom: string | null = null
  /** The room the chat log and this screen's mutes belong to, as it named itself. */
  private chatRoom: string | null = null
  private overflowRetries = 0
  private busyRetries = 0
  private roomRecovery?: AbortController
  private helloSent = false
  private creatorRevision = 0
  private helloCreatorRevision = 0
  private roomCreatorSync = false
  private offeredSierra = false
  private welcomedAt = -Infinity
  readonly lasers: Lasers
  /** Impacts push nearby vehicles this client simulates (Gear lane). */
  readonly blast: Blast
  /** Gear in hand (Gear lane, src/gear). With only the tag beam allowed, nothing changes. */
  private readonly botGear = new Map<number, BotGear>()
  readonly gear: GearRack
  readonly bungee: Bungee
  readonly yoink: Yoink
  readonly bigRed: BigRed
  /** Other vehicles' Plasma Thunder charges, drawn along their aim from what the room relays. */
  readonly remoteCharges: RemoteCharges
  /** When to tell the room our own charge and aim, and each bot's we simulate (shared/chargeAim.ts). */
  private readonly chargeAim = new ChargeAimReporter()
  private readonly botChargeAim = new Map<number, ChargeAimReporter>()
  /** The room relays charge aims (its welcome says so); an older room is told nothing. */
  private roomChargeAim = false
  /** The room relays ice floe records (#1019); without it this client simulates every floe alone. */
  private roomFloes = false
  /** Which client simulates each loaded ice floe, and what the others follow (floeSync.ts). */
  readonly floeSync = new FloeSync({
    now: () => this.clock.now(),
    me: () => this.id,
    relayed: () => this.roomFloes && this.connected,
    // A copy: the record's buffer is reused for the next floe.
    send: bytes => this.conn.send(bytes.slice() as Uint8Array<ArrayBuffer>),
    delayOf: id => this.remotes.get(id)?.delay ?? 0.1,
    ageOf: id => this.remotes.get(id)?.buffer.ping || 0.05,
  })
  /** The room relays horns (#847). An older room would log ours as a malformed message. */
  private roomHorn = false
  private roomTunes = false
  /** This room agrees animals' trips (welcome `creatures`, shared/creatureEvents.ts). */
  private roomCreatures = false
  /** This room relays shared Portal Gun pairs (`portal`, #37). */
  private roomPortals = false
  /** The room accepts player reports (its welcome announced `canReport: true`). */
  private roomCanReport = false
  /** Pending report-result callbacks keyed by target player id. */
  private readonly pendingReports = new Map<number, { resolve: (result: ReportResult) => void; timer: ReturnType<typeof setTimeout> }[]>()
  readonly pesters: Pesters
  readonly portals: PortalGun
  /** Which remote vehicles a round world lets this frame skip (roundCull.ts). */
  private readonly remoteCull = new RoundCull()
  /** Remote players and remote bots, by id. */
  readonly remotes = new Map<number, RemotePlayer>()
  /** New remotes are compiled before they show, people first and bots one at a time (arrivals.ts). */
  readonly arrivals = new RemoteArrivals(vehicle => {
    if (this.ctx.remoteSeen?.(vehicle as Vehicle)) return
    this.ctx.onRemoteVehicleChanged?.(vehicle as Vehicle)
  }, undefined, (vehicle, person) => this.ctx.remoteUnseen?.(vehicle as Vehicle) ?? arrivalTurn(vehicle, person))
  readonly players = new Map<number, PlayerInfo>()
  /** public, universe or private (welcome): who may moderate here (shared/moderation.ts). Unknown before welcome. */
  roomKind: RoomKind | null = null
  /** Bots' personality overrides in this room, by bot id (welcome and 'bot-traits'). */
  readonly botTraits = new Map<number, BotTraits>()
  /** Bots' vehicle overrides in this room, by bot id (welcome and 'bot-kind'). */
  readonly botKindOverrides = new Map<number, BotVehicleKind>()
  /** Whether the room accepts `bot-play` consent/cooldown sync (#978). */
  private roomBotPlay = false
  /** Per-player playful-bot consent and remaining cooldown anchored to monotonic seconds (#978). */
  private readonly botPlay = new Map<number, { state: BotPlayState; at: number }>()
  /** Names of players who just left, so the host line can name a host who has gone. */
  private readonly departed = new Map<number, string>()
  readonly events: NetEvent[] = []
  /** Chat lines, mutes and display rules (src/net/chat.ts). */
  readonly chat: ChatChannel
  private voice?: VoiceControl
  /** Whose microphone is open to the room, true, or off, false, as the room last said (#966). */
  private readonly mics = new Map<number, boolean>()
  /** Counts the room's words about microphones, so the player list knows to look again. */
  micsRevision = 0
  private voiceRoom = 0
  private readonly listenerAbort = new AbortController()
  private readonly offHooks: (() => void)[] = []

  /** A welcome into a room that offers voice: the control exists from then on, voice still off. */
  private async enterVoiceRoom(id: number, room: string) {
    const epoch = ++this.voiceRoom
    const audio = this.ctx.audio
    if (!this.ctx.mountVoice || !audio?.attachSpeech || !audio.unlock) return
    if (!this.voice) {
      const { VoiceControl } = await import('../voice/VoiceControl')
      if (epoch !== this.voiceRoom || !this.connected || this.disposed) return
      this.voice ??= new VoiceControl({
        switches: this.ctx.voiceSwitches ?? { elementVoice: false, listenOnly: false, echoCancellation: true, relayOnly: false },
        name: peer => this.displayName(peer),
        otherHumans: () => [...this.players.values()].filter(p => !p.bot && p.id !== this.id).length,
        audio: {
          get voiceContext() { return audio.voiceContext },
          unlock: audio.unlock.bind(audio), attachSpeech: audio.attachSpeech.bind(audio),
          onLoadingAudioChange: audio.onLoadingAudioChange?.bind(audio),
          setSpeechPresence: audio.setSpeechPresence?.bind(audio),
        },
        send: msg => this.send(msg), isHost: () => this.isHost,
        muted: peer => this.chat.muted.has(peer),
        mutedIds: () => [...this.chat.muted],
        setMuted: (peer, muted) => this.chat.mute(peer, muted),
        onMuteChange: callback => this.chat.onChange(callback),
        position: peer => this.remotes.get(peer)?.vehicle.object.position,
        listenerReach: () => audio.listenerReach ?? 0,
        mountVoice: this.ctx.mountVoice,
        unmountVoice: this.ctx.unmountVoice,
        overlay: this.ctx.voiceOverlay,
        panelsOpen: this.ctx.voicePanelsOpen,
        paused: () => this.pauseReason === 'user',
        isTyping: () => this.ctx.game.input.typing,
      })
    }
    this.voice.setSelf(id)
    this.voice.attach(room)
  }

  /** The socket dropped, or this room offers no voice: voice ends; the Voice tab stays. */
  private leaveVoiceRoom() {
    this.voiceRoom++
    this.voice?.detach()
  }

  id = 0
  slot = 0
  game: GameState = {
    it: 0, scores: {}, host: 0, locked: false, mode: MODE_EXPLORE,
    koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
  }
  /** Counts for automated checks. */
  stats = { stuck: 0, shoves: 0, statesSent: 0, statesReceived: 0, rams: 0, hitsTaken: 0, hitsJudged: 0, shotsFired: 0, heartbeats: 0, botStatesSent: 0 }

  private kind: WireVehicleKind
  /** The local vehicle's configuration as announced (protocol.ts cleanVehicleConfig); 0 is the standard build. */
  private vcfg = 0
  private colors: [string, string]
  /** Our trim colour (issue 529), sent beside the pair as `trim`. */
  private trim: string
  private skin: string
  private bots: NetBots | null
  private wasHost = false
  /** The shell's play state last frame: leaving play (Exit world) drops the gear. */
  private wasDriving = false
  /** Changes on every welcome or transfer of room authority, even between two render frames. */
  hostTerm = 0
  private welcomed = false
  private oversizedMessages = 0
  private readonly recordOversize = (length: number) => {
    if (++this.oversizedMessages === 1) console.warn(`Dropped oversized room message (${length} characters). See Copy diagnostics for the session count.`)
  }
  private sessionDrops = 0
  private roomDecisions?: string[]
  private interruptedBy?: number
  private sessionRejoins = 0
  private everWelcomed = false
  private arrivalSpawnNeeded = true
  /** Fresh arrival pad used before reveal, so finishArrivalPlacement can step aside if someone arrived during warmup (#1197). */
  private arrivalPlacedPad: { pad: THREE.Vector3; heading: number } | null = null
  private offlineArrival: 'waiting' | 'rebuilding' | null = null
  private readonly spotNormal = new THREE.Vector3()
  private pendingPadStack: {
    pad: THREE.Vector3
    heading: number
    expected: Set<number>
    seen: Set<number>
    occupants: MaterializationOccupant[]
    /** Index into `occupants` by remote player id so late joins and moves update cleanly (#1197). */
    indexById?: Map<number, number>
    /** Milliseconds waited so far, and when that was last counted (padWaitOver). */
    waited: number
    counted: number
    /** True when the room host adjusted solar time before reveal, so `?meet=` re-checks camp seating (#1274). */
    clockChanged?: boolean
  } | null = null
  /**
   * World settings changed here while the connection was down, newest value each: the socket
   * drops what is sent while it is closed, and the welcome then replaces our world with the
   * room's. A host gets them back on the next welcome (resendUnsent).
   */
  private readonly unsentWorld = new Map<string, ParamValue>()
  /** Display name changed while disconnected or awaiting welcome; sent once after welcome if the room still shows another. */
  private unsentName: string | null = null
  /** Location-sharing toggle changed while disconnected or awaiting welcome; sent once after welcome. */
  private unsentShareLocation: boolean | null = null
  /** The room's welcome said it takes several world settings in one message (#967). */
  private roomBatchesParams = false
  /** World settings changed in one tick leave as one message (src/net/paramOutbox.ts). */
  private readonly paramOutbox = new ParamOutbox(msg => this.conn.send(JSON.stringify(msg)), () => this.roomBatchesParams)
  private sendTimer = 0
  private pingTimer = 0
  private pingsSent = 0
  private lastPingAt = -Infinity
  private lastFire = -Infinity
  private lastPester = -Infinity
  /** performance.now() at the start of the latest frame, to spot local main thread stalls. */
  private frameAt = 0
  /** Until this performance.now(), states are still the backlog of a stall the frame loop saw. */
  private stallUntil = 0
  /** Speaks for us while the game is paused or the page hidden; see PausedHeartbeat.ts. */
  private readonly heartbeat = new PausedHeartbeat({
    interval: HEARTBEAT_MS,
    send: () => this.sendHeartbeat(),
    // Whatever we measured while paused (or before) says nothing about now: start over.
    resumed: () => this.onResumed(),
  })
  private readonly marker: TagMarker
  /** The guard and lava rescue built around the vehicle we drive; see LocalSeat.ts. */
  private readonly seat: LocalSeat<Vehicle, BoundsGuard, LocalRescue>
  private get bounds(): BoundsGuard { return this.seat.bounds }
  private get rescue(): LocalRescue { return this.seat.rescue }
  private readonly tags: NameTags
  private readonly hill: HillMarker
  /** Pushes relayed from players who rammed us, waiting to see if our physics felt them. */
  private readonly shoves = new ShoveQueue()
  /**
   * Our velocity a tenth of a second ago: what we had before a contact began. The step in
   * which a contact is first seen may already have spent most of our speed on it.
   */
  private preVel: [number, number, number] = [0, 0, 0]
  private readonly velHistX = new Float64Array(VEL_HISTORY)
  private readonly velHistY = new Float64Array(VEL_HISTORY)
  private readonly velHistZ = new Float64Array(VEL_HISTORY)
  private velHistHead = 0
  private velHistCount = 0
  private zoneTimer = 0
  private mapTimer = 0
  private readonly mapLayersScratch: MapLayerVisibility = { show: true, bases: true, landmarks: true, minorFeatures: true, players: true }
  /** Seconds until the status lines, match state and name tag text are next rebuilt. */
  private uiTimer = 0
  /** Something those show has changed (a room message, an event): rebuild on the next frame. */
  private uiDirty = true
  /** The name tags' list, reused between frames; its text is rebuilt with the status. */
  private readonly tagList: TagInfo[] = []
  /** A name tag carried a speaking mark last frame, so one more pass clears it. */
  private tagsSpoke = false
  private localZone: HillZone | null = null
  private localZoneKey = ''

  /** A safety net moving our vehicle is a bug: tell the room server's log. */
  private readonly offRescue = onRescue((cause) => { if (this.connected) this.send({ type: 'rescued', cause }) })

  constructor(private readonly ctx: NetContext) {
    const { game, player } = ctx
    // Our horn, told to a room that relays horns (#847). The audio paces it; we only pass it on.
    if (ctx.audio) {
      ctx.audio.onHornDown = hz => { if (this.connected && this.roomHorn) this.send({ type: 'horn', hz, hold: true }) }
      ctx.audio.onHornUp = ms => { if (this.connected && this.roomHorn) this.send({ type: 'horn', end: ms }) }
      // With the room gone the list of people lingers, and a horn on its own is the plain one.
      ctx.audio.hornVoice = () => this.connected ? this.hornPlace(this.id) : 0
    }
    this.kind = cleanKind(announcedKind(ctx.kind)) ?? cleanKind((player as VehicleExtras).kind) ?? 'buggy'
    this.vcfg = cleanVehicleConfig((player as VehicleExtras).config)
    this.lastPlayerTeleportSeq = player.teleportSeq ?? 0
    this.colors = [cleanColor(ctx.colors?.body) ?? DEFAULT_COLORS[0], cleanColor(ctx.colors?.accent) ?? DEFAULT_COLORS[1]]
    this.skin = cleanColor(ctx.colors?.skin) ?? DEFAULT_SKIN
    this.trim = cleanColor(ctx.colors?.trim) ?? DEFAULT_TRIM
    this.bots = ctx.bots ?? null
    if (this.bots) this.bots.remote = true
    this.assignedRoom = loadSavedPublicSeat(this.ctx.room)
    this.conn = new Connection(() => this.wsUrl())
    this.chat = new ChatChannel({
      selfId: () => this.id,
      nameOf: (id) => this.displayName(id),
      colorOf: (id) => isBotId(id) ? botColors(id - BOT_ID_BASE)[0] : this.players.get(id)?.colors[0] ?? DEFAULT_COLORS[0],
      roleOf: (id) => isBotId(id) ? undefined : this.players.get(id)?.role,
      connected: () => this.connected,
      send: (msg) => this.send(msg),
    })
    this.raceBridge = new RaceBridge({
      now: this.roomNow,
      role: () => ({ id: this.id, host: this.isHost, connected: this.connected }),
      synced: () => this.clock.synced,
      bots: () => this.bots,
      candidates: () => !raceAuto.value ? [] : [
        { id: this.id, vehicle: this.ctx.player, active: this.raceBridge.driving && !document.hidden, human: true },
        ...liveBots(this.bots?.vehicles ?? [], this.ctx.game.world).map(([id, vehicle]) => ({ id, vehicle, active: !document.hidden, human: false })),
      ],
      send: message => this.send(message),
    })
    this.blast = new Blast(game, {
      vehicleIds: () => this.vehicleIds(),
      bodyOf: (id) => this.vehicleOf(id)?.body,
      owns: (id) => this.ownsVehicle(id) && !materializing(this.vehicleOf(id)),
      wrapSize: () => this.wrapSize,
      onFloraBlast: (at, radius, strength) => { this.ctx.terrain.blastFlora?.(at, radius, strength) },
    })
    this.lasers = new Lasers(game, {
      onImpact: (at, red, share) => this.blast.at(red ? 'thunder' : 'tag', at, share),
      isFloraBody: (h) => this.ctx.terrain.hasFloraBody?.(h) ?? false,
      onWorldHit: (h, at, dir, red) => {
        const s = red ? 34 : 18
        this.ctx.terrain.impulseFloraByBody?.(h, dir.x * s, dir.y * s, dir.z * s, at.y)
        this.ctx.terrain.impulseFloraAt?.(at, dir, red ? 1.5 : 0.9)
      },
      bodyOf: (id) => this.vehicleOf(id)?.body,
      centreOf: (id, alpha, out) => {
        const v = this.vehicleOf(id)
        if (!v) return false
        v.drawnCockpit(alpha, out)
        return true
      },
      poseOf: (id, alpha, at, turn) => {
        const v = this.vehicleOf(id)
        if (!v) return false
        v.drawnCentre(alpha, at); v.drawnQuaternion(alpha, turn)
        return true
      },
      seatedIn: (id) => { const seat = game.camera.userData.seat; return Boolean(seat) && seat === this.vehicleOf(id)?.object },
      noseOf: (id, out) => {
        const v = this.vehicleOf(id)
        if (!v) return false
        noseWorld(v, out)
        return true
      },
      judgedId: (h) => this.judgedId(h),
      // Impacts look like what they struck: dust on sand, steam on water (gear/impact).
      terrain: () => this.ctx.terrain,
      // Plasma Thunder (gear/thunderRules.ts): the vehicles this client judges for its fuse,
      // whose ends it reports, and where the room is told it went off.
      judged: () => this.judgedVehicles(),
      ownsShot: (shooter) => !this.connected || shooter === this.id || (isBotId(shooter) && this.isHost),
      onDetonate: (shooter, shot, cause, at, victim) => {
        if (!this.connected) return
        const where = this.canonical([at.x, at.y, at.z])
        this.send(victim === undefined || victim === this.id ? { type: 'detonate', shooter, shot, at: where, cause } : { type: 'detonate', shooter, shot, at: where, cause, victim })
      },
      colorsOf: (id) => { const v = this.vehicleOf(id); return v ? [new THREE.Color(v.colors.body), new THREE.Color(v.colors.accent)] : undefined },
      onBurst: (shooter, at, cause, delay) => this.thunderBurst(shooter, at, cause, delay),
      onQuench: (_shooter, at) => {
        this.gearCue('bigRedFizzle', at)
        this.ctx.terrain.impulseFloraAt?.(at, { x: 0, y: -1, z: 0 }, 1.2)
      },
      isVehicleBody: (h) => [...this.remotes.values()].some((r) => r.vehicle.body.handle === h),
      interceptShot: (victim, at, vel, red) => {
        const v = this.vehicleOf(victim) as (Vehicle & { interceptProjectile?(at: THREE.Vector3, vel: THREE.Vector3, red: boolean): { deflected: boolean; newVel: [number, number, number]; normal: [number, number, number] } }) | undefined
        return v?.interceptProjectile ? v.interceptProjectile(at, vel, red) : null
      },
      onHit: (shooter, shot, victim, at, dir, red, soft) => {
        if (materializing(this.vehicleOf(shooter)) || materializing(this.vehicleOf(victim))) return
        if (victim === this.id) this.stats.hitsTaken++
        // Under water a shot tags and shoves nothing at all (#733).
        if (soft) { /* no shove */ }
        // Big Red shoves in every mode, with some lift. The judging client owns the victim.
        else if (red && bigRedPush.value > 0) {
          const body = this.vehicleOf(victim)?.body
          if (body) {
            const m = body.mass() * bigRedPush.value
            body.applyImpulse({ x: dir.x * m, y: dir.y * m + m * 0.25, z: dir.z * m }, true)
          }
        } else if (this.mode !== MODE_TAG && kothLaserPush.value > 0) {
          // On the hill, and in Explore where the beam is a toy, a beam shoves; in tag it
          // tags instead. The judging client owns the victim, so it applies it.
          const body = this.vehicleOf(victim)?.body
          if (body) {
            const m = body.mass() * kothLaserPush.value
            body.applyImpulse({ x: dir.x * m, y: dir.y * m + m * 0.2, z: dir.z * m }, true)
          }
        }
        this.stats.hitsJudged++
        this.hitAt.set(victim, this.ctx.game.time)
        this.ctx.audio?.play('laserHit', at, soft ? { level: waterSound.value } : undefined)
        // Plasma Thunder's contact goes to the room as its detonation (onDetonate), which counts as the hit.
        if (!this.connected || red) return
        this.send(victim === this.id ? { type: 'hit', shooter, shot } : { type: 'hit', shooter, shot, victim })
      },
    })
    this.followSeam(this.ctx.player)
    // Gear (Gear lane). The Bungee pulls only vehicles this client simulates.
    this.gear = new GearRack(game)
    this.bungee = new Bungee(game, {
      surface: this.grappleSurface,
      terrain: () => this.ctx.terrain,
      // Whale sharks (#717): adults hook and tow, young are passed through.
      movers: whaleSharkMovers,
      self: () => this.id,
      vehicleOf: (id) => this.vehicleOf(id),
      idOfBody: (h) => this.vehicleIdOfBody(h),
      owns: (id) => this.ownsVehicle(id),
      lagOf: (id) => this.remotes.get(id)?.delay ?? 0,
      wrapSize: () => this.wrapSize,
      now: () => this.clock.now(),
      inHand: () => this.gear.current === 'bungee',
      slingshotInHand: () => this.gear.current === 'bungee' || this.gear.current === 'yoink',
      // Sound is cosmetic: an audio build without these cue names must never stop the Bungee.
      cue: (name, at) => { try { this.ctx.audio?.cue?.(name, at) } catch { /* no such cue yet */ } },
      // Someone else's cord on us: ask its owner, through the room, to let go.
      unhook: (owner) => { if (this.connected) this.send({ type: 'unhook', from: owner }) },
      // Breaking free is Explore's: in the games a cord on you is part of the play.
      mayUnhook: () => this.connected && this.mode === MODE_EXPLORE,
      severedBy: (owner, by) => this.struckBy(owner, by),
      // Positions go on the wire inside the tile, like every other position.
      send: (cord) => {
        if (!this.connected) return
        if (cord.s === 'hook') this.send({ type: 'cord', cord: { ...cord, o: this.canonical(cord.o) } })
        else if (cord.s === 'on' && cord.at) this.send({ type: 'cord', cord: { ...cord, at: this.canonical(cord.at) } })
        else this.send({ type: 'cord', cord })
      },
    })
    this.yoink = new Yoink(game, {
      terrain: () => this.ctx.terrain,
      self: () => this.id,
      vehicleOf: (id) => this.vehicleOf(id),
      vehicleIds: () => this.vehicleIds(),
      owns: (id) => this.ownsVehicle(id),
      lagOf: (id) => this.remotes.get(id)?.delay ?? 0,
      wrapSize: () => this.wrapSize,
      inHand: () => this.gear.current === 'yoink',
      responding: (id) => this.remotes.get(id)?.responding ?? true,
      heldElsewhere: (id) => [...this.botGear.values()].some(g => g.yoink.holderOf(id) !== null),
      cue: (name, at) => this.gearCue(name, at),
      send: (y) => {
        if (!this.connected) return
        this.send({ type: 'yoink', y })
        // The room does not echo our own Yoink back, so a grab or fling on a bot we run that
        // has its cord on us is severed here (the room drops it for everyone else).
        if (this.isHost && (y.s === 'grab' || y.s === 'fling') && isBotId(y.to)) this.onStruck(y.to, this.id)
      },
    })
    this.bigRed = new BigRed(game, {
      body: () => this.ctx.player.body,
      object: () => this.ctx.player.object,
      muzzle: (out) => (this.ctx.player as { getBlasterMuzzleWorld?(out: THREE.Vector3): boolean }).getBlasterMuzzleWorld?.(out) ?? false,
      inHand: () => this.gear.current === 'red',
      cue: (name, at) => this.gearCue(name, at),
      fire: (d) => this.fire(d, undefined, 'red'),
    })
    this.remoteCharges = new RemoteCharges(game, { vehicleOf: (id) => this.vehicleOf(id) })
    this.pesters = new Pesters(game, {
      self: () => this.id,
      bodyOf: (id) => this.vehicleOf(id)?.body,
      vehicleIds: () => this.vehicleIds(),
      judges: (id) => this.ownsVehicle(id),
      onBurst: (at) => this.blast.at('chaser', at),
      heightAt: (x, z) => this.ctx.terrain.heightAt(x, z),
      wrapSize: () => this.wrapSize,
      inHand: () => this.gear.current === 'pester',
      launch: (target) => this.launchPester(target),
      canLaunch: () => this.ctx.game.time - this.lastPester >= pesterCooldown.value && this.pesters.mine < pesterMax.value,
      onCatch: (shooter, shot, victim, at, dir) => {
        if (materializing(this.vehicleOf(shooter)) || materializing(this.vehicleOf(victim))) return
        if (victim === this.id) this.stats.hitsTaken++
        // The caught player's own client bumps it, capped by the room's slider: a sender
        // cannot make this bigger.
        const body = this.vehicleOf(victim)?.body
        const bump = Math.min(pesterBump.def.max ?? 15, pesterBump.value)
        if (body && bump > 0) {
          const m = body.mass() * bump
          body.applyImpulse({ x: dir.x * m, y: m * 0.5, z: dir.z * m }, true)
        }
        this.stats.hitsJudged++
        this.gearCue('pesterCatch', at)
        if (!this.connected) return
        this.send(victim === this.id ? { type: 'hit', shooter, shot } : { type: 'hit', shooter, shot, victim })
      },
    })
    this.portals = new PortalGun(game, {
      self: () => this.id,
      localVehicle: () => this.ctx.player,
      terrain: () => this.ctx.terrain,
      wrapSize: () => this.wrapSize,
      inHand: () => this.gear.current === 'portal',
      cue: (name, at) => this.gearCue(name, at),
      onTransit: (rot, pos) => {
        this.ctx.onPortalTransit?.(rot, pos)
        this.ctx.game.invalidatePostHistory?.()
        if (this.connected && !this.heartbeat.paused && !document.hidden && !this.arrivalPlacementPending) {
          this.sendTimer = 0
          this.sendState()
        }
      },
      send: (portal) => {
        if (!this.connected || !this.roomPortals) return
        if (portal.slot === 'clear') this.send({ type: 'portal', portal })
        else this.send({ type: 'portal', portal: { ...portal, p: this.canonical(portal.p) } })
      },
    })
    this.gear.bind({ bungee: this.bungee, yoink: this.yoink, bigRed: this.bigRed, pesters: this.pesters, portals: this.portals, nameOf: (id) => this.displayName(id) })
    this.bots?.setGear?.(this.botDecisionHooks)
    this.bots?.setCreatureTow?.(this.creatureTowHooks)
    if (this.bots) this.bots.onBotBeforeSwap = this.handleBotBeforeSwap
    this.marker = new TagMarker(game)
    this.marker.local = player
    this.tags = new NameTags(() => game.camera, {
      ...(ctx.nameplates ?? { shell: document.body, visible: () => false, presentation: () => false }),
      scene: game.scene, wrapSize: () => this.wrapSize, terrainHit: terrainOcclusion(game.world),
    })
    this.hill = new HillMarker(game, ctx.terrain)
    this.seat = new LocalSeat(player, {
      makeBounds: (vehicle) => {
        const bounds = new BoundsGuard(vehicle, ctx.terrain)
        // Not announced: a net firing is a bug, logged through rescueLog (sent on below).
        return bounds
      },
      makeRescue: (vehicle) => {
        const rescue = new LocalRescue(game, ctx.terrain, vehicle)
        rescue.onStuck = () => {
          this.stats.stuck++
          this.event('In the lava: off the hill until you drive free')
          if (this.connected) this.send({ type: 'stuck', held: true })
        }
        rescue.onFreed = () => {
          this.event('You crawled free of the lava')
          if (this.connected) this.send({ type: 'freed' })
        }
        return rescue
      },
      add: (bounds) => game.add(bounds),
      remove: (bounds) => game.remove(bounds),
    })

    this.conn.onOpen = () => {
      this.helloCreatorRevision = this.creatorRevision
      const safe = <T>(fn: () => T, fallback: T): T => {
        try { return fn() } catch { return fallback }
      }
      // Only a new room consumes the hello's world. An existing room sends its own clock back.
      const world = params.snapshot('world', true)
      const room = this.ctx.room
      if (publicRecipeOf(room) && !createdPublicRoom(room)) {
        // A sparse hello normally omits seed 1. The preview pair must travel together.
        const pair = publicOffer({ seed: worldSeed.value, nameSeed: worldNameSeed.value },
          this.disconnectedAt ? Date.now() - this.disconnectedAt : 0,
          roomBuild.stands && this.droppedFrom?.room === room && this.droppedFrom.started)
        world['world.seed'] = pair.seed
        world['world.nameSeed'] = pair.nameSeed
      }
      if (world['terrain.alpineRelief'] === undefined && resumesLegacyAlpineHost(room, worldSeed.value)) {
        world['terrain.alpineRelief'] = 0
      }
      this.offeredSierra = world['terrain.kind'] === KIND_ALPINE && world['terrain.alpineAscent'] === 1
        && world['terrain.alpineRelief'] === ALPINE_SIERRA_SETTINGS['terrain.alpineRelief']
      if (world['sun.dayLength'] === undefined) world['sun.dayLength'] = planetDayLength(currentPlanet().id)
      // An older room may ignore a proposal. Sending it as regular params could replace its world.
      const worldOffer = this.ctx.proposeAlpineCreation ? { alpineCreation: world } : { params: world }
      const dev = safe(() => deviceFacts(this.ctx.game), undefined)
      const deviceLabel = safe(() => deviceLabelSync(), undefined)
      const generated = createdPublicRoom(room)
      const resumeRoom = generated ? room : exactPublicBase(room) ?? canonicalRoom(room)
      const claim = generated ? publicWorldClaim(room) : undefined
      this.send({
        type: 'hello', v: PROTOCOL_VERSION, largeWelcome: true, sparseWorld: true, buildSync: 1, modes: 2, alpineRelief4: true, terrainRevision: TERRAIN_REVISION, name: safe(() => playerName(), 'Explorer'), ...worldOffer,
        kind: this.kind, ...(this.vcfg ? { vcfg: this.vcfg } : {}), colors: this.colors, ...(this.skin !== DEFAULT_SKIN ? { skin: this.skin } : {}), ...(this.trim !== DEFAULT_TRIM ? { trim: this.trim } : {}), resume: safe(() => rejoinSecret(resumeRoom), undefined), page: PAGE_LOAD,
        ...(claim ? { claim } : {}),
        ...(this.droppedFrom?.room === room ? { startedWorld: this.droppedFrom.started } : {}),
        // Launch analytics (src/net/analytics.ts): anonymous id, version, device, backend,
        // quality and the entry campaign tag. An older room ignores them.
        ...safe(() => clientFacts(this.ctx.game.backend), { device: 'desktop', quality: 0 }),
        // Device and graphics capability (src/net/deviceFacts.ts): one device row per session.
        ...(dev ? { dev } : {}),
        ...(this.dropReport ? { drop: this.dropReport } : {}),
        // "Bots may play with me": only a no is sent; an older room ignores the field.
        ...(playWithMe.value ? {} : { play: false }),
        // The creator key, if this device holds one: the room grants the creator role for it.
        ...safe(() => helloCreatorField(), {}),
        // Roster: region and country shown unless the player said no; the device, display only.
        ...(safe(() => shareLocationPreference(), true) ? {} : { shareLocation: false }),
        ...(deviceLabel ? { deviceLabel } : {}),
        ...(DEVICE_MODEL.value ? { deviceModel: DEVICE_MODEL.value } : {}),
      })
      this.helloSent = true
      this.dropReport = null
    }
    this.conn.onFailedAttempt = (inARow) => {
      if (!this.connected && !this.outsideWorld && !this.localOffline) {
        this.localOffline = true
        cloudsAlone()
        this.updateBotRole()
        this.syncBotPlayerCount()
        this.uiDirty = true
      }
      reportEvent('ws_fail', inARow)
      if (inARow === 3) reportCrash('ws_connect', new Error('no connection after 3 attempts'))
    }
    this.conn.onText = (text) => {
      const msg = parseJson<ServerMessage>(text, 'welcome', this.recordOversize)
      if (msg) this.onMessage(msg)
    }
    // By first byte: an ice floe's record (#1019), or a vehicle's or bot's state.
    this.conn.onBinary = (data) => {
      if (data.byteLength > 0 && new Uint8Array(data, 0, 1)[0] === BIN_FLOE_STATE) this.floeSync.receive(data)
      else this.onState(data)
    }
    // 4003: the room gave this player's place to a newer connection with the same secret (a
    // duplicate tab, or this tab's own reconnect after it went quiet). Resuming would take the
    // place back, and two tabs that each go quiet at times would trade it forever: stop instead.
    // Ejected or banished: the 'ejected' message normally stops the connection first (onEjected).
    // Should that message never be handled, the close code alone still stops it, never a retry loop.
    this.conn.onClose = (code) => {
      if (this.welcomed && code !== CLOSE_REPLACED && code !== CLOSE_EJECTED && code !== CLOSE_ROOM_UNAVAILABLE) {
        this.interruptedBy = code
        reportRoomEvent('room_drop', code)
      }
      if (code === CLOSE_REPLACED) this.onReplaced()
      else if (code === CLOSE_EJECTED || code === CLOSE_ROOM_UNAVAILABLE) this.onRoomRefused(code)
      else if (code === CLOSE_BUSY) {
        this.busyRetries++
        const maxFastBusy = this.ctx.meet ? MEET_BUSY_RETRIES : 2
        // Busy is never a reason to leave (#1443): past the fast tries, the connection keeps its own pace.
        this.onDisconnect(true)
        if (this.busyRetries <= maxFastBusy) {
          const delay = this.ctx.meet ? 180 + Math.round(Math.random() * 160) : 250
          this.conn.reconnectSoon(delay)
        }
      }
      else this.onDisconnect()
    }

    const { signal } = this.listenerAbort
    window.addEventListener(CREATOR_KEY_EVENT, () => this.creatorChanged(), { signal })
    window.addEventListener('pagehide', () => {
      this.resumeAfterPageHide = !this.outsideWorld && !this.localAfterFull
      // Reloading a generated world should keep a held seat, including for its sole player.
      this.exitWorld(!createdPublicRoom(this.ctx.room))
    }, { signal })
    window.addEventListener('pageshow', e => { if (e.persisted && this.resumeAfterPageHide) this.returnToWorld() }, { signal })
    this.offHooks.push(params.onChange((id, value, source) => this.onParamChange(id, value, source)))
    // Registered after main.ts's listener, so this runs last and wins: our own slot, not 0.
    const offRegen = ctx.terrain.onRegenerate?.(() => this.onTerrainRegenerated())
    if (offRegen) this.offHooks.push(offRegen)
    document.addEventListener('visibilitychange', () => this.onVisibility(), { signal })
    // For the drop report: when the page was last hidden or frozen (a locked phone, an app
    // switch, a suspended background tab can kill the socket on this side only).
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.hiddenAt = performance.now() }, { signal })
    document.addEventListener('freeze', () => { this.frozenAt = performance.now() }, { signal })
    document.addEventListener('resume', () => { this.frozenAt = performance.now(); this.resyncClock() }, { signal })

    // The original fired with the mouse; nothing else uses a canvas click yet.
    const canvas = game.renderer.domElement
    canvas.addEventListener('pointerdown', (e) => { if (!game.input.suspended && !game.input.typing && pressHoldsFire(e)) game.input.mouseFire = true }, { signal })
    window.addEventListener('pointerup', () => { game.input.mouseFire = false }, { signal })
    window.addEventListener('blur', () => { game.input.mouseFire = false }, { signal })
  }

  start(): void {
    const g = this.ctx.game
    g.add(this, 'Network')
    g.add(this.lasers, 'Vehicle gear')
    g.add(this.gear, 'Vehicle gear')
    g.add(this.bungee, 'Vehicle gear')
    g.add(this.yoink, 'Vehicle gear')
    g.add(this.bigRed, 'Vehicle gear')
    g.add(this.pesters, 'Vehicle gear')
    g.add(this.portals, 'Vehicle gear')
    g.add(this.marker)
    this.seat.start()
    g.add(this.hill)
    this.conn.open()
  }

  /** Fixed descriptions only. A socket's reason string can contain arbitrary text. */
  private roomDecision(action: 'stop' | 'move', reason: string, code?: number): void {
    const recent = this.roomDecisions ??= []
    recent.push(`${action} (${reason}, ${code ?? 'no close'})`)
    if (recent.length > 3) recent.shift()
    reportRoomEvent(action === 'stop' ? 'room_stop' : 'room_move', code)
  }

  diagnosticLine(): string {
    const state = this.connected ? 'connected' : this.conn.state === 'open' ? 'awaiting welcome' : this.conn.state
    const rtt = this.connected && this.clock.synced ? Math.round(1000 * this.clock.rtt) + ' ms' : 'unavailable'
    const retry = this.conn.waitingForOnline ? 'waiting for network' : this.conn.retryPending
      ? `in ${Math.max(0, Math.ceil(this.conn.retryAt - performance.now()))} ms` : 'none'
    const page = typeof document === 'undefined' ? '' : `, visible ${!document.hidden}, focus ${document.hasFocus?.() ?? 'unknown'}`
    const closes = this.conn.closes.slice(-5).map(({ code, wasOpen }) => {
      const detail = code === CLOSE_BUSY ? ' busy' : code === CLOSE_RELEASE ? ' release' : ''
      return `${code}${detail}${wasOpen ? '' : ' before open'}`
    })
    return `Room connection: ${state}, drops ${this.sessionDrops}, rejoins ${this.sessionRejoins}, RTT ${rtt}, oversized messages dropped ${this.oversizedMessages}`
      + `, host ${this.isHost}, retry ${retry}${page}`
      + (this.disconnectedAt ? `, disconnected ${Math.max(0, Math.round((Date.now() - this.disconnectedAt) / 1000))} s` : '')
      + `, recent closes ${closes.join(', ') || 'none'}, room decisions ${this.roomDecisions?.join(', ') ?? 'none'}`
  }

  get room(): string {
    return this.ctx.room
  }

  /** The server's confirmed public destination for this visit. */
  get actualRoomName(): string | null {
    return this.connected ? this.assignedRoom : null
  }

  private outsideWorld = false
  private resumeAfterPageHide = false

  private closeRoom(deliberate = true): void {
    this.interruptedBy = undefined
    this.roomRecovery?.abort()
    this.roomRecovery = undefined
    this.roomCanReport = false
    this.clearPendingReports('failed')
    try { if (deliberate) this.send({ type: 'leave' }) }
    finally { this.conn.close() }
  }

  leaveWorld(): void {
    this.rememberRename(null)
    this.exitWorld(true, true)
  }

  /** Clear local match, hill beacon and (on explicit exit/switch) mode so Lobby and fresh rooms stay clean. */
  private resetLocalMatchState(resetMode: boolean): void {
    this.game = {
      it: 0, scores: {}, host: 0, locked: false, mode: MODE_EXPLORE,
      koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} },
    }
    this.localZone = null
    this.localZoneKey = ''
    this.zoneTimer = 0
    this.hill.setZone(null)
    this.marker.target = null
    if (resetMode && gameMode.value !== MODE_EXPLORE) params.set(gameMode.def.id, MODE_EXPLORE, 'remote')
    this.pushMatch()
  }

  private exitWorld(deliberate: boolean, resetMode = false): void {
    if (this.outsideWorld || this.localAfterFull) return
    this.outsideWorld = true
    this.localOffline = false
    this.pendingPadStack = null
    this.arrivalPlacedPad = null
    this.closeRoom(deliberate)
    this.onDisconnect(false)
    setCreatorSession(null)
    this.players.clear()
    this.unsentWorld.clear()
    if (deliberate) this.unsentShareLocation = null
    // A closing page writes its saved spot after this (core/resume.ts), and what it saves is only
    // brought back for a host: who was host stays readable until then (lastKnownHost, #1071).
    const host = resetMode ? 0 : this.game.host
    this.resetLocalMatchState(resetMode)
    this.game.host = host
  }

  returnToWorld(spawn = false): void {
    if (spawn && (this.outsideWorld || this.localAfterFull)) {
      this.arrivalSpawnNeeded = true
      this.offlineArrival = null
    }
    if (this.outsideWorld) {
      this.outsideWorld = false
      this.conn.open()
    } else if (spawn && this.localAfterFull) {
      this.localAfterFull = false
      this.joinStatus = ''
      this.refusedRoom = null
      this.overflowRetries = 0
      this.busyRetries = 0
      this.uiDirty = true
      this.conn.open()
    }
  }

  get arrivalPlacementPending(): boolean { return this.arrivalSpawnNeeded || !!this.pendingPadStack || this.looking !== undefined }

  /** A link's start is being looked for in pieces, and what comes when it is found. `hour`: the host set another meanwhile. */
  private looking?: { go(hour: boolean): void; hour: boolean }
  /** Nothing waits any more: a look is finished where it is asked for. */
  private hurried = false
  /** Have the link's start looked for, a little in every frame, then go on. At once where there is none to look for. */
  private afterLook(again: boolean, occupants: readonly MaterializationOccupant[], go: (hour: boolean) => void): void {
    const job = this.hurried ? undefined : this.ctx.arrivalLook?.(occupants.filter(o => o.human), again)
    if (!job) { this.looking = undefined; go(false); return }
    const look = this.looking = { go, hour: false }
    // Whatever went wrong in it, the visitor is put somewhere: the start is asked for all the same.
    const over = (): void => { if (this.looking === look) { this.looking = undefined; go(look.hour) } }
    void job.then(over, error => { console.error('Mira: the look for a start failed', error); over() })
  }

  /** The cover lifted before the room supplied its terrain. The local drive has already begun. */
  get rebuildingLateArrival(): boolean { return this.offlineArrival === 'rebuilding' }

  /** Finish before the lobby reveals play, including a room that could not answer in time. */
  finishArrivalPlacement(): void {
    this.hurried = true
    try { this.finishArrivalNow() } finally { this.hurried = false }
  }
  private finishArrivalNow(): void {
    const look = this.looking
    this.looking = undefined
    look?.go(look.hour)
    if (this.arrivalSpawnNeeded) {
      if (this.connected) this.placeArrivalAfterWelcome()
      else {
        this.arrivalSpawnNeeded = false
        this.offlineArrival = 'waiting'
        if (!this.ctx.restoreArrivalPose?.(true)) {
          this.ctx.onFreshArrival?.()
          const start = this.askedStart([])
          if (start) this.placePlayerAtMaterialization(start, [])
          else seatAfterRebuild(this.ctx.player, this.ctx.terrain, true, this.slot)
        }
      }
    }
    if (this.pendingPadStack) this.finishPadStack()
    const placedPad = this.arrivalPlacedPad
    this.arrivalPlacedPad = null
    if (placedPad && this.connected && this.isArrivalSpotObstructed(placedPad)) {
      const occupants = this.arrivalOccupants()
      this.placePlayerAtMaterialization({ position: placedPad.pad, heading: placedPad.heading }, occupants)
      this.announcePose()
    }
  }

  /**
   * Switch to another room in place (e.g. leaving Volcanic for Alpine via the galaxy lobby).
   * Closes the current socket cleanly, tears down per-room state, runs `beforeOpen` so world
   * parameters apply before the new hello without leaking to the old room, and connects.
   */
  switchRoom(nextRoom: string, beforeOpen?: () => void, byArch = false, preferred?: string | null): void {
    this.closeRoom()
    this.chat?.clearPendingEcho()
    this.ctx.proposeAlpineCreation = false
    this.disconnectedAt = 0
    this.outsideWorld = false
    this.leaveVoiceRoom()
    this.resetGear()
    this.raceBridge.disconnect()
    for (const id of [...this.remotes.keys()]) this.removeRemote(id)
    this.finishRemoteDepartures()
    this.players.clear()
    this.departed.clear()
    this.botTraits.clear()
    this.botKindOverrides.clear()
    this.botKinds.clear()
    this.botPlay?.clear()
    this.roomBotPlay = false
    this.unsentWorld.clear()
    this.rememberRename(null)
    this.unsentShareLocation = null
    if (this.flares) this.flares.length = 0
    this.hitAt?.clear()
    this.struck?.clear()
    this.botShotAt?.clear()
    this.shoves?.clear()
    this.botRams?.reset()
    this.remoteTints?.clear()
    this.welcomed = false
    this.everWelcomed = false
    this.arrivalSpawnNeeded = true
    this.arrivalPlacedPad = null
    this.looking = undefined
    this.offlineArrival = null
    this.pendingPadStack = null
    this.helloSent = false
    this.welcomedAt = -Infinity
    this.localAfterFull = false
    this.localOffline = false
    this.hostThroughDrop = false
    this.droppedFrom = null
    this.joinStatus = ''
    this.roomKind = null
    this.id = 0
    this.slot = 0
    this.refusedRoom = null
    this.overflowRetries = 0
    this.busyRetries = 0
    if (!byArch) this.clock.reset()
    // Across the arch the room clock is kept: every room of a server runs on the same one. The new room's welcome is often
    // read late, behind a page busy with the new world, and a clock set from it runs that much behind:
    // everyone there then has this player's first states as old ones and runs the vehicle on ahead (#993).
    this.pingsSent = 0
    this.lastPingAt = -Infinity
    this.wasHost = false
    if (this.bots) this.bots.remote = true
    this.syncBotPlayerCount()
    this.ctx.room = nextRoom
    this.ctx.meet = false
    this.ctx.meetFallbackRoom = undefined
    this.assignedRoom = preferred === undefined ? loadSavedPublicSeat(nextRoom) : preferred
    this.uiDirty = true
    this.resetLocalMatchState(true)
    beforeOpen?.()
    this.conn.open()
  }

  private publicSeatKey(room: string): string {
    return `mira.publicSeat.${canonicalRoom(room)}`
  }

  private saveAssignedSeat(base: string, seat: string): void {
    try {
      sessionStorage.setItem(this.publicSeatKey(base), seat)
    } catch { /* sessionStorage optional */ }
  }

  private clearAssignedSeat(base: string): void { forgetPublicSeat(base) }

  private wsUrl(): string {
    return roomWsUrl(this.ctx.room, this.assignedRoom, this.refusedRoom, this.ctx.meet === true)
  }

  private onRoomRefused(code: typeof CLOSE_EJECTED | typeof CLOSE_ROOM_UNAVAILABLE): void {
    if (code === CLOSE_EJECTED) {
      this.roomDecision('stop', 'ejected', code)
      this.stopExactJoin('You were ejected from this world.')
      return
    }
    if (this.fallbackMeetExactJoin()) {
      this.roomDecision('move', 'meet room unavailable', code)
      return
    }
    const room = this.ctx.room
    const base = exactPublicBase(room)
    if (!base || !exactPublicRoom(room)) {
      this.roomDecision('stop', 'room unavailable', code)
      this.stopExactJoin('This room could not be opened.')
      return
    }
    // Connection scheduled a retry before delivering the close. Stop it while reserving.
    // Only replace a previously confirmed room once. A failed first hello goes to assignment.
    const created = this.assignedRoom === room ? createdPublicRoom(room) : null
    this.roomDecision('move', created ? 'player-made world unavailable' : 'room unavailable', code)
    this.conn.close()
    clearPublicWorldClaim(room)
    this.assignedRoom = null
    this.unsentWorld.clear()
    if (!this.arrivalSpawnNeeded) this.offlineArrival = 'waiting'
    const recovery = this.roomRecovery = new AbortController()
    const replacement = created
      ? reopenPublicWorld(created.recipeId, { seed: worldSeed.value, nameSeed: worldNameSeed.value }, recovery.signal)
      : Promise.resolve(undefined)
    void replacement.then(world => {
      if (recovery.signal.aborted) return
      this.roomRecovery = undefined
      this.ctx.room = world?.room ?? base
      this.refusedRoom = null
      this.busyRetries = this.overflowRetries = 0
      if (!world) this.clearAssignedSeat(base)
      try { this.ctx.onPublicRoomRecovery?.(this.ctx.room) }
      finally { this.conn.open() }
    })
    this.onDisconnect(false)
  }

  /**
   * If a `?meet=` visitor clicked a stale canonical room row in the lobby directory that just filled
   * or emptied, transparently redirect to server-side seat assignment instead of stranding them (#1274).
   */
  private fallbackMeetExactJoin(refused?: string | null): boolean {
    const fallback = this.ctx.meetFallbackRoom
    if (!fallback || createdPublicRoom(this.ctx.room) || exactPublicBase(this.ctx.room) !== fallback) return false
    if (this.overflowRetries >= MEET_OVERFLOW_RETRIES) return false
    const failed = refused ?? exactPublicRoom(this.ctx.room)
    this.ctx.room = fallback
    this.ctx.meet = true
    this.refusedRoom = failed
    this.assignedRoom = null
    this.clearAssignedSeat(canonicalRoom(fallback))
    const delay = this.overflowRetries === 0 ? 150 : 180 + Math.round(Math.random() * 180)
    this.overflowRetries++
    this.conn.reconnectSoon(delay)
    return true
  }

  /** Known occupants for pre-reveal `?meet=` clock resync (#1274). */
  private meetClockOccupants(): MaterializationOccupant[] {
    const occupants: MaterializationOccupant[] = []
    for (const [id, r] of this.remotes) {
      const heard = this.shown(id) ? undefined : r.buffer.newest?.p
      const p = heard ? { x: heard[0], y: heard[1], z: heard[2] } : r.vehicle.body.translation()
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
        occupants.push({ x: p.x, y: p.y, z: p.z, human: !isBotId(id) })
      }
    }
    for (const b of this.bots?.vehicles ?? []) {
      const p = b.body.translation()
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
        occupants.push({ x: p.x, y: p.y, z: p.z, human: false })
      }
    }
    return occupants
  }

  get connected(): boolean {
    return this.conn.state === 'open' && this.welcomed
  }

  /** True while playing solo with local bots because the backend is offline or unreachable (#1332). */
  get offlineSolo(): boolean {
    return !this.connected && this.localOffline
  }

  /** Immediately activate local solo play with bots when entering while the backend is unreachable (#1332). */
  enterOfflineSolo(): void {
    if (this.connected || this.outsideWorld) return
    this.localOffline = true
    cloudsAlone()
    this.updateBotRole()
    this.syncBotPlayerCount()
    this.uiDirty = true
  }

  /** A room that accepts animals' trips is connected. */
  get creaturesAgreed(): boolean {
    return this.connected && this.roomCreatures
  }

  /** This client speaks for `id` to the room: it is ours, or a bot we drive as host. */
  speaksFor(id: number): boolean {
    return id === this.id || (isBotId(id) && this.isHost)
  }

  /** Propose an animal's trip; it plays here only once the room relays it back. */
  sendCreature(e: CreatureEvent): void {
    if (this.creaturesAgreed) this.send({ type: 'creature', e: encodeCreatureEvent(e) })
  }

  get isHost(): boolean {
    return this.connected && this.lastKnownHost
  }

  /**
   * Ask the room to have these bots of ours play a tune on their horns (#1023), first in line
   * first. It sounds here once the room relays it back. False when there is no such room to ask.
   */
  playBotTune(tune: number, band: readonly Vehicle[]): boolean {
    if (!this.isHost || !this.roomTunes || !this.bots) return false
    const ids = band.flatMap(v => { const i = this.bots!.vehicles.indexOf(v); return i < 0 ? [] : [BOT_ID_BASE + i] })
    if (ids.length) this.send({ type: 'tune', e: encodeHornTune({ tune, start: this.clock.now() + TUNE_LEAD, band: ids }) })
    return true
  }

  /** The pagehide save can run after our deliberate departure has closed the socket. */
  get lastKnownHost(): boolean {
    return this.id !== 0 && this.game.host === this.id
  }

  get locked(): boolean {
    return this.game.locked
  }

  /** Host only: lock shared sliders for everyone else. Returns false if not allowed. */
  setLocked(locked: boolean): boolean {
    if (!this.isHost) return false
    this.send({ type: 'lock', locked })
    return true
  }

  /** The rule set in force: the room's when connected, the local slider otherwise. */
  get mode(): number {
    return this.connected ? this.game.mode : gameMode.value
  }

  /** The hill zone in force: the room's (from the host) when known, else our own. */
  get zone(): HillZone | null {
    return (this.connected && this.game.koth.zone) || this.localZone
  }

  /** True if this client may change 'world' parameters right now. */
  get canEditWorld(): boolean {
    return !this.connected || !this.game.locked || this.isHost
  }

  /**
   * "Reset world to defaults" for the menu: every shared (world) parameter back to its default,
   * for everyone in the room, and a fresh round. Allowed when `canEditWorld` is (host, or
   * anyone while sliders are unlocked). Offline it resets this client's own world.
   * Returns false when not allowed. While something is built in the room, only whoever started
   * the world may (#542): the reset would take the ground from under it.
   */
  resetWorld(): boolean {
    if (!this.canEditWorld || (this.connected && roomBuild.stands && !roomBuild.isBuilder)) return false
    if (this.connected) {
      this.send({ type: 'reset' })
    } else {
      for (const p of params.all()) if (p.def.scope === 'world') params.set(p.def.id, p.def.default, 'local')
    }
    return true
  }

  /**
   * Drop live gear state: cords, carries, charges, Pesters and shots in flight. The one place
   * gear is reset, so no path that moves the player to another world forgets a system.
   *
   * 'all' is for a new world or leaving one (world change, Exit world, room leave): every
   * system and every bot's gear is cleared, other players' cords included, since a ground
   * anchor or a shot belongs to the old world. The player's own cord and carry are reported
   * off on the existing wires, and so are the bots' when we host them.
   *
   * Returning to the pad releases the player's gear. A vehicle swap keeps their attached
   * grapple because its owner and world anchor survive the switch.
   */
  resetGear(scope: 'all' | 'own' | 'swap' = 'all', options: { keepPortals?: boolean } = {}): void {
    if (scope !== 'all') {
      // An attached cord resolves its hitch from the current player each step.
      if (scope !== 'swap' || !this.bungee.attached) this.bungee.letGo('released')
      this.yoink.drop()
      this.bigRed.reset()
      this.reportCharges()
      return
    }
    this.lasers.reset()
    this.clearThunderTimers()
    this.blast.reset()
    this.bungee.reset()
    this.yoink.reset()
    this.bigRed.reset()
    this.pesters.reset()
    if (options.keepPortals) this.portals?.resetCrossingTracking()
    else this.portals?.clearAll()
    for (const controller of this.botGear.values()) controller.reset()
    // Tell the room each charge just dropped has ended, then forget the others': a new world.
    this.reportCharges()
    this.remoteCharges.reset()
  }

  /**
   * Tell the room our Plasma Thunder charge and where it is aimed, and the same for each bot we
   * simulate, so everyone else draws the funnel along that aim. A few small messages a second
   * while something is charging, none otherwise; bots at half the pace, since their messages
   * share this connection's budget with ours.
   */
  private reportCharges(): void {
    if (!this.connected || !this.roomChargeAim) {
      this.chargeAim.reset()
      this.botChargeAim.clear()
      return
    }
    const now = this.ctx.game.time
    const aim = this.bigRed.aim
    const mine = this.chargeAim.step(now, this.bigRed.charge, [aim.x, aim.y, aim.z])
    if (mine !== null) this.send({ type: 'charge', c: mine })
    if (!this.isHost) { this.botChargeAim.clear(); return }
    for (const [bot, controller] of this.botGear) {
      let reporter = this.botChargeAim.get(bot)
      if (!reporter) {
        if (controller.red.charge < 0) continue
        this.botChargeAim.set(bot, reporter = new ChargeAimReporter(0.3))
      }
      const a = controller.red.aim
      const c = reporter.step(now, controller.red.charge, [a.x, a.y, a.z])
      if (c !== null) this.send({ type: 'charge', bot, c })
    }
    // A bot whose gear is gone mid charge says nothing more; the others stop drawing it on their own.
    for (const bot of this.botChargeAim.keys()) if (!this.botGear.has(bot)) this.botChargeAim.delete(bot)
  }

  /**
   * The player switched vehicle in play: `vehicle` replaces the one networking was started
   * with. Call it after the new vehicle is in the game and the old one is about to be (or has
   * been) removed, in the same frame. It:
   *  - keeps an attached cord and releases carried gear;
   *  - points everything that reads the local vehicle at the new one (states sent, rams,
   *    tools, the "it" marker), and rebuilds the pad guard and lava rescue around it;
   *  - forgets the old vehicle's contact and velocity history, so the swap is not felt as a
   *    ram or a shove;
   *  - announces the new kind to the room (and colours, if given), as `setProfile` does, so
   *    everyone else rebuilds their copy of us.
   * No reload, no reconnect, and no new protocol: the room sees a profile change. Calling it
   * with the vehicle already in use only announces the profile.
   */
  setPlayer(vehicle: Vehicle, profile: { colors?: PlayerColors } = {}): void {
    if (vehicle !== this.ctx.player) {
      // Set down any carried gear while our vehicle still refers to the old body.
      try {
        this.resetGear('swap')
      } catch (err) {
        // Letting go is a courtesy to the room; it must never stop the swap.
        console.warn('gear not released on vehicle swap', err)
      }
      this.followSeam(vehicle)
      this.ctx.player = vehicle
      this.lastPlayerTeleportSeq = vehicle.teleportSeq ?? 0
      this.seat.swap(vehicle)
      this.marker.local = vehicle
      vehicle.isLocal = true
      this.velHistHead = 0
      this.velHistCount = 0
      this.preVel[0] = 0; this.preVel[1] = 0; this.preVel[2] = 0
      this.shoves?.clear()
      for (const r of this.remotes.values()) {
        r.touching = false
        r.lastContactAt = -Infinity
      }
      this.uiDirty = true
    }
    this.setProfile({ kind: vehicle.kind, config: vehicle.config, colors: profile.colors })
  }

  /** Announce a new vehicle kind or colours (the local vehicle itself is main.ts's to swap; see setPlayer). */
  setProfile(p: { kind?: VehicleKind; config?: number; colors?: PlayerColors }): void {
    const kind = p.kind ? cleanKind(announcedKind(p.kind)) : null
    if (kind && kind !== this.kind) this.resetGear('swap')
    // A configuration belongs to its kind: a new kind announced without one is the standard build.
    if (p.config !== undefined) this.vcfg = cleanVehicleConfig(p.config)
    else if (kind && kind !== this.kind) this.vcfg = 0
    if (kind) this.kind = kind
    if (p.colors) {
      this.colors = [cleanColor(p.colors.body) ?? this.colors[0], cleanColor(p.colors.accent) ?? this.colors[1]]
      if (p.colors.skin !== undefined) this.skin = cleanColor(p.colors.skin) ?? this.skin
      if (p.colors.trim !== undefined) this.trim = cleanColor(p.colors.trim) ?? this.trim
    }
    if (this.connected) this.send({ type: 'profile', ...this.vehicleProfile() })
  }

  /** Include defaults on both live edits and replays to clear a custom build, trim or skin. */
  private vehicleProfile() {
    return { kind: this.kind, vcfg: this.vcfg, colors: this.colors, trim: this.trim, skin: this.skin }
  }

  private get pendingRenameKey(): string { return `mira.pendingRename.${this.ctx.room}` }

  /** Only an explicit, unsent rename can override a held name after reloading this tab. */
  private rememberRename(name: string | null): void {
    this.unsentName = name
    try {
      if (name) sessionStorage.setItem(this.pendingRenameKey, name)
      else sessionStorage.removeItem(this.pendingRenameKey)
    } catch { /* In-memory replay still works without storage. */ }
  }

  /**
   * Take a new name in the room now and at every later hello. The room cleans it, may add a
   * number to tell two players apart, and takes one rename every RENAME_INTERVAL_MS; an older
   * room ignores the field and the name changes at the next join instead.
   */
  setName(name: string): void {
    chosenName = name.trim().slice(0, MAX_NAME_LENGTH)
    if (!chosenName) { this.rememberRename(null); return }
    if (this.connected) {
      this.rememberRename(null)
      this.send({ type: 'profile', name: chosenName })
    } else if (this.everWelcomed || this.helloSent) {
      this.rememberRename(chosenName)
    }
  }

  /** Remote colours ease to a newly announced tint (src/vehicles/tints.ts), by player id. */
  private remoteTints?: Map<number, TintTransition>
  private tintRemote(id: number, vehicle: VehicleExtras, colors: readonly [string, string], trim = DEFAULT_TRIM, skin = DEFAULT_SKIN): void {
    const target = { body: colors[0], accent: colors[1] }
    // The trim changes at once: the body and accent ease as before, and each step keeps it.
    const now = (vehicle as { colors?: PlayerColors }).colors
    if (now && (now.trim !== trim || now.skin !== skin)) vehicle.setColors?.(now.body, now.accent, trim, skin)
    const tints = this.remoteTints ??= new Map()
    let tint = tints.get(id)
    if (!tint) {
      const shown = (vehicle as { colors?: TintPair }).colors
      // Nothing to ease from: paint at once.
      if (!shown) { vehicle.setColors?.(target.body, target.accent, trim, skin); return }
      tint = new TintTransition(shown); tints.set(id, tint)
    }
    tint.set(target)
  }
  private updateRemoteTints(dt: number): void {
    if (!this.remoteTints) return
    for (const [id, tint] of this.remoteTints) {
      const r = this.remotes.get(id)
      if (!r) { this.remoteTints.delete(id); continue }
      if (tint.update(dt)) (r.vehicle as VehicleExtras).setColors?.(tint.current.body, tint.current.accent)
      if (!tint.active) this.remoteTints.delete(id)
    }
  }

  /** The shell supplies actual play state; connected lobby spectators cannot be drafted. */
  configureRaces(presentation: RacePresentation): void { this.raceBridge.configure(presentation) }
  get race() { return this.raceBridge.snapshot as Readonly<import('../../shared/protocol').RaceState> | null }
  leaveRace(): void { this.raceBridge.leave() }
  cancelRace(): void { this.raceBridge.cancel() }

  private readonly handleBotBeforeSwap = (index: number, oldBot: Vehicle): void => {
    const botId = BOT_ID_BASE + index
    const controller = this.botGear.get(botId)
    if (controller && controller.vehicle === oldBot) {
      if (this.isHost) controller.reset()
      controller.dispose()
      this.botGear.delete(botId)
      this.pesters.forget(botId)
    }
  }

  /** Attach the bot manager once it exists. */
  attachBots(bots: NetBots): void {
    if (this.bots && this.bots.onBotBeforeSwap === this.handleBotBeforeSwap) this.bots.onBotBeforeSwap = undefined
    this.bots?.setCreatureTow?.(null)
    this.bots?.setGear?.(null)
    this.bots?.setPlayerCount?.(1)
    this.bots = bots
    bots.onBotBeforeSwap = this.handleBotBeforeSwap
    bots.setGear?.(this.botDecisionHooks)
    bots.setCreatureTow?.(this.creatureTowHooks)
    bots.remote = !this.isHost
    this.syncBotPlayerCount()
    this.wasHost = !this.isHost // force the role switch to run on the next frame
  }

  // -------------------------------------------------------------------------------------
  // Fixed step
  // -------------------------------------------------------------------------------------

  fixedUpdate(dt: number): void {
    this.syncBotGear()
    for (const controller of this.botGear.values()) controller.fixedUpdate(dt)
    const player = this.ctx.player
    if (this.remotes.size > 0) {
      const now = this.clock.now()
      const lp = player.body.translation()
      const radius = netProxyRadius.value
      const blend = netProxyBlend.value
      const maxEx = netExtrapolate.value
      const interpDelay = netInterpDelay.value
      const maxDelay = netMaxDelay.value
      for (const [id, r] of this.remotes) {
        // Defensive: a replica whose body left the world (it should not happen: we own them).
        if (!bodyAlive(this.ctx.game.world, r.vehicle)) {
          r.releasePose()
          this.remotes.delete(id)
          this.dropChange(id)
          this.struck?.delete(id)
          this.hitAt?.delete(id)
          this.botShotAt?.delete(id)
          this.uiDirty = true
          continue
        }
        r.delay = r.buffer.delay(dt, interpDelay, maxDelay)
        r.wrapSize = this.wrapSize
        r.groundAt = this.groundAt
        r.iceSince = this.iceSince
        r.iceSeat = this.iceSeat
        r.iceShown = this.iceShown
        r.steer(now - r.delay, maxEx, lp, radius, blend)
        r.arriving = false
      }
    }
    this.applyShoves()
    const pv = player.body.linvel()
    this.velHistX[this.velHistHead] = pv.x
    this.velHistY[this.velHistHead] = pv.y
    this.velHistZ[this.velHistHead] = pv.z
    this.velHistHead = (this.velHistHead + 1) % VEL_HISTORY
    if (this.velHistCount < VEL_HISTORY) this.velHistCount++
    const back = this.velHistCount < 6 ? this.velHistCount : 6
    const preIdx = (this.velHistHead - back + VEL_HISTORY) % VEL_HISTORY
    this.preVel[0] = this.velHistX[preIdx]
    this.preVel[1] = this.velHistY[preIdx]
    this.preVel[2] = this.velHistZ[preIdx]

    // Firing, rate limited (VehicleMe.js 45-66). Works offline too.
    const t = this.ctx.game.time
    if (this.ctx.game.input.state.fire && this.gear.current === 'beam' && lasersAllowed.value && t - this.lastFire >= laserInterval.value) {
      this.lastFire = t
      const bearer = player as { getBlasterMuzzleWorld?(out: THREE.Vector3): boolean }
      const muzzleOrigin = bearer.getBlasterMuzzleWorld?.(this.blasterMuzzleTmp) ? this.blasterMuzzleTmp : undefined
      this.fire(beamAimDirection(this.ctx.game, player.body, muzzleOrigin))
    }
  }

  /**
   * Fire one laser from the local vehicle: straight ahead, along `direction`, or from the
   * muzzle toward the world point `target` (for aim assist and automated checks).
   */
  /**
   * Launch a Pester from the local vehicle at vehicle `target` (Gear lane). Rate and the
   * number out at once are the room's to enforce; this checks them too so the button does
   * nothing visible when the room would refuse.
   */
  launchPester(target: number | null): boolean {
    if (materializing(this.ctx.player) || !pesterAllowed.value || target === null) return false
    const t = this.ctx.game.time
    if (t - this.lastPester < pesterCooldown.value || this.pesters.mine >= pesterMax.value) return false
    this.lastPester = t
    const shot = this.lasers.aim(this.ctx.player.body, this.clock.now())
    shot.k = 'pester'
    shot.to = target
    shot.d = this.pesters.launchDirection(this.ctx.player.body)
    shot.boost = 0
    this.pesters.spawn(this.id, shot)
    this.gearCue('pesterLaunch', { x: shot.o[0], y: shot.o[1], z: shot.o[2] })
    if (this.connected) this.send({ type: 'fire', shot: { ...shot, o: this.canonical(shot.o) } })
    return true
  }

  /**
   * The sound of a shot leaving its muzzle at `o`: under water (not lava) a quieter tag shot for
   * either gear (#733: no Thunder crack under water); above, the gear's own. `thunder` for the
   * shooter's own Thunder, whose crack plays above water.
   */
  private shotSound(o: readonly [number, number, number] | number[], thunder: boolean): void {
    const at = { x: o[0], y: o[1], z: o[2] }
    const t = this.ctx.terrain
    const level = t.liquidHeightAt?.(at.x, at.z)
    const under = typeof level === 'number' && Number.isFinite(level) && at.y < level && t.liquidKindAt?.(at.x, at.z) !== 'lava'
    if (under) this.ctx.audio?.play('laserShot', at, { level: waterSound.value })
    else if (thunder) this.gearCue('thunderFire', at)
    else this.ctx.audio?.play('laserShot', at)
  }

  private readonly blasterMuzzleTmp = new THREE.Vector3()
  private readonly blasterDirTmp = new THREE.Vector3()

  private syncReyBlaster(): void {
    const player = this.ctx.player as Vehicle & {
      setBlasterGear?(active: boolean, mode?: 'beam' | 'red', aiming?: boolean, aimDirWorld?: THREE.Vector3, charge?: number): void
      getBlasterMuzzleWorld?(out: THREE.Vector3): boolean
    }
    if (!player.setBlasterGear) return
    const gear = this.gear.current
    const active = (gear === 'beam' || gear === 'red') && !this.outsideWorld
    if (!active) {
      player.setBlasterGear(false)
      return
    }
    const mode = gear === 'red' ? 'red' : 'beam'
    const charging = gear === 'red' && this.bigRed.charge >= 0
    const firingBeam = gear === 'beam' && this.ctx.game.input.state.fire && !this.ctx.game.input.suspended && !this.ctx.game.input.typing
    const aiming = charging || firingBeam
    const charge = charging ? this.bigRed.charge : 0
    let aimDir: THREE.Vector3 | undefined
    if (charging) {
      aimDir = this.blasterDirTmp.copy(this.bigRed.aim)
    } else if (aiming) {
      const origin = player.getBlasterMuzzleWorld?.(this.blasterMuzzleTmp) ? this.blasterMuzzleTmp : undefined
      const dir = beamAimDirection(this.ctx.game, player.body, origin)
      if (dir) aimDir = this.blasterDirTmp.set(dir[0], dir[1], dir[2])
      else {
        const r = player.body.rotation()
        aimDir = this.blasterDirTmp.set(0, 0, -1).applyQuaternion(this.blasterQuatTmp.set(r.x, r.y, r.z, r.w))
      }
    }
    player.setBlasterGear(true, mode, aiming, aimDir, charge)
  }

  private readonly blasterQuatTmp = new THREE.Quaternion()

  fire(direction?: [number, number, number], target?: { x: number; y: number; z: number }, kind?: 'red'): void {
    if (materializing(this.ctx.player) || (kind === 'red' && !bigRedAllowed.value)) return
    const shot = this.lasers.aim(this.ctx.player.body, this.clock.now())
    if (kind) shot.k = kind
    if (target && Number.isFinite(target.x) && Number.isFinite(target.y) && Number.isFinite(target.z)) {
      const size = this.wrapSize
      direction = [
        size > 0 ? wrapDelta(shot.o[0], target.x, size) : target.x - shot.o[0],
        target.y - shot.o[1],
        size > 0 ? wrapDelta(shot.o[2], target.z, size) : target.z - shot.o[2],
      ]
    }
    if (direction) {
      const dx = direction[0], dy = direction[1], dz = direction[2]
      const lenSq = dx * dx + dy * dy + dz * dz
      if (Number.isFinite(lenSq) && lenSq > 1e-12) {
        const invLen = 1 / Math.sqrt(lenSq)
        shot.d = [dx * invLen, dy * invLen, dz * invLen]
      }
    }
    const bearer = this.ctx.player as Vehicle & {
      getBlasterMuzzleWorld?(out: THREE.Vector3, dirWorld?: THREE.Vector3, red?: boolean): boolean
      onBlasterShot?(dirWorld?: THREE.Vector3, red?: boolean): void
    }
    if (bearer.getBlasterMuzzleWorld) {
      this.blasterDirTmp.set(shot.d[0], shot.d[1], shot.d[2])
      if (bearer.getBlasterMuzzleWorld(this.blasterMuzzleTmp, this.blasterDirTmp, kind === 'red')) {
        shot.o = [this.blasterMuzzleTmp.x, this.blasterMuzzleTmp.y, this.blasterMuzzleTmp.z]
        if (target && Number.isFinite(target.x) && Number.isFinite(target.y) && Number.isFinite(target.z)) {
          const size = this.wrapSize
          const dx = size > 0 ? wrapDelta(shot.o[0], target.x, size) : target.x - shot.o[0]
          const dy = target.y - shot.o[1]
          const dz = size > 0 ? wrapDelta(shot.o[2], target.z, size) : target.z - shot.o[2]
          const lenSq = dx * dx + dy * dy + dz * dz
          if (Number.isFinite(lenSq) && lenSq > 1e-12) {
            const invLen = 1 / Math.sqrt(lenSq)
            shot.d = [dx * invLen, dy * invLen, dz * invLen]
          }
        }
      }
      bearer.onBlasterShot?.(this.blasterDirTmp.set(shot.d[0], shot.d[1], shot.d[2]), kind === 'red')
    }
    this.lasers.spawn(this.id, shot)
    this.shotSound(shot.o, kind === 'red')
    this.stats.shotsFired++
    if (this.connected) this.send({ type: 'fire', shot: { ...shot, o: this.canonical(shot.o) } })
  }

  private gearCue(name: string, at: { x: number; y: number; z: number }): void {
    // Cosmetic audio must not interrupt a gear action if an older audio implementation is used.
    try { this.ctx.audio?.cue?.(name, at) } catch { /* unavailable cue */ }
  }

  postPhysics(dt: number): void {
    if (this.mode === MODE_KOTH) this.rescue.check()
    else this.rescue.release()
    this.cordHint()
    if (!this.connected) return
    if (this.arrivalSpawnNeeded) {
      // #993: an arch arrival is placed by the arch, on release (ctx.arrivalHeld).
      if ((this.ctx.terrain.ready === false && !this.ctx.arrivalDrivesOn?.()) || this.ctx.arrivalHeld?.()) return
      this.placeArrivalAfterWelcome()
    }
    if (this.looking) {
      this.ctx.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      return
    }
    if (this.pendingPadStack) {
      if (this.padWaitOver()) {
        this.finishPadStack()
        if (this.looking) return
      } else {
        this.ctx.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        return
      }
    }
    if (this.isHost && this.mode === MODE_KOTH) this.checkBotsStuck()
    this.detectRams()
    this.sendTimer += dt
    // While paused or hidden the heartbeat timer speaks for us (rendering may still tick in some cases).
    if (this.sendTimer >= 1 / netSendRate.value && !this.heartbeat.paused && !document.hidden) {
      this.sendTimer = 0
      this.sendState()
      if (this.isHost) this.sendBots()
    }
  }

  update(dt: number): void {
    if (this.pendingPadStack && this.padWaitOver()) this.finishPadStack()
    this.arrivals?.update()
    this.raceBridge.update()
    // Exit world opens the lobby over a still running game: let go of everything on the way out.
    const driving = this.raceBridge.driving
    this.voice?.update(driving)
    if (this.wasDriving && !driving) {
      if (this.connected && this.portals?.state !== 'idle') this.portals?.clearOwn()
      this.resetGear()
    }
    this.wasDriving = driving
    this.syncReyBlaster()
    for (const controller of this.botGear.values()) controller.update(dt)
    this.reportCharges()
    this.remoteCharges.update(dt)
    this.updateRemoteTints(dt)
    const frameAt = performance.now()
    // After a long task the browser often renders before it delivers the queued messages, so
    // the gap check in onState alone misses them: also distrust the next moment after a gap.
    if (frameAt - this.frameAt > LOCAL_STALL_MS) this.stallUntil = frameAt + LOCAL_STALL_MS
    this.recordFrameGap(frameAt, frameAt - this.frameAt)
    this.frameAt = frameAt
    this.pingTimer -= dt
    if (this.conn.state === 'open' && this.pingTimer <= 0) {
      // Quick pings at first to sync the clock, then a slow heartbeat.
      this.sendPing()
    }
    this.updateBotRole()
    const koth = !this.outsideWorld && this.mode === MODE_KOTH
    this.updateHill(dt, koth)
    const it = !this.outsideWorld && this.mode === MODE_TAG ? this.game.it : 0
    this.marker.target = it ? (this.vehicleOf(it) ?? null) : null
    const stuck = koth && this.connected ? this.game.koth.out : EMPTY_STUCK
    const holder = koth ? this.game.koth.holder : 0
    // A stuck vehicle stays in the world, visible and solid: nothing here is ever removed.
    // Our own vehicle may just have been shifted a tile across the seam: bring everyone along
    // before this frame is drawn.
    if (this.remotes.size > 0) {
      const here = this.ctx.player.body.translation()
      for (const r of this.remotes.values()) r.reimage(here)
      // Round world: other players and bots simulated elsewhere behind the camera or over the
      // horizon are not drawn (roundCull.ts), as the bots this client simulates are not. Through
      // the cull reason only, so an arrival's concealment is never undone here.
      this.remoteCull.begin(this.ctx.game.camera, this.ctx.game.scene)
      for (const r of this.remotes.values()) r.vehicle.setHidden(VehicleHidden.cull, this.remoteCull.hidden(r.vehicle.object.position))
    }
    this.placeHill()
    this.syncBotMatch()
    this.shareClock()
    // Text changes a few times a second at most, or when the room says something: building
    // every status line, the match state and each tag's words on every frame, and making the
    // shell compare them, was steady work and garbage for nothing anyone could read that fast.
    this.uiTimer -= dt
    const refresh = this.uiDirty || this.uiTimer <= 0
    if (refresh) {
      this.uiTimer = UI_INTERVAL
      this.uiDirty = false
      this.refreshTags(it, holder, stuck)
    }
    // Who is talking (#852): flagged every frame so the mark follows speech, not the slower word refresh.
    if (this.voice?.anySpeaking || this.tagsSpoke) {
      let any = false
      for (const tag of this.tagList) {
        const on = !tag.bot && this.voice?.isSpeaking(Number(tag.id)) === true
        tag.speaking = on
        any ||= on
      }
      this.tagsSpoke = any
    }
    // Tags still follow their vehicles every frame; only their words wait.
    this.tags.update(this.tagList)
    this.mapTimer -= dt
    if (this.ctx.setMapEntities && this.mapTimer <= 0) {
      this.mapTimer = 0.2
      this.ctx.setMapEntities(this.mapMarkers())
    }
    if (refresh) {
      this.ctx.setStatus(this.status())
      this.pushMatch()
    }
  }

  /** Rebuild the name tag list in place: one entry per remote vehicle, with its words. */
  private refreshTags(it: number, holder: number, stuck: Record<number, unknown>): void {
    const list = this.tagList
    let n = 0
    const add = (id: number, vehicle: Vehicle, state = '') => {
      if (id === this.id) return
      const tag = list[n] ?? (list[n] = { id: '', vehicle, name: '', note: '', bot: false, color: '' })
      n++
      tag.id = String(id); tag.vehicle = vehicle; tag.name = this.displayName(id); tag.bot = isBotId(id)
      tag.color = vehicle.colors.body
      // Only the room's word: a bot never carries a role.
      tag.role = tag.bot ? undefined : this.players.get(id)?.role
      let note = ''
      if (id === it) note = 'IT'
      if (id === holder) note = note ? `${note} · HILL` : 'HILL'
      if (id === this.game.host) note = note ? `${note} · HOST` : 'HOST'
      if (stuck[id]) note = note ? `${note} · STUCK` : 'STUCK'
      if (state) note = note ? `${note} · ${state}` : state
      tag.note = note
    }
    for (const [id, r] of this.remotes) if (this.shown(id)) add(id, r.vehicle, r.paused ? pausedNote(this.mics.get(id)) : !r.responding ? 'NOT RESPONDING' : '')
    if (this.bots && !this.bots.remote) for (const [id, vehicle] of liveBots(this.bots.vehicles, this.ctx.game.world)) {
      if (!this.remotes.has(id)) add(id, vehicle)
    }
    list.length = n
  }

  /** Each bot in the world, for Search (#1155). None while the world's settings keep them off the map. */
  eachBot(visit: (id: number, name: string, x: number, y: number, z: number) => void): void {
    const layers = effectiveMapLayers(hasCreatorAccess(), this.mapLayersScratch)
    if (!layers.show || !layers.players) return
    const size = this.wrapSize
    const add = (id: number, vehicle: Vehicle): void => {
      const p = vehicle.object.position
      visit(id, this.displayName(id), size > 0 ? wrapCoord(p.x, size) : p.x, p.y, size > 0 ? wrapCoord(p.z, size) : p.z)
    }
    for (const [id, r] of this.remotes) if (isBotId(id) && this.shown(id)) add(id, r.vehicle)
    if (this.bots && !this.bots.remote) {
      for (const [id, bot] of liveBots(this.bots.vehicles, this.ctx.game.world)) if (!this.remotes.has(id)) add(id, bot)
    }
  }

  private mapMarkers(): MapMarker[] {
    const list: MapMarker[] = []
    const layers = effectiveMapLayers(hasCreatorAccess(), this.mapLayersScratch)
    if (!layers.show) return list
    const now = this.ctx.game.time
    for (let i = this.flares.length - 1; i >= 0; i--) if (this.flares[i].until <= now) this.flares.splice(i, 1)
    for (const f of this.flares) if (f.from <= now) list.push({ x: f.x, z: f.z, heading: 0, color: f.color, kind: 'flare', fade: 1 - (now - f.from) / Math.max(0.01, f.until - f.from) })
    const it = this.game.mode === MODE_TAG ? this.game.it : 0
    // Colour is identity: each vehicle's own paint, as '#rrggbb' (Vehicle.setColors normalizes it).
    if (layers.players) {
      const add = (id: number, vehicle: Vehicle): void => {
        const p = vehicle.object.position
        const q = vehicle.object.quaternion
        // Heading from the forward (-Z) axis: atan2(-fx, -fz).
        const fx = -2 * (q.x * q.z + q.w * q.y)
        const fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
        list.push({ x: p.x, z: p.z, heading: Math.atan2(-fx, -fz), color: vehicle.colors.body, accent: vehicle.colors.accent, kind: isBotId(id) ? 'bot' : 'person', zorbed: vehicle.zorbed, it: Boolean(it) && id === it, speaking: this.voice?.isSpeaking(id) === true })
      }
      for (const [id, r] of this.remotes) if (this.shown(id)) add(id, r.vehicle)
      // The bots this client simulates (the host's, or everyone's offline) are not remotes.
      if (this.bots && !this.bots.remote) {
        for (const [id, bot] of liveBots(this.bots.vehicles, this.ctx.game.world)) if (!this.remotes.has(id)) add(id, bot)
      }
    }
    const zone = this.mode === MODE_KOTH ? this.zone : null
    if (zone) {
      const k = this.game.koth
      const color = k.contested ? '#bf26ff' : k.holder === this.id ? '#1aff40' : k.holder ? '#ff1f0d' : '#ffb814'
      list.push({ x: zone.x, z: zone.z, heading: 0, color, kind: 'zone' })
    }
    // Landmarks are default-on for all players (#557), filtered by the host's world layer controls
    // (with full visibility when the local session has authenticated full-visibility access).
    if (layers.bases || layers.landmarks || layers.minorFeatures) {
      const landmarks = this.ctx.terrain.landmarks?.()
      if (landmarks) {
        for (let i = 0; i < landmarks.length; i++) {
          const lm = landmarks[i]
          if (!shouldShowLandmark(lm.kind, layers)) continue
          const subtype: LandmarkKind = lm.kind ?? 'monument'
          list.push({
            x: lm.x,
            z: lm.z,
            heading: lm.heading ?? 0,
            color: lm.color ?? LANDMARK_DEFAULT_COLORS[subtype],
            kind: 'landmark',
            landmark: subtype,
            feature: lm.feature,
          })
        }
      }
    }
    if (layers.minorFeatures) {
      const surfBreaks = this.ctx.terrain.surfBreaks?.()
      if (surfBreaks) {
        for (let i = 0; i < surfBreaks.length; i++) {
          const sb = surfBreaks[i]
          list.push({ x: sb.cx, z: sb.cz, heading: Math.atan2(-sb.ux, -sb.uz), color: '#4ef2e8', kind: 'surf' })
        }
      }
    }
    return list
  }

  /** Compute the zone from the terrain; the host tells the room; everyone draws it. */
  private updateHill(dt: number, koth: boolean): void {
    if (this.outsideWorld) {
      this.hill.setZone(null)
      return
    }
    this.zoneTimer -= dt
    if (koth && this.zoneTimer <= 0) {
      this.zoneTimer = 1
      this.localZone = computeHillZone(this.ctx.terrain as unknown as HillTerrain, kothZoneRadius.value)
      if (this.isHost) {
        const key = JSON.stringify(this.localZone)
        const roomKey = JSON.stringify(this.game.koth.zone)
        if (key !== roomKey && key !== this.localZoneKey) {
          this.localZoneKey = key
          this.send({ type: 'zone', zone: this.localZone })
        }
        if (key === roomKey) this.localZoneKey = ''
      }
    }
    this.hill.setZone(koth ? this.zone : null)
    const k = this.game.koth
    this.hill.tint = !this.connected ? 'free' : k.contested ? 'contested' : k.holder === this.id ? 'mine' : k.holder ? 'theirs' : 'free'
  }

  dispose(): void {
    this.looking = undefined
    this.pendingPadStack = null
    this.arrivalPlacedPad = null
    if (this.ctx.audio) { this.ctx.audio.onHornDown = undefined; this.ctx.audio.onHornUp = undefined; this.ctx.audio.hornVoice = undefined }
    this.listenerAbort.abort()
    for (const off of this.offHooks.splice(0)) off()
    this.chat.dispose()
    this.voiceRoom++
    this.voice?.dispose()
    this.voice = undefined
    setLocalPortal(false)
    setCreatorSession(null)
    this.disposed = true
    if (this.seamVehicle) (this.seamVehicle.object as THREE.Object3D<VehicleObjectEvents>).removeEventListener('tileshift', this.onTileShift)
    this.offRescue()
    this.resetGear()
    this.raceBridge.disconnect()
    if (this.bots && this.bots.onBotBeforeSwap === this.handleBotBeforeSwap) this.bots.onBotBeforeSwap = undefined
    this.bots?.setCreatureTow?.(null)
    this.bots?.setGear?.(null)
    this.bots?.setPlayerCount?.(1)
    for (const controller of this.botGear.values()) controller.dispose()
    this.botGear.clear()
    this.remoteCharges.dispose()
    this.portals?.dispose()
    this.closeRoom()
    this.heartbeat.stop()
    this.shoves?.clear()
    this.botRams?.reset()
    this.struck?.clear()
    this.hitAt?.clear()
    this.botShotAt?.clear()
    this.remoteTints?.clear()
    if (this.flares) this.flares.length = 0
    for (const id of [...this.remotes.keys()]) this.removeRemote(id)
    this.finishRemoteDepartures()
    this.tags.dispose()
  }

  // -------------------------------------------------------------------------------------
  // Vehicles and roles
  // -------------------------------------------------------------------------------------

  /** Bot decisions use the same gear implementation and limits as a human driver. */
  private readonly botDecisionHooks: BotDecisionHooks = {
    available: vehicle => {
      if (!this.isHost) return []
      // Two simultaneous users leave room for human messages in the shared connection budget.
      const controllers = [...this.botGear.values()]
      const mine = controllers.find(c => c.vehicle === vehicle)
      const free = mine?.active || controllers.filter(c => c.active).length < 2
      return free ? this.botGameOptions() : []
    },
    pick: (_vehicle, usable) => {
      // Tag: mostly Plasma Tag, now and then Plasma Thunder (bots.thunderShare).
      const red = usable.find(o => o.id === 'red'), beam = usable.find(o => o.id === 'beam')
      if (red && beam) return this.botRandom() < botThunderShare.value ? red : beam
      return null
    },
    threats: vehicle => {
      // Asked for every bot every physics tick, and there is usually no Pester out: answer that
      // before the body lookup, the Rapier read and the list it would build.
      if (!this.pesters.hasLive()) return NO_THREATS
      const id = this.vehicleIdOfBody(vehicle.body.handle)
      const p = vehicle.body.translation()
      return this.pesters.list().filter(o => o.to === id).map(o => ({
        id: `${o.shooter}:${o.id}`,
        position: { x: this.wrapSize > 0 ? nearestImage(o.pos[0], p.x, this.wrapSize) : o.pos[0], y: o.pos[1], z: this.wrapSize > 0 ? nearestImage(o.pos[2], p.z, this.wrapSize) : o.pos[2] },
        velocity: { x: o.velocity[0], y: o.velocity[1], z: o.velocity[2] },
      }))
    },
    act: (vehicle, action) => {
      if (!this.isHost) return
      const id = this.vehicleIdOfBody(vehicle.body.handle)
      if (id === null || !isBotId(id) || this.vehicleOf(id) !== vehicle) return
      // Plasma Tag is not held gear: a bot's beam goes through the same fire path as Thunder.
      if (action.gear === 'beam') {
        if (action.phase === 'press') this.fireBot(id, [0, 0, -1], undefined, 'beam')
        return
      }
      let controller = this.botGear.get(id)
      if (!controller) {
        if (action.phase === 'cancel' || !botGearOptions().some(o => o.id === action.gear)) return
        // Announce the bot and its fresh state before its first gear message.
        this.sendBot(id, vehicle)
        controller = this.makeBotGear(id, vehicle)
        this.botGear.set(id, controller)
      }
      controller.act(action)
    },
  }

  private cordOnUs = false
  private cordHints = 0
  /**
   * Someone else's cord (a person's or a bot's) just tied on to us: the first two times in a
   * session, say calmly how to break free, where the lava line goes (the event line), worded for
   * the device. The Foreman, 19 November 2026.
   */
  private cordHint(): void {
    const on = this.bungee.hookedBy().length > 0
    if (on && !this.cordOnUs && this.cordHints < 2 && this.mode === MODE_EXPLORE) {
      this.cordHints++
      // What the player's hands are on now: a laptop with a touchscreen has no BRAKE button under its keys (#972, ui/TouchControls.ts).
      const touch = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-touch-in-use')
      this.event(touch ? 'A cord is on you: double tap BRAKE to break free' : 'A cord is on you: double tap Shift (brake) to break free')
    }
    this.cordOnUs = on
  }
  /** Host: our bots' contacts with each other, reported only to a room that understands them. */
  private readonly botRams = new BotRamReporter(RAM_REPEAT)
  /** Whether a remote person's game is paused (a hidden tab). */
  pausedOf(id: number): boolean { return this.remotes.get(id)?.paused ?? false }
  /** Whether that player's microphone is open to the room; undefined when nobody can say (#966). */
  micOpenOf(id: number): boolean | undefined { return this.mics.get(id) }
  /** Host: player `by` broke free of bot `bot`'s cord themselves. The play director counts these. */
  onBotUnhooked: (by: number, bot: number) => void = () => {}
  /** Room updated one player's playful-bot consent or cooldown (#978). */
  onBotPlayState: (player: number, state: BotPlayState | null) => void = () => {}

  /** Room-backed playful-bot consent and remaining cooldown per player (#978). */
  botPlayStates(): Map<number, BotPlayState> {
    const out = new Map<number, BotPlayState>()
    if (!this.botPlay?.size) return out
    const now = performance.now() / 1000
    for (const [id, entry] of this.botPlay) {
      const remaining = entry.state.cooldown ? Math.max(0, Math.round((entry.state.cooldown - Math.max(0, now - entry.at)) * 10) / 10) : 0
      const state: BotPlayState = {
        ...(entry.state.stopped ? { stopped: true } : {}),
        ...(remaining > 0 ? { cooldown: remaining } : {}),
        ...(entry.state.played ? { played: true } : {}),
        ...(entry.state.breaks ? { breaks: entry.state.breaks } : {}),
      }
      if (state.stopped || state.cooldown || state.played || state.breaks) out.set(id, state)
    }
    return out
  }

  /** Host: record and relay one player's playful-bot consent and cooldown (#978). */
  setBotPlayState(player: number, state: BotPlayState): void {
    const empty = !state.stopped && !(state.cooldown && state.cooldown > 0) && !state.played && !(state.breaks && state.breaks > 0)
    if (this.botPlay) {
      if (empty) this.botPlay.delete(player)
      else this.botPlay.set(player, { state: { ...state }, at: performance.now() / 1000 })
    }
    if (this.connected && this.isHost && this.roomBotPlay) {
      this.send({
        type: 'bot-play',
        player,
        ...(state.stopped ? { stopped: true } : {}),
        ...(state.cooldown && state.cooldown > 0 ? { cooldown: state.cooldown } : {}),
        ...(state.played ? { played: true } : {}),
        ...(state.breaks && state.breaks > 0 ? { breaks: state.breaks } : {}),
      })
    }
  }
  /** The last hit (accepted by the room) or Yoink grab or fling on each vehicle id: by whom, when in game seconds. */
  private readonly struck = new Map<number, { by: number; at: number }>()

  /**
   * The sever rule (the owner's, 19 November 2026): hitting a player who is grappling you with
   * other gear severs their cord. The room drops the cord for everyone; here the grappler
   * (us, or a bot we run as host) lets go with the reason, and a bot's cord severed by a person
   * counts toward that person's "stop" in a play, as breaking free does.
   */
  private onStruck(victim: number, by: number): void {
    this.struck.set(victim, { by, at: this.ctx.game.time })
    if (victim === this.id) this.bungee.severIfTiedTo(by)
    else if (this.isHost && isBotId(victim) && this.botGear.get(victim)?.bungee.severIfTiedTo(by)) this.onBotUnhooked(by, victim)
  }

  /** Whether `owner` was struck by `by` within the last second and a half: a relayed 'off' then shows as severed. */
  private struckBy(owner: number, by: number): boolean {
    const s = this.struck.get(owner)
    return !!s && s.by === by && this.ctx.game.time - s.at < 1.5
  }
  /** When each vehicle id was last tagged or knocked by a laser, in game seconds. */
  private readonly hitAt = new Map<number, number>()
  /** When a bot last fired at each vehicle id, in game seconds: bots take turns. */
  private readonly botShotAt = new Map<number, number>()
  private readonly botRandom = seededRandom(0x5b07)
  /** The vehicle a bot is shooting at: its brain's current target. */
  private botShotTarget(vehicle: Vehicle): Vehicle | null {
    const brain = this.bots?.brainList?.find(b => b.vehicle === vehicle)
    const t = brain?.target
    return t && t !== vehicle && t.body.isValid() ? t : null
  }
  /**
   * What a bot may use, by game (the owner, 18 November 2026). Tag: Plasma Tag at
   * bots.fireRate, and Plasma Thunder (the share is in `pick`). The hill: the Grapple only, at
   * bots.grappleRate, held a couple of seconds to drag the holder off; never Yoink, which
   * "would be too overpowered". Free play: whatever the room allows (bots.tagBeams governs).
   */
  private botGameOptions(): BotGearOption[] {
    return botGameOptions(this.mode === MODE_KOTH ? 'hill' : this.mode === MODE_TAG ? 'tag' : 'free', botGearOptions(), {
      fireRate: botSkill(botFireRate.value), grappleRate: botSkill(botGrappleRate.value), thunderShare: botThunderShare.value,
      lasers: lasersAllowed.value, jitter: 0.75 + this.botRandom() * 0.5,
    })
  }

  /** Bot rescues (src/bots/rescue) fire the grapple through the same hooks as bot decisions. */
  get botGearHooks(): BotDecisionHooks { return this.botDecisionHooks }

  /** Bot `id`'s grapple cord on the host: hook in the air, tied to vehicle `to`, or null for none. */
  botCord(id: number): { flying: boolean; to: number | null } | null {
    const c = this.botGear.get(id)?.bungee.mine
    return c ? { flying: Boolean(c.hook), to: c.hook ? null : c.to } : null
  }

  private readonly creatureTowHooks: CreatureTowHooks = {
    tryTow: (vehicle, tail) => {
      const local = !this.connected && (this.localAfterFull || this.localOffline) && this.bots?.remote === false
      if ((!this.isHost && !local) || this.mode !== MODE_EXPLORE || materializing(vehicle)) return null
      const id = this.vehicleIdOfBody(vehicle.body.handle)
      if (id === null || !isBotId(id) || this.creatureGearVehicle(id) !== vehicle) return null
      let gear = this.botGear.get(id)
      if (gear?.active || [...this.botGear.values()].filter(controller => controller.active).length >= 2) return null
      if (!gear) {
        if (this.isHost) this.sendBot(id, vehicle)
        gear = this.makeBotGear(id, vehicle)
        this.botGear.set(id, gear)
      }
      return gear.tryCreatureTow(tail)
    },
  }

  private creatureGearVehicle(id: number): Vehicle | undefined {
    if (this.isHost) return this.vehicleOf(id)
    if (this.connected || (!this.localAfterFull && !this.localOffline) || this.bots?.remote !== false) return undefined
    const bot = this.bots.vehicles[id - BOT_ID_BASE]
    return bot && bodyAlive(this.ctx.game.world, bot) ? bot : undefined
  }

  private makeBotGear(id: number, vehicle: Vehicle): BotGear {
    return new BotGear(this.ctx.game, id, vehicle, {
      surface: this.grappleSurface,
      vehicleOf: actor => actor === id ? this.creatureGearVehicle(actor) : this.vehicleOf(actor),
      vehicleIds: () => this.vehicleIds(),
      idOfBody: h => this.vehicleIdOfBody(h),
      owns: actor => actor === id ? this.creatureGearVehicle(actor) === vehicle : this.ownsVehicle(actor),
      lagOf: id => this.remotes.get(id)?.delay ?? 0, wrapSize: () => this.wrapSize,
      now: () => this.clock.now(), responding: id => this.remotes.get(id)?.responding ?? true,
      heldElsewhere: target => this.yoink.holderOf(target) !== null || [...this.botGear].some(([actor, g]) => actor !== id && g.yoink.holderOf(target) !== null),
      sendCord: (bot, cord) => { if (this.isHost) this.send({ type: 'cord', bot, cord }) },
      sendYoink: (bot, y) => { if (this.isHost) this.send({ type: 'yoink', bot, y }) },
      fireRed: (bot, direction) => this.fireBot(bot, direction, undefined, 'red'),
      severedBy: (owner, by) => this.struckBy(owner, by),
      launchPester: (bot, target, direction) => this.fireBot(bot, direction, target),
    })
  }

  private fireBot(bot: number, direction: [number, number, number], target?: Vehicle, kind?: 'beam' | 'red'): boolean {
    if (!this.isHost) return false
    const vehicle = this.vehicleOf(bot)
    if (!vehicle || materializing(vehicle)) return false
    const shot = this.lasers.aim(vehicle.body, this.clock.now())
    shot.d = direction
    if (kind) {
      // A bot's laser in a game: aimed at its target with lead and a deliberate error
      // (bots.aimError, scaled by difficulty), and held while another bot has just fired at
      // the same one or it was just tagged or knocked (so bots never pile on).
      const at = this.botShotTarget(vehicle)
      if (!at) return false
      const victim = this.vehicleIdOfBody(at.body.handle)
      const now = this.ctx.game.time
      if (victim === null || now - (this.hitAt.get(victim) ?? -Infinity) < BOT_HOLD_AFTER_HIT || now - (this.botShotAt.get(victim) ?? -Infinity) < BOT_STAGGER) return false
      this.botShotAt.set(victim, now)
      const c = at.body.translation(), v = at.body.linvel()
      const from = { x: shot.o[0], y: shot.o[1], z: shot.o[2] }
      const to = this.wrapSize > 0 ? { x: nearestImage(c.x, from.x, this.wrapSize), y: c.y, z: nearestImage(c.z, from.z, this.wrapSize) } : c
      shot.d = aimDirection(from, to, v, kind === 'red' ? bigRedSpeed.value : laserSpeed.value, botSkill(botAimError.value, 'error'), this.botRandom)
      if (kind === 'beam') {
        if (!lasersAllowed.value) return false
        const bearer = vehicle as Vehicle & {
          getBlasterMuzzleWorld?(out: THREE.Vector3, dirWorld?: THREE.Vector3, red?: boolean): boolean
          onBlasterShot?(dirWorld?: THREE.Vector3, red?: boolean): void
        }
        if (bearer.getBlasterMuzzleWorld) {
          this.blasterDirTmp.set(shot.d[0], shot.d[1], shot.d[2])
          if (bearer.getBlasterMuzzleWorld(this.blasterMuzzleTmp, this.blasterDirTmp, false)) {
            shot.o = [this.blasterMuzzleTmp.x, this.blasterMuzzleTmp.y, this.blasterMuzzleTmp.z]
          }
          bearer.onBlasterShot?.(this.blasterDirTmp, false)
        }
        this.lasers.spawn(bot, shot)
        this.shotSound(shot.o, false)
        this.send({ type: 'fire', bot, shot: { ...shot, o: this.canonical(shot.o) } })
        return true
      }
    }
    if (target) {
      if (!pesterAllowed.value || this.pesters.list().filter(o => o.shooter === bot).length >= pesterMax.value) return false
      const to = this.vehicleIdOfBody(target.body.handle)
      if (to === null || to === bot) return false
      shot.k = 'pester'; shot.to = to; shot.boost = 0
      this.pesters.spawn(bot, shot)
    } else {
      if (!bigRedAllowed.value) return false
      shot.k = 'red'
      const bearer = vehicle as Vehicle & {
        getBlasterMuzzleWorld?(out: THREE.Vector3, dirWorld?: THREE.Vector3, red?: boolean): boolean
        onBlasterShot?(dirWorld?: THREE.Vector3, red?: boolean): void
      }
      if (bearer.getBlasterMuzzleWorld) {
        this.blasterDirTmp.set(shot.d[0], shot.d[1], shot.d[2])
        if (bearer.getBlasterMuzzleWorld(this.blasterMuzzleTmp, this.blasterDirTmp, true)) {
          shot.o = [this.blasterMuzzleTmp.x, this.blasterMuzzleTmp.y, this.blasterMuzzleTmp.z]
        }
        bearer.onBlasterShot?.(this.blasterDirTmp, true)
      }
      this.lasers.spawn(bot, shot)
    }
    if (shot.k === 'pester') this.ctx.audio?.play('laserShot', { x: shot.o[0], y: shot.o[1], z: shot.o[2] })
    else this.shotSound(shot.o, false)
    this.send({ type: 'fire', bot, shot: { ...shot, o: this.canonical(shot.o) } })
    return true
  }

  private syncBotGear(): void {
    for (const [id, controller] of this.botGear) {
      if (this.creatureGearVehicle(id) === controller.vehicle) continue
      if (this.isHost) controller.reset()
      controller.dispose()
      this.botGear.delete(id)
      this.pesters.forget(id)
    }
  }

  private audible: Vehicle[] = []

  /**
   * Other vehicles that should make sound: remote players and bots (replicas or our own).
   * For `audio.setVehicles(() => net.audibleVehicles())`.
   * The returned array is reused between calls.
   */
  private readonly collectAudible = (r: RemotePlayer, id: number): void => { if (this.shown(id)) this.audible.push(r.vehicle) }
  audibleVehicles(): readonly Vehicle[] {
    const into = this.audible
    into.length = 0
    // forEach, not for-of with destructuring: several systems ask every frame, and each entry was an array.
    this.remotes.forEach(this.collectAudible)
    if (this.bots && !this.bots.remote) {
      const own = this.bots.vehicles
      const world = this.ctx.game.world
      const limit = Math.min(own.length, MAX_BOTS)
      for (let i = 0; i < limit; i++) {
        if (bodyAlive(world, own[i])) into.push(own[i])
      }
    }
    return into
  }

  /**
   * False while a remote waits its turn to be shown (RemoteArrivals): parked, with no body in
   * the world, it must not be labelled, mapped, heard or targeted until it appears.
   */
  private shown(id: number): boolean { return !this.arrivals?.isWaiting(id) }

  /** The vehicle that stands for an id on this client, if any. */
  vehicleOf(id: number): Vehicle | undefined {
    if (id === this.id) return this.ctx.player
    const r = this.remotes.get(id)
    if (r) return this.shown(id) ? r.vehicle : undefined
    if (isBotId(id) && this.bots && !this.bots.remote) {
      const bot = this.bots.vehicles[id - BOT_ID_BASE]
      return bot && bodyAlive(this.ctx.game.world, bot) ? bot : undefined
    }
    return undefined
  }

  /** True if this client simulates the vehicle (ours, or a bot while we run the bots), so gear may push it. */
  /**
   * When the world wraps under the local player (its vehicle's tileshift), shots, impacts and
   * fireworks move with it, so a flare stays where it went up. Follows the player's vehicle
   * through a swap.
   */
  private readonly onTileShift = ({ dx, dz }: { dx: number; dz: number }) => {
    this.lasers.shift(dx, dz)
    this.portals?.shift(dx, dz)
  }
  private seamVehicle: Vehicle | null = null
  private followSeam(vehicle: Vehicle): void {
    type Seamed = THREE.Object3D<VehicleObjectEvents>
    if (this.seamVehicle) (this.seamVehicle.object as Seamed).removeEventListener('tileshift', this.onTileShift)
    this.seamVehicle = vehicle
    ;(vehicle.object as Seamed).addEventListener('tileshift', this.onTileShift)
  }

  /** The vehicles this client judges hits on, where they are and how high above the ground: for Plasma Thunder's fuse. */
  private *judgedVehicles(): Generator<{ id: number; x: number; y: number; z: number; clearance: number }> {
    const terrain = this.ctx.terrain
    const at = (id: number, v: Vehicle) => { const p = v.object.position; return { id, x: p.x, y: p.y, z: p.z, clearance: p.y - terrain.heightAt(p.x, p.z) } }
    if (!materializing(this.ctx.player)) yield at(this.id, this.ctx.player)
    if (this.bots && !this.bots.remote) {
      for (const [id, bot] of liveBots(this.bots.vehicles, this.ctx.game.world)) {
        if (!this.remotes?.has(id) && !materializing(bot)) yield at(id, bot)
      }
    }
  }

  /** Flares on the map, newest last: where Plasma Thunder burst, in the shooter's colour, until `until` (game time). */
  private readonly flares: { x: number; z: number; color: string; from: number; until: number }[] = []

  /** Pending Plasma Thunder burst and crackle audio timers, cancelled on room switch, disconnect, or dispose. */
  private readonly thunderTimers = new Set<ReturnType<typeof setTimeout>>()

  private clearThunderTimers(): void {
    if (!this.thunderTimers) return
    for (const timer of this.thunderTimers) clearTimeout(timer)
    this.thunderTimers.clear()
  }

  /**
   * A Plasma Thunder burst seen here: its sound (a whump, then a crackle), and a flare on the
   * map for thunder.mapPing seconds, so everyone can find where it went up.
   */
  private thunderBurst(shooter: number, at: THREE.Vector3, _cause: string, delay: number): void {
    const safeDelay = Number.isFinite(delay) && delay > 0 ? delay : 0
    const now = this.ctx.game.time, ping = thunderMapPing.value
    const color = this.vehicleOf(shooter)?.colors.body ?? '#ff3a1a'
    if (ping > 0) {
      this.flares.push({ x: at.x, z: at.z, color, from: now + safeDelay, until: now + safeDelay + ping })
      if (this.flares.length > 6) this.flares.shift()
    }
    const play = () => {
      if (this.disposed) return
      this.gearCue('thunderBurst', at)
      const crackleTimer = setTimeout(() => {
        this.thunderTimers.delete(crackleTimer)
        if (!this.disposed) this.gearCue('thunderCrackle', at)
      }, 900)
      this.thunderTimers.add(crackleTimer)
    }
    if (safeDelay > 0) {
      const burstTimer = setTimeout(() => {
        this.thunderTimers.delete(burstTimer)
        play()
      }, safeDelay * 1000)
      this.thunderTimers.add(burstTimer)
    } else play()
  }

  private ownsVehicle(id: number): boolean {
    return id === this.id || (isBotId(id) && Boolean(this.bots && !this.bots.remote) && !this.remotes.has(id))
  }

  /** Ids of every vehicle here: ours, remote players and bots, and the bots we simulate. */
  private vehicleIds(): number[] {
    const ids = [this.id, ...[...this.remotes.keys()].filter(id => this.shown(id))]
    if (this.bots && !this.bots.remote) for (const [id] of liveBots(this.bots.vehicles, this.ctx.game.world)) if (!ids.includes(id)) ids.push(id)
    return ids
  }

  /** For a covered entry (#1477): what the player or somebody within sight could use at once. */
  *nearGear(): Iterable<GearPiece> {
    if (this.ctx.game.input.state.zorb) yield 'zorb'
    const here = this.ctx.player.object.position, size = this.wrapSize
    const close = ({ object: { position: p } }: Vehicle) =>
      Math.hypot((size > 0 ? nearestImage(p.x, here.x, size) : p.x) - here.x, (size > 0 ? nearestImage(p.z, here.z, size) : p.z) - here.z) < GEAR_SEEN
    let bot = this.bots && !this.bots.remote ? this.bots.vehicles.some(close) : false
    for (const [id, remote] of this.remotes) if (close(remote.vehicle)) {
      if (!isBotId(id)) return yield* GEAR_PIECES
      bot = true
    }
    if (!bot) return
    if (this.mode === MODE_TAG || botTagBeams.value) return yield* GEAR_PIECES
    // Everywhere else a bot takes up only the Grapple, and its Zorb for fun.
    yield 'bungee'; yield 'zorb'
  }

  /** Id of any vehicle here with this body handle: ours, a remote's, or a bot we simulate. */
  private vehicleIdOfBody(handle: number): number | null {
    if (handle === this.ctx.player.body.handle) return this.id
    for (const [id, r] of this.remotes) if (r.vehicle.body.handle === handle) return id
    if (this.bots && !this.bots.remote) {
      for (const [id, bot] of liveBots(this.bots.vehicles, this.ctx.game.world)) if (bot.body.handle === handle) return id
    }
    return null
  }

  private judgedId(handle: number): number | null {
    if (handle === this.ctx.player.body.handle) return materializing(this.ctx.player) ? null : this.id
    if (this.bots && !this.bots.remote) {
      for (const [id, bot] of liveBots(this.bots.vehicles, this.ctx.game.world)) {
        if (!this.remotes?.has(id) && bot.body.handle === handle && !materializing(bot)) return id
      }
    }
    return null
  }

  /** Become or stop being the bot simulator when hosting changes hands. */
  private updateBotRole(): void {
    // A host whose socket dropped stays host until the room's welcome says otherwise: its bots
    // keep driving, with the same ids and names, instead of being cleared and rebuilt on every
    // short drop (which players saw as every bot leaving and new ones joining). If the room
    // handed the host to someone else meanwhile, the welcome makes us a guest and only then are
    // our bots cleared; the room's hold and handover rules stay the authority.
    const host = Boolean(this.isHost || this.localAfterFull || this.hostThroughDrop || this.localOffline)
    if (host === this.wasHost) return
    this.wasHost = host
    if (!host) {
      if (this.botGear) {
        for (const controller of this.botGear.values()) controller.dispose()
        this.botGear.clear()
      }
      this.botRams?.reset()
      if (this.bots) this.bots.remote = true
      this.syncBotPlayerCount()
      this.botKinds.clear()
      return
    }
    // Take over: drop our replicas (and any still-dissolving departures) of the old host's bots
    // first so pooled bot vehicles return to BotManager before it starts simulating.
    for (const [id] of [...this.remotes]) if (isBotId(id)) this.removeRemote(id)
    if (this.departing) {
      for (const [id, departure] of [...this.departing]) {
        if (!isBotId(id)) continue
        try { this.ctx.cancelRemoteDeparture?.(departure.vehicle) }
        catch (error) { console.warn('Remote departure cancellation failed', error) }
        finally { departure.finish() }
      }
    }
    if (this.bots) this.bots.remote = false
    this.syncBotPlayerCount()
    // A new host, or a new connection, must announce its bots' kinds afresh.
    this.botKinds.clear()
    if (this.bots?.vehicles.length) this.event('You are host: simulating bots')
  }

  private humanCount(): number {
    if (!this.conn || !this.players || (!this.connected && !this.hostThroughDrop)) return 1
    let humans = 0
    for (const p of this.players.values()) if (!p.bot && !isBotId(p.id)) humans++
    return Math.max(1, humans)
  }

  private syncBotPlayerCount(): void {
    this.bots?.setPlayerCount?.(this.humanCount())
  }

  private clockShared = false
  private readonly clockUsers: ((now: () => number) => void)[] = [(now) => setWaterClock(now)]

  /**
   * Ask for the room's clock: seconds that every player in the room agrees on. `use` is
   * called once, with a function that reads it, as soon as our estimate is good (the first
   * ping has come back), or at once if it already is. For anything that must look the same
   * on every screen at the same moment: the sea's waves, the wind.
   *
   * Until then, and in single player, such things run on their own time, so each steps once
   * to the shared time at that moment. Handing the clock out before it has synced would be
   * worse: it reads as seconds since the page loaded, then leaps by decades. The clock keeps
   * running through a dropout, so nothing steps again on reconnecting.
   */
  onRoomClock(use: (now: () => number) => void): void {
    if (this.clockShared) use(this.roomNow)
    else this.clockUsers.push(use)
  }

  readonly roomNow = (): number => this.clock.now()

  /** For checks: the time the sea is running on right now, as this page's sea sees it. */
  get seaTime(): number {
    return waterTime()
  }

  private shareClock(): void {
    if (this.clockShared || !this.clock.synced) return
    this.clockShared = true
    for (const use of this.clockUsers.splice(0)) use(this.roomNow)
  }

  private botMatchKey = 'unset'
  private botMatchIt: Vehicle | null = null
  private botMatchHolder: Vehicle | null = null

  /**
   * Keep the host's bots told what game is on: the mode, the vehicle that is "it", the hill.
   * Networking owns the rules; this only lets the bots play along. Told again whenever any
   * of it changes, including when the vehicle behind "it" is replaced (a remote that changed
   * kind). Off line, or when another client hosts, the bots are in free play.
   */
  private syncBotMatch(): void {
    const bots = this.bots
    if (!bots?.setMatch) return
    // In Explore there is no game to tell them about: free play, as when off line.
    const on = this.connected && this.isHost && this.mode !== MODE_EXPLORE
    const koth = this.mode === MODE_KOTH
    const zone = on && koth ? this.game.koth.zone : null
    const it = on && !koth && this.game.it ? (this.vehicleOf(this.game.it) ?? null) : null
    const holder = on && koth && this.game.koth.holder ? (this.vehicleOf(this.game.koth.holder) ?? null) : null
    this.syncBotPeople()
    const key = !on ? '' : koth ? `hill:${JSON.stringify(zone)}:${this.game.koth.holder}` : `tag:${this.game.it}`
    if (key === this.botMatchKey && it === this.botMatchIt && holder === this.botMatchHolder) return
    this.botMatchHolder = holder
    this.botMatchKey = key
    this.botMatchIt = it
    if (!on) bots.setMatch(null)
    else if (koth) bots.setMatch({ mode: 'hill', zone: zone ? hillHold(zone, this.ctx.player.body.translation(), this.wrapSize) : null, ring: zone, holder })
    else bots.setMatch({ mode: 'tag', it })
  }

  /** The people the host's bots play with, last told: the host's vehicle and each remote person's. */
  private botPeople: Vehicle[] = []
  private botAvailabilitySet: NetBots | null = null
  /**
   * Keep the host's bots told who the people in the room are, so a remote person is a target
   * the same as the host (the Foreman, 18 November 2026), and which of them may be gone after.
   */
  private syncBotPeople(): void {
    this.syncBotPlayerCount()
    const bots = this.bots
    if (!bots?.setTargets) return
    const people = [this.ctx.player, ...(this.isHost ? [...this.remotes.values()].map(r => r.vehicle) : [])]
    if (people.length !== this.botPeople.length || people.some((v, i) => v !== this.botPeople[i])) {
      this.botPeople = people
      bots.setTargets(people)
    }
    if (this.botAvailabilitySet === bots) return
    this.botAvailabilitySet = bots
    bots.gameAvailable = (vehicle: Vehicle) => {
      if (materializing(vehicle)) return false
      const id = this.vehicleIdOfBody(vehicle.body.handle)
      if (id === null) return false
      if (this.remotes.get(id)?.paused) return false
      return this.ctx.game.time - (this.hitAt.get(id) ?? -Infinity) >= BOT_HOLD_AFTER_HIT
    }
  }

  /** The vehicle kind last announced to the room for each of our bots, by bot id. */
  private readonly botKinds = new Map<number, string>()
  private lastPlayerTeleportSeq = 0
  private lastBotTeleportSeq?: WeakMap<Vehicle, number>

  private vehicleState(vehicle: Vehicle) {
    // One spare state bit, read by kind: the hovercraft's submarine mode, a rider's wave (#889), a truck armed to launch (#922).
    const kindBit = vehicle.kind === 'hovercraft' ? vehicle.wingsOpen : vehicle.kind === 'rey' ? vehicle.waving : Boolean(vehicle.launch?.armed)
    return { ...vehicle.getState(), hoverSub: kindBit && !vehicle.zorbed }
  }

  /** Whether the car has jumped since the last state sent. True once for each jump. */
  private tellJump(): boolean {
    const seq = this.ctx.player.teleportSeq ?? 0, jumped = seq !== (this.lastPlayerTeleportSeq ?? 0)
    this.lastPlayerTeleportSeq = seq
    return jumped
  }

  private sendState(): void {
    const teleported = this.tellJump()
    const s = this.vehicleState(this.ctx.player)
    this.conn.send(encodeState({ id: 0, t: this.clock.now(), ...s, p: this.canonical(s.p), ...(teleported ? { teleported: true } : {}) }) as Uint8Array<ArrayBuffer>)
    this.stats.statesSent++
  }

  /** Hold bot-leave briefly for requested slots during a same-world terrain rebuild (e.g. quality step). */
  private botRefillUntil = 0

  private sendBots(): void {
    const live = liveBots(this.bots?.vehicles ?? [], this.ctx.game.world)
    const refilling = this.botRefillUntil > 0 && performance.now() < this.botRefillUntil
    const requested = refilling ? Math.max(0, this.bots?.requested ?? 0) : 0
    if (refilling && live.length >= requested) this.botRefillUntil = 0
    // A bot announced before and not simulated now has gone: tell the room at once, after its
    // last state on the same ordered socket, so everyone drops it within a round trip rather
    // than when the room's 5 s expiry notices (an older room ignores this and still does that).
    for (const id of [...this.botKinds.keys()]) {
      if (live.some(([live]) => live === id)) continue
      if (refilling && id - BOT_ID_BASE < requested) continue
      this.botKinds.delete(id)
      this.send({ type: 'bot-leave', bot: id })
    }
    for (const [id, bot] of live) this.sendBot(id, bot)
  }

  private sendBot(id: number, bot: Vehicle): void {
    const t = this.clock.now()
    // Say which vehicle it is before its first state, and again if the slot changes kind
    // (a mixed fleet), so guests build the same one.
    if (this.botKinds.get(id) !== bot.kind) {
      this.botKinds.set(id, bot.kind)
      // With its personality, so every screen can show it (only this host can know it: the seed is local).
      const traits = this.bots?.traitsOf?.(id - BOT_ID_BASE)
      this.send({ type: 'bot', id, kind: bot.kind, ...(traits ? { traits } : {}) })
    }
    const seq = bot.teleportSeq ?? 0
    const seqMap = this.lastBotTeleportSeq ??= new WeakMap()
    const prevSeq = seqMap.get(bot)
    const teleported = prevSeq !== undefined && seq !== prevSeq
    seqMap.set(bot, seq)
    if (bot.state) {
      const m = this.botWireOf(id, t, bot)
      m.teleported = teleported
      this.conn.send(encodeState(m) as Uint8Array<ArrayBuffer>)
    } else {
      // A stand-in with no body snapshot: the state as the vehicle reports it.
      const s = this.vehicleState(bot)
      this.conn.send(encodeState({ id, t, ...s, p: this.canonical(s.p), bot: true, ...(teleported ? { teleported: true } : {}) }) as Uint8Array<ArrayBuffer>)
    }
    this.stats.botStatesSent++
  }

  /**
   * A bot's state record, in one message object kept for it: encodeState reads it at once and
   * keeps nothing, so it need not be made anew (with its four arrays, an input copy and two
   * spreads) for every bot every send. The same numbers as vehicleState: the body snapshot
   * (bodyState.ts) gives what Rapier gives, and the position is made canonical as before.
   */
  private botWire?: WireState
  private botWireOf(id: number, t: number, bot: Vehicle): WireState {
    const m = this.botWire ??= { id: 0, t: 0, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false }, bot: true, hoverSub: false }
    const st = bot.state
    const p = st.translation(), q = st.rotation(), v = st.linvel(), w = st.angvel()
    const size = this.wrapSize
    m.p[0] = size > 0 ? wrapCoord(p.x, size) : p.x; m.p[1] = p.y; m.p[2] = size > 0 ? wrapCoord(p.z, size) : p.z
    m.q[0] = q.x; m.q[1] = q.y; m.q[2] = q.z; m.q[3] = q.w
    m.v[0] = v.x; m.v[1] = v.y; m.v[2] = v.z
    m.w[0] = w.x; m.w[1] = w.y; m.w[2] = w.z
    m.id = id; m.t = t
    m.input = bot.input as WireState['input']
    m.hoverSub = bot.kind === 'hovercraft' && bot.wingsOpen && !bot.zorbed
    return m
  }

  /**
   * The host's bots follow the players' lava rule: reported stuck once, so whoever pushed
   * them in gets the dunk, then left to crawl out or lifted back to a pad. Never removed.
   */
  private readonly botTimers = new WeakMap<Vehicle, StuckTimer>()
  private checkBotsStuck(): void {
    const time = this.ctx.game.time
    for (const [id, bot] of liveBots(this.bots?.vehicles ?? [], this.ctx.game.world)) {
      let timer = this.botTimers.get(bot)
      if (!timer) this.botTimers.set(bot, (timer = new StuckTimer()))
      const what = timer.step(time, inStickyLiquid(this.ctx.terrain, bot.body.translation()), kothRespawnDelay.value)
      if (what === 'stuck') this.send({ type: 'stuck', bot: id })
      else if (what === 'returned' && !bot.isLocal) {
        // The pads the bot manager itself uses (BotBrain): one past the bot's index.
        const s = this.ctx.terrain.spawnPoint(id - BOT_ID_BASE + 1)
        bot.teleport(s.position, s.heading)
        // Marked for guests, and any cord or tow on it lets go (#1201).
        bot.teleportSeq++
      }
    }
  }

  /** Local vehicles (ours, and the bots on the host) against each physical proxy. */
  private detectRams(): void {
    const now = this.ctx.game.time
    // Every vehicle any check below can name, so the contacts are found once for all of them.
    const live = this.isHost && this.bots ? liveBotsInto(this.bots.vehicles, this.ctx.game.world, this.liveScratch) : null
    const ramVehicles = this.ramVehicles
    let n = 0
    ramVehicles[n++] = this.ctx.player
    this.ramRemoteEnd = n
    this.remotes.forEach(this.addPhysicalRemote)
    n = this.ramRemoteEnd
    if (live) for (let i = 0; i < live.length; i++) ramVehicles[n++] = live[i][1]
    if (ramVehicles.length > n) ramVehicles.length = n
    this.ramContacts.begin(this.ctx.game.world as unknown as RamWorld, ramVehicles)
    for (const [id, r] of this.remotes) {
      if (!r.physical) {
        r.touching = false
        continue
      }
      const touching = this.touching(this.ctx.player, r.vehicle)
      if (touching) { r.lastContactAt = now; this.ctx.audio?.vehicleRub?.(r.vehicle) }
      if (touching && !r.touching && now - r.lastRamSent > RAM_REPEAT) {
        r.lastRamSent = now
        this.onContact(id, r.vehicle, r)
      }
      r.touching = touching
    }
    // On the host, our own bots against each other and against our player: share one live-bot list.
    if (live) {
      if (this.botRams.enabled && live.length > 1) {
        const entries = this.botRamEntries
        entries.length = live.length
        for (let i = 0; i < live.length; i++) {
          // Read by index, not destructured: no iterator a bot a step.
          const entry = live[i], id = entry[0], v = entry[1]
          const l = v.state.linvel()
          const speed = Math.sqrt(l.x * l.x + l.z * l.z)
          const row = entries[i]
          if (row) { row[0] = id; row[1] = v; row[2] = speed }
          else entries[i] = [id, v, speed]
        }
        for (const r of this.botRams.step(now, entries, this.touchingBound)) this.send({ type: 'ram', other: r.other, bot: r.bot })
      }
      for (let i = 0; i < live.length; i++) {
        const entry = live[i], id = entry[0], bot = entry[1]
        const touching = this.touching(this.ctx.player, bot)
        if (touching) this.ctx.audio?.vehicleRub?.(bot)
        const key = bot as Vehicle & { __netTouching?: boolean; __netRamAt?: number }
        if (touching && !key.__netTouching && now - (key.__netRamAt ?? -Infinity) > RAM_REPEAT) {
          key.__netRamAt = now
          this.onContact(id, bot)
        }
        key.__netTouching = touching
      }
    }
  }

  private readonly botRamEntries: [number, Vehicle, number][] = []
  private readonly touchingBound = (a: Vehicle, b: Vehicle) => this.touching(a, b)

  /** This step's vehicles for the contact index (ramContacts.ts), and the live bots, both reused. */
  private readonly ramVehicles: Vehicle[] = []
  private readonly liveScratch: [number, Vehicle][] = []
  /** Appends each physical proxy after the player (forEach, so no iterator is made each step). */
  private ramRemoteEnd = 1
  private readonly addPhysicalRemote = (r: { physical: boolean; vehicle: Vehicle }): void => {
    if (r.physical) this.ramVehicles[this.ramRemoteEnd++] = r.vehicle
  }
  private readonly ramContacts = new RamContacts<Vehicle>(CONTACT_DIST, (v, out) => {
    // The step's snapshot (bodyState.ts): no engine call once read this step.
    const p = v.state.translation(), l = v.state.linvel()
    out.x = p.x; out.y = p.y; out.z = p.z
    out.speed = Math.sqrt(l.x * l.x + l.y * l.y + l.z * l.z)
  })

  /** Two of this step's vehicles in contact (detectRams begins the contact index first). */
  private touching(a: Vehicle, b: Vehicle): boolean {
    if (materializing(a) || materializing(b)) return false
    return this.ramContacts.touching(a, b)
  }

  /** On a wrapping world the hill is drawn at the image nearest us, like everything else. */
  private placeHill(): void {
    const zone = this.zone
    const size = this.wrapSize
    if (!zone || !(size > 0)) {
      this.hill.setImage(0, 0)
      return
    }
    const me = this.ctx.player.body.translation()
    this.hill.setImage(nearestImage(zone.x, me.x, size) - zone.x, nearestImage(zone.z, me.z, size) - zone.z)
  }

  /** A beam sent from across the seam starts at the image of its origin nearest us. */
  private nearShot<T extends { o: [number, number, number] }>(shot: T): T {
    const size = this.wrapSize
    if (!(size > 0)) return shot
    const me = this.ctx.player.body.translation()
    return { ...shot, o: [nearestImage(shot.o[0], me.x, size), shot.o[1], nearestImage(shot.o[2], me.z, size)] }
  }

  /** Drape cosmetics over solid ground, ice, or opaque lava, letting transparent water show submerged cords. */
  private readonly grappleSurface = {
    heightAt: (x: number, z: number): number => grappleGroundHeight(this.ctx.terrain, x, z),
    cellSize: (): number => this.ctx.terrain.renderCellSize ?? 1,
    origin: (): number => -this.ctx.terrain.size / 2,
  }

  /** Where the ice has a paused player since we last heard (#1019, RemotePlayer.iceSince). */
  private readonly iceSince: NonNullable<RemotePlayer['iceSince']> = (p, q, t) => this.ctx.terrain.iceSince?.(p, q, t) ?? null
  /** Where on the ice a player driving on it was, and where that is now: we show them late (RemotePlayer.iceSeat). A bot is its host's. */
  private readonly iceSeat: NonNullable<RemotePlayer['iceSeat']> = (id, pose, rest, t, last) => this.ctx.terrain.iceSeat?.(isBotId(id) ? this.hostId : id, pose, rest, t, last) ?? null
  private readonly iceShown: NonNullable<RemotePlayer['iceShown']> = (seat, pose, carried) => this.ctx.terrain.iceShown?.(seat, pose, carried) ?? null
  /** The terrain's support height below a remote vehicle, honouring #705 real-cut cavern floors. */
  private readonly groundAt = (x: number, z: number, y?: number): number => {
    const t = this.ctx.terrain
    return y !== undefined && t.supportBelow ? t.supportBelow(x, y, z) : t.heightAt(x, z)
  }

  /** Side of the wrapping world in metres, or 0 when the world does not wrap. */
  private get wrapSize(): number {
    return this.ctx.terrain.wrapSize ?? 0
  }

  /** A position as it goes on the wire: inside the one tile everyone agrees on. */
  private canonical(p: readonly [number, number, number] | number[]): [number, number, number] {
    const size = this.wrapSize
    return size > 0 ? [wrapCoord(p[0], size), p[1], wrapCoord(p[2], size)] : [p[0], p[1], p[2]]
  }

  /** Apply relayed pushes whose ram our own physics did not feel; see shove.ts. */
  private applyShoves(): void {
    if (this.shoves.size === 0) return
    const now = this.ctx.player.body.linvel()
    const due = this.shoves.take(this.ctx.game.time, (from) => this.remotes.get(from)?.lastContactAt ?? -Infinity, [now.x, now.y, now.z])
    for (const { from, push } of due) {
      if (materializing(this.ctx.player) || materializing(this.vehicleOf(from))) continue
      const body = this.ctx.player.body
      // Believe it only from a vehicle that is beside us on our own screen as well.
      const remote = this.remotes.get(from)
      if (!remote || !remote.responding) continue
      const me = body.translation()
      const it = remote.vehicle.body.translation()
      const flat = this.wrapSize > 0 ? wrapDistance(me.x, me.z, it.x, it.z, this.wrapSize) : Math.sqrt((it.x - me.x) ** 2 + (it.z - me.z) ** 2)
      const dy = it.y - me.y
      if (flat * flat + dy * dy > SHOVE_REACH * SHOVE_REACH) continue
      const v = body.linvel()
      body.setLinvel({ x: v.x + push[0], y: v.y + push[1], z: v.z + push[2] }, true)
      this.stats.shoves++
      const audio = this.ctx.audio
      const pushSpeed = Math.sqrt(push[0] * push[0] + push[1] * push[1] + push[2] * push[2])
      if (audio?.vehicleContact) audio.vehicleContact(remote.vehicle, pushSpeed)
      else audio?.impact(pushSpeed, body.translation())
      this.event(`Ram: ${this.nameOf(from)} and you`)
    }
  }

  private onContact(id: number, other: Vehicle, remote?: RemotePlayer): void {
    if (this.pendingPadStack || materializing(this.ctx.player) || materializing(other)) return
    this.stats.rams++
    const p = this.ctx.player.body.translation()
    const audio = this.ctx.audio
    if (audio?.vehicleContact) audio.vehicleContact(other)
    else { const a = this.ctx.player.body.linvel(), b = other.body.linvel(); const dvx = a.x - b.x, dvy = a.y - b.y, dvz = a.z - b.z; audio?.impact(Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz), p) }
    this.event(`Ram: you and ${this.nameOf(id)}`)
    // In tag only contact involving "it" means anything; on the hill every touch may be the
    // push that dunks someone. The server checks again anyway.
    // A player's copy also gets the push we would have given it, in case its own screen
    // never sees the contact. Bots are pushed where they are simulated.
    const o = other.body.translation()
    const size = this.wrapSize
    const ox = size > 0 ? nearestImage(o.x, p.x, size) : o.x
    const oz = size > 0 ? nearestImage(o.z, p.z, size) : o.z
    const push = remote && !isBotId(id) ? shoveFor([p.x, p.y, p.z], [ox, o.y, oz], this.preVel, remote.sample.v as [number, number, number]) : null
    if (push) this.send({ type: 'ram', other: id, push })
    else if (this.game.mode === MODE_KOTH || this.game.it === this.id || this.game.it === id) this.send({ type: 'ram', other: id })
  }

  private makeReplica(info: PlayerInfo, position: THREE.Vector3): Vehicle {
    const kind = info.kind as VehicleKind
    const prepared = isBotId(info.id) ? this.bots?.acquireBotVehicle?.(kind, position, 0) : undefined
    return prepared ?? createVehicle(this.ctx.game, this.ctx.terrain, kind, position, 0, info.vcfg ?? 0)
  }

  private spawnRemote(info: PlayerInfo, s: WireState): RemotePlayer {
    const old = this.departing?.get(info.id)
    if (old) {
      try { this.ctx.cancelRemoteDeparture?.(old.vehicle) } finally { old.finish() }
    }
    // Bot replicas follow the host's roster regardless of the local bot manager's quality cap.
    const wrap = this.wrapSize
    const local = wrap > 0 ? this.ctx.player?.body?.translation?.() : null
    const sx = wrap > 0 && local ? nearestImage(s.p[0], local.x, wrap) : s.p[0]
    const sz = wrap > 0 && local ? nearestImage(s.p[2], local.z, wrap) : s.p[2]
    const at = new THREE.Vector3(sx, s.p[1], sz)
    const byArch = s.teleported === true && !isBotId(info.id) && this.ctx.arrivedByArch?.(at, s.v) === true
    const vehicle = this.makeReplica(info, at)
    vehicle.isLocal = false
    vehicle.body.setRotation({ x: s.q[0], y: s.q[1], z: s.q[2], w: s.q[3] }, true)
    this.ctx.game.add(vehicle)
    const [body, accent] = isBotId(info.id) ? botColors(info.id - BOT_ID_BASE) : info.colors
    ;(vehicle as VehicleExtras).setColors?.(body, accent, info.trim ?? DEFAULT_TRIM, info.skin ?? DEFAULT_SKIN)
    const r = new RemotePlayer(info, vehicle)
    r.wrapSize = wrap
    r.groundAt = this.groundAt
    r.iceSince = this.iceSince
    r.disposeEffects = this.attachEffects(vehicle)
    r.arriving = byArch
    r.buffer.leadIn = byArch
    this.remotes.set(info.id, r)
    this.arrivals?.admit(info.id, vehicle, !isBotId(info.id))
    this.uiDirty = true
    // A paced arrival is heard when it is shown, with its cloud.
    // A vehicle driving out of the ring is already in motion. Pad placements still materialize.
    if (!this.arrivals?.isWaiting(info.id) && !byArch) {
      this.ctx.onRemoteArrival?.(vehicle)
      this.ctx.audio?.play('materialize', { x: sx, y: s.p[1], z: sz })
    }
    return r
  }

  /** World arch (#993): whether the remote player `id`, leaving now, was driving into the arch. Never a bot. */
  private leftThroughArch(id: number): boolean {
    if (isBotId(id)) return false
    const r = this.remotes.get(id)
    if (!r) return false
    try { return this.ctx.leftByArch?.(r.vehicle) === true } catch { return false }
  }

  /**
   * World arch (#993): publish the player's pose now, ahead of the send timer. The arch calls it
   * as the vehicle passes the frame, so those left behind last see it in the opening.
   */
  announceArchPose(): void {
    if (!this.connected || this.heartbeat.paused || this.arrivalSpawnNeeded || this.pendingPadStack) return
    if (typeof document !== 'undefined' && document.hidden) return
    this.sendTimer = 0
    this.sendState()
  }

  /** `depart`: leave in the departure effect rather than vanish (one player or bot leaving). */
  private removeRemote(id: number, depart = false): void {
    const r = this.remotes.get(id)
    if (!r) return
    this.remotes.delete(id)
    this.dropChange(id)
    this.struck?.delete(id)
    this.hitAt?.delete(id)
    this.botShotAt?.delete(id)
    this.remoteTints?.delete(id)
    this.shoves?.remove(id)
    r.releasePose()
    // A remote never shown (still compiling in RemoteArrivals) has nothing to depart from.
    if (this.arrivals?.isWaiting(id)) depart = false
    this.arrivals?.drop(id)
    this.uiDirty = true
    this.bungee.forget(id)
    this.yoink.forget(id)
    this.pesters.forget(id)
    this.portals?.forgetOwner(id)
    r.disposeEffects()
    if (!r.owned) return
    let leaving: Promise<void> | void = undefined
    if (depart) {
      try { leaving = this.ctx.onRemoteVehicleLeaving?.(r.vehicle) } catch (err) { console.warn('remote departure effect failed', err) }
    }
    const vehicle = r.vehicle
    if (!leaving) {
      if (isBotId(id)) this.ctx.cancelRemoteDeparture?.(vehicle)
      if (this.retainReplica(id, vehicle)) this.ctx.game.remove(vehicle, false)
      else this.ctx.game.remove(vehicle)
      return
    }
    // Deregister now. A pooled bot's rigid body is disabled for the picture, as it will
    // be used again, while an ordinary player's body is removed from the physics world.
    this.ctx.game.remove(vehicle, false)
    if (isBotId(id) && this.bots?.releaseBotVehicle && !this.disposed) {
      vehicle.setParked(true)
      this.ctx.game.scene.add(vehicle.object)
    } else {
      vehicle.detach()
    }
    const departure = {
      vehicle,
      finish: () => {
        if (this.departing.get(id) !== departure) return
        this.departing.delete(id)
        if (!this.retainReplica(id, vehicle)) vehicle.dispose()
      },
    }
    this.departing.set(id, departure)
    void leaving.then(departure.finish, departure.finish)
  }

  private disposed = false
  /** Departures still playing, by id: canceled at once if the same id arrives again. */
  private readonly departing = new Map<number, { vehicle: Vehicle; finish: () => void }>()

  private retainReplica(id: number, vehicle: Vehicle): boolean {
    return !this.disposed && isBotId(id) && (this.bots?.releaseBotVehicle?.(vehicle) ?? false)
  }

  private finishRemoteDepartures(): void {
    for (const departure of this.departing.values()) {
      try { this.ctx.cancelRemoteDeparture?.(departure.vehicle) }
      catch (error) { console.warn('Remote departure cancellation failed', error) }
      finally { departure.finish() }
    }
  }

  /** Dust, tracks, lamps and trails for a remote vehicle. Returns its disposer. */
  private attachEffects(vehicle: Vehicle): () => void {
    try {
      return attachVehicleEffects(this.ctx.game, this.ctx.terrain, vehicle, { local: false })
    } catch (err) {
      // Effects are cosmetic: never let them stop a player from appearing.
      console.warn('vehicle effects not attached', err)
      return () => {}
    }
  }

  /**
   * Remotes whose next vehicle is built but whose body is still on its way, by id (#1092). The
   * next vehicle is parked here, out of the scene and out of the game's systems, while `remotes`
   * keeps the one they are seen in: a player has one vehicle in the world at every moment.
   */
  private readonly changing = new Map<number, Vehicle>()

  /** Forget a change under way and let its parked vehicle go. Its body arriving later does nothing. */
  private dropChange(id: number): void {
    const vehicle = this.changing?.get(id)
    if (!vehicle) return
    this.changing.delete(id)
    if (!this.retainReplica(id, vehicle)) vehicle.dispose()
  }

  /** Kind or colours changed: recolour, or change the vehicle if the kind or configuration did. */
  private applyProfile(info: PlayerInfo): void {
    const r = this.remotes.get(info.id)
    if (!r) return
    r.info = info
    r.vehicle.name = info.name
    const extras = r.vehicle as VehicleExtras
    if (r.owned && needsRebuild(extras.kind, info.kind, extras.config, info.vcfg)) {
      const next = this.changing?.get(info.id) as VehicleExtras | undefined
      // Already on its way: it takes the colours of the latest profile when it takes over.
      if (next && !needsRebuild(next.kind, info.kind, next.config, info.vcfg)) return
      this.dropChange(info.id)
      const t = r.vehicle.body.translation()
      const v = this.makeReplica(info, new THREE.Vector3(t.x, t.y, t.z))
      // Someone still waiting to be shown has no vehicle on screen to keep (arrivals.replace).
      const body = this.arrivals?.isWaiting(info.id) ? null : bodyWait(v)
      if (!body) { this.changeVehicle(r, v); return }
      // They keep the vehicle they are seen in until the new one is whole, as the player's own
      // switch does. The wait is bounded (vehicles.bodyWait): a body that fails or never answers
      // hands over to the generated build, whose body then mounts only out of sight.
      v.isLocal = false
      v.setParked(true)
      this.changing.set(info.id, v)
      void body.then(() => {
        if (this.changing.get(info.id) !== v) return
        const now = this.remotes.get(info.id)
        // Gone from the physics world: the next step forgets this remote (fixedUpdate).
        if (!now || !bodyAlive(this.ctx.game.world, now.vehicle)) { this.dropChange(info.id); return }
        this.changing.delete(info.id)
        const at = now.vehicle.body.translation()
        const place = new THREE.Vector3(at.x, at.y, at.z)
        v.setParked(false)
        v.teleport(place, 0)
        v.snapPose(place, new THREE.Quaternion().copy(now.vehicle.body.rotation()))
        this.changeVehicle(now, v)
      })
      return
    }
    // The vehicle they are seen in is the one announced: any change under way was taken back.
    this.dropChange(info.id)
    // One profile per change; each client eases to it on its own, so a Randomize costs the room one message.
    if (!isBotId(info.id)) this.tintRemote(info.id, extras, info.colors, info.trim ?? DEFAULT_TRIM, info.skin ?? DEFAULT_SKIN)
  }

  /** Put remote `r` in vehicle `v`, where its present one is, and retire that one. */
  private changeVehicle(r: RemotePlayer, v: Vehicle): void {
    const info = r.info
    const extras = r.vehicle as VehicleExtras
    const q = r.vehicle.body.rotation()
    r.releasePose()
    r.disposeEffects()
    if (isBotId(info.id)) this.ctx.cancelRemoteDeparture?.(r.vehicle)
    if (this.retainReplica(info.id, r.vehicle)) this.ctx.game.remove(r.vehicle, false)
    else this.ctx.game.remove(r.vehicle)
    v.body.setRotation(q, true)
    this.ctx.game.add(v)
    const next = new RemotePlayer(info, v)
    next.wrapSize = this.wrapSize
    next.groundAt = this.groundAt
    next.iceSince = this.iceSince
    if (extras.kind === info.kind) next.clearance = r.clearance
    if (Number.isFinite(r.delay)) next.delay = r.delay
    if (Number.isFinite(r.lastPushedAt)) next.lastPushedAt = r.lastPushedAt
    if (Number.isFinite(r.lastContactAt)) next.lastContactAt = r.lastContactAt
    if (Number.isFinite(r.lastRamSent)) next.lastRamSent = r.lastRamSent
    if (typeof r.paused === 'boolean') next.paused = r.paused
    if (typeof r.responding === 'boolean') next.responding = r.responding
    next.disposeEffects = this.attachEffects(v)
    for (const s of [...r.buffer.states].reverse()) next.buffer.push(s, s.t, netSendRate.value, false)
    next.buffer.copyTimingFrom(r.buffer as never)
    this.remoteTints?.delete(info.id)
    this.remotes.set(info.id, next)
    const [body, accent] = isBotId(info.id) ? botColors(info.id - BOT_ID_BASE) : info.colors
    ;(v as VehicleExtras).setColors?.(body, accent, info.trim ?? DEFAULT_TRIM, info.skin ?? DEFAULT_SKIN)
    // Still waiting its turn to be shown: the new vehicle waits in its place, unseen.
    if (this.arrivals?.replace(info.id, v)) return
    try {
      this.ctx.onRemoteVehicleChanged?.(v)
    } catch (err) {
      // A cosmetic effect must not interrupt profile or subsequent snapshot handling.
      console.warn('remote arrival effect failed', err)
    }
  }

  /** True on the rebuild that brings a different world (see core/worldEntry.ts). */
  private readonly enteredWorld = createWorldEntry()
  /** Ground parameters and world identity the current gateway pairs belong to (#987). */
  private portalGroundKey = terrainGroundKey()
  private portalWorldKey = worldIdentity()

  private onTerrainRegenerated(): void {
    const entered = this.enteredWorld(this.ctx.arrivalReleased?.())
    // A reshape (#542: a brush, a road, plants, pieces) is the same world with edited ground:
    // gear, cords, rescue state, bots and every remote vehicle stay exactly as they are. Only the
    // hill is found again, since the summit may have moved; the player's own vehicle is seen to by
    // main.ts (settleAfterReshape), once.
    if (this.ctx.terrain.regeneratedByReshape?.()) {
      if (!entered) {
        this.zoneTimer = 0
        this.localZoneKey = ''
        return
      }
      // A different world after all: seat for it without asking createWorldEntry twice.
      this.rebuiltFor(true)
      return
    }
    this.rebuiltFor(entered)
  }

  private rebuiltFor(entered: boolean): void {
    // A new world (another planet, a new seed, the room's world on joining) is built in place,
    // under the same gear systems: a cord anchored in the old ground would hang in the new
    // sky, and a carry or shot would continue in a world it never belonged to.
    const hadPendingArrival = this.pendingPadStack !== null
    // Gateway pairs belong to the ground they stand on (#987): keep them on a same-world,
    // same-ground rebuild (such as a graphics quality step or a queued welcome rebuild), and
    // forget only crossing history so re-seating the vehicle cannot trigger a phantom crossing.
    this.pendingPadStack = null
    this.shoves?.clear()
    if (this.flares) this.flares.length = 0
    const groundKey = terrainGroundKey()
    const worldKey = worldIdentity()
    const sameGround = groundKey === this.portalGroundKey && worldKey === this.portalWorldKey
    this.portalGroundKey = groundKey
    this.portalWorldKey = worldKey
    this.resetGear('all', { keepPortals: sameGround })
    // New ground: a stuck state from before is void (noticed afresh if it is still in the
    // lava), so the room counts the player on the hill again meanwhile.
    if (this.seat.rescue.stuck && this.connected) this.send({ type: 'freed' })
    this.seat.rescue.release()
    // The summit moved with the world: recompute the hill now, and the host resends it.
    this.zoneTimer = 0
    this.localZoneKey = ''
    // Same-world rebuilds (a terrain slider or seed; a graphics quality step never rebuilds the
    // terrain) temporarily respawn local bots onto the new ground; keep requested slots alive on
    // the server so room trait/kind overrides survive.
    this.botRefillUntil = entered ? 0 : performance.now() + 4500
    if (this.ctx.arrivalHeld?.()) {
      // The crossing places the held vehicle, including when the room answers before the ground arrives.
    } else if (this.rebuildingLateArrival) {
      // The earlier world listener skipped its fresh spawn. Only lift out of new ground or
      // liquid. A teleport would also stop the vehicle and turn it upright.
      this.offlineArrival = null
      const v = this.ctx.player, at = v.body.translation()
      const turn = new THREE.Quaternion().copy(v.body.rotation())
      const floor = reseatPosition(at, this.ctx.terrain, v.restHeight(), v, turn)
      if (floor.y > at.y) v.snapPose(floor, turn)
      this.announcePose()
    } else if (hadPendingArrival && this.connected) {
      // Do not drop an in-flight arrival wait on terrain rebuild and strand the newcomer on Pad 0 (#1197).
      this.arrivalSpawnNeeded = true
    } else if (this.everWelcomed) {
      if (entered && this.connected && ((this.players?.size ?? 0) > 1 || this.remotes.size > 0)) {
        const occupants = this.arrivalOccupants()
        const pad = this.ctx.terrain.materializationPoint?.() ?? this.ctx.terrain.spawnPoint(this.slot)
        this.placePlayerAtMaterialization(pad, occupants)
        this.announcePose()
      } else {
        // Same-world rebuilds only raise the vehicle if the new terrain would bury it (#945).
        seatAfterRebuild(this.ctx.player, this.ctx.terrain, entered, this.slot)
      }
    }
    const h = (x: number, z: number) => this.ctx.terrain.heightAt(x, z)
    for (const r of this.remotes.values()) {
      const preserveNewest = !entered || r.lastPushedAt >= this.welcomedAt
      r.reseat(h, entered, preserveNewest)
    }
  }

  // -------------------------------------------------------------------------------------
  // Hidden tabs
  // -------------------------------------------------------------------------------------

  /**
   * The game paused or resumed, for either reason (the player's own pause, or a hidden
   * page). Call from the one pause subscription (src/core/pause.ts). While paused a
   * once-a-second heartbeat tells the room we are parked, not lost; on resuming the latency
   * estimates start afresh. Once this has been called, the page's visibility alone no
   * longer starts or stops the heartbeat.
   */
  setPaused(paused: boolean, reason: 'user' | 'hidden' | null = null): void {
    // The room passes host on sooner for a hidden page than for the player's own pause; the
    // heartbeat says which (FLAG_USER_PAUSE).
    this.pauseReason = paused ? reason : null
    this.heartbeat.setPaused(paused)
  }
  /** Why the game is paused, as the pause state reports it; null while running or unknown. */
  private pauseReason: 'user' | 'hidden' | null = null

  private sendPing(): void {
    const now = performance.now()
    this.lastPingAt = now
    this.pingTimer = this.pingsSent < 5 ? 0.25 : 2
    this.pingsSent++
    this.send({ type: 'ping', t: now })
  }

  /** Trigger an immediate fast ping burst after waking from a pause, hidden tab, or OS sleep (#948). */
  private resyncClock(): void {
    if (performance.now() - this.lastPingAt < 100 && this.pingsSent > 0 && this.pingsSent <= 5) return
    this.pingsSent = 0
    this.pingTimer = 0
    if (this.conn.state === 'open') this.sendPing()
  }

  private onResumed(): void {
    for (const r of this.remotes.values()) r.buffer.restartEstimate()
    this.resyncClock()
  }

  /** Fallback for a page that never calls setPaused: a hidden page counts as paused. */
  private onVisibility(): void {
    this.heartbeat.visibility(document.hidden)
    if (!document.hidden) this.resyncClock()
  }

  private sendHeartbeat(): void {
    if (!this.connected || this.arrivalSpawnNeeded || this.looking) return
    if (this.pendingPadStack) {
      // A hidden page draws no frames, so nothing blocks it: one heartbeat, a second apart, is the whole wait.
      if (performance.now() - this.pendingPadStack.counted < PAD_WAIT_MS) return
      this.finishPadStack()
      return
    }
    const s = this.vehicleState(this.ctx.player)
    // A wave's timer runs in the physics step, which a pause stops: a paused rider is not waving (#889).
    if (this.ctx.player.kind === 'rey') s.hoverSub = false
    // Parked on an ice slab (#1019) we go where it drifts: our own copy of it stands still while we are paused.
    // Somebody else may be tipping it by now, so the word is our spot on it with nobody on it (WireState.onIce).
    const place = this.ctx.terrain.icePlace?.(this.ctx.player), ride = place ? this.ctx.terrain.icePose?.(place, true) : null
    if (ride) { s.p = ride.p; s.q = ride.q }
    this.conn.send(encodeState({ id: 0, t: this.clock.now(), ...s, p: this.canonical(s.p), v: [0, 0, 0], w: [0, 0, 0], paused: true, onIce: Boolean(ride), userPaused: this.pauseReason === 'user', ...(this.tellJump() ? { teleported: true } : {}) }) as Uint8Array<ArrayBuffer>)
    this.stats.heartbeats++
  }

  private probePlayerMaterialization(x: number, z: number, underwater = false): MaterializationSurface | null {
    const terrain = this.ctx.terrain
    if (!terrain.wrapSize && (Math.abs(x) > terrain.size / 2 - 3 || Math.abs(z) > terrain.size / 2 - 3)) return null
    const deck = this.arrivalDeck
    if (deck && deck.x === x && deck.z === z) {
      return { surfaceY: deck.y, baseY: deck.y + this.ctx.player.restHeight() }
    }
    const ground = terrain.heightAt(x, z)
    if (!Number.isFinite(ground)) return null
    const floats = !underwater && (this.kind === 'hovercraft' || this.kind === 'jet')
    if (terrain.liquidKindAt?.(x, z) === 'lava') return null
    // An ice floe (#1019) is footing for anything, wheels too, though the water round it is not.
    const slab = terrain.floeTopAt?.(x, z) ?? -Infinity
    if (!underwater && slab > ground) return { surfaceY: slab, baseY: slab + this.ctx.player.restHeight() }
    const liquid = terrain.liquidHeightAt?.(x, z) ?? -Infinity
    const flooded = Number.isFinite(liquid) && liquid > ground + 0.15
    if (underwater && !flooded) return null
    if (!floats && ((!underwater && flooded) || (terrain.normalAt?.(x, z, this.spotNormal)?.y ?? 1) < 0.65)) return null
    const surfaceY = floats ? Math.max(ground, Number.isFinite(liquid) ? liquid : -Infinity) : ground
    return { surfaceY, baseY: surfaceY + this.ctx.player.restHeight() }
  }

  /** The places round a start the visit asked for: the pad's own are across the world from it. */
  private besideStart?: readonly { x: number; z: number }[]
  private arrivalDeck?: { x: number; y: number; z: number }
  private askedStart(occupants: readonly MaterializationOccupant[], again: boolean | 'lifting' = false) {
    const start = this.ctx.arrivalStart?.(occupants.filter(o => o.human), again)
    if (start !== undefined || !again) {
      this.besideStart = start ? start.beside ?? [] : undefined
      // Only a world generated start can supply a deck. The ground below
      // stays usable, including for saved positions and neighbouring arrivals.
      this.arrivalDeck = start?.deckY !== undefined && Number.isFinite(start.deckY)
        ? { x: start.position.x, y: start.deckY, z: start.position.z } : undefined
    }
    return start === null ? this.ctx.terrain.materializationPoint?.() ?? this.ctx.terrain.spawnPoint(0) : start
  }

  /** Earlier human players in the room who have not yet reported a position (#1197). */
  private unheardEarlierHumans(seen?: ReadonlySet<number>): PlayerInfo[] {
    if (!this.players || !Number.isFinite(this.id)) return []
    const out: PlayerInfo[] = []
    for (const p of this.players.values()) {
      if (p.id === this.id || p.bot || isBotId(p.id) || p.id >= this.id) continue
      if (this.remotes?.has(p.id) || seen?.has(p.id)) continue
      out.push(p)
    }
    out.sort((a, b) => a.id - b.id)
    if (out.length > 16) out.length = 16
    return out
  }

  /** Whether our pre-reveal spot now overlaps another vehicle or an unheard earlier human's pad (#1197). */
  private isArrivalSpotObstructed(placedPad: { pad: THREE.Vector3; heading: number }): boolean {
    const me = this.ctx.player?.body?.translation?.()
    if (!me || !Number.isFinite(me.x) || !Number.isFinite(me.z)) return false
    const wrap = this.ctx.terrain.wrapSize ?? 0
    const humanClear = HUMAN_CLEAR_RADIUS - 0.5
    for (const o of this.arrivalOccupants()) {
      const minDist = o.human ? humanClear : STACK_RADIUS
      if (flatDistXZ(me.x, me.z, o.x, o.z, wrap) < minDist) return true
    }
    if (this.unheardEarlierHumans().length > 0 && flatDistXZ(me.x, me.z, placedPad.pad.x, placedPad.pad.z, wrap) < humanClear) {
      return true
    }
    return false
  }

  private placePlayerAtMaterialization(
    pad: { position: THREE.Vector3; heading: number },
    occupants: readonly MaterializationOccupant[],
    seen?: ReadonlySet<number>,
  ): THREE.Vector3 {
    // Others may have seen the car already: their copy must jump there too, not slide through whoever stands between
    // (#1201). Only the next state says so: the car's own count would also let go of the camera a link has placed.
    this.lastPlayerTeleportSeq = (this.ctx.player.teleportSeq ?? 0) - 1
    const wrap = this.ctx.terrain.wrapSize ?? 0
    const padGround = this.ctx.terrain.heightAt(pad.position.x, pad.position.z)
    const padLiquid = this.ctx.terrain.liquidHeightAt?.(pad.position.x, pad.position.z) ?? -Infinity
    // On the bed, not merely lower than the wave: a crest over a start on the surface once sent a Hovercraft 58 m down (#1065).
    const underwater = Number.isFinite(padGround + padLiquid) && padLiquid > padGround + 0.15 &&
      pad.position.y < padLiquid && pad.position.y - padGround < Math.max(padLiquid - pad.position.y, this.ctx.player.restHeight() + 0.5) &&
      this.ctx.terrain.liquidKindAt?.(pad.position.x, pad.position.z) !== 'lava'
    const padSpot = { x: pad.position.x, y: padGround + this.ctx.player.restHeight(), z: pad.position.z, heading: pad.heading }
    const places = this.besideStart ?? this.ctx.terrain.arrivalPlaces?.()
    const effective: MaterializationOccupant[] = [...occupants]
    const unheard = this.unheardEarlierHumans(seen)
    for (let i = 0; i < unheard.length; i++) {
      const prior = resolveMaterializationSpot({
        pad: padSpot,
        occupants: effective,
        probe: (x, z) => this.probePlayerMaterialization(x, z, underwater),
        allowStackAboveBots: false,
        wrapSize: wrap,
        slot: Number.isFinite(unheard[i].slot) ? unheard[i].slot : i,
        places,
      })
      if (prior) effective.push({ x: prior.x, y: prior.y, z: prior.z, human: true })
      else effective.push({ x: padSpot.x, y: padSpot.y, z: padSpot.z, human: true })
    }
    const resolved = resolveMaterializationSpot({
      pad: padSpot,
      occupants: effective,
      probe: (x, z) => this.probePlayerMaterialization(x, z, underwater),
      allowStackAboveBots: false,
      wrapSize: wrap,
      slot: this.slot,
      places,
    })
    if (resolved) {
      const pos = new THREE.Vector3(resolved.x, resolved.y, resolved.z)
      this.ctx.player.teleport(pos, resolved.heading)
      if (resolved.spill) this.ctx.player.body.setLinvel(resolved.spill, true)
      return pos
    }
    if (underwater) {
      const seabed = new THREE.Vector3(pad.position.x, padGround + this.ctx.player.restHeight(), pad.position.z)
      this.ctx.player.teleport(seabed, pad.heading)
      return seabed
    }
    const humans = effective.filter(o => o.human)
    for (let attempt = 0; attempt < 16; attempt++) {
      const spot = this.ctx.terrain.spawnPoint(this.slot + attempt)
      if (humans.some(h => flatDistXZ(h.x, h.z, spot.position.x, spot.position.z, wrap) < HUMAN_CLEAR_RADIUS)) continue
      const at = reseatPosition(spot.position, this.ctx.terrain, this.ctx.player.restHeight())
      this.ctx.player.teleport(at, spot.heading)
      return at
    }
    const fallback = reseatPosition(pad.position, this.ctx.terrain, this.ctx.player.restHeight())
    this.ctx.player.teleport(fallback, pad.heading)
    return fallback
  }

  /** Everybody whose place is known, for an arrival to keep clear of. */
  private arrivalOccupants(): MaterializationOccupant[] {
    const occupants: MaterializationOccupant[] = []
    for (const [id, r] of this.remotes) {
      // Prefer the freshest heard state, even for a parked replica or before the next steer step (#1197).
      const heard = r.buffer?.newest?.p
      const p = heard ? { x: heard[0], y: heard[1], z: heard[2] } : r.vehicle.body.translation()
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue
      occupants.push({ x: p.x, y: p.y, z: p.z, human: !isBotId(id) })
    }
    for (const b of this.bots?.vehicles ?? []) {
      const p = b.body.translation()
      if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
        occupants.push({ x: p.x, y: p.y, z: p.z, human: false })
      }
    }
    return occupants
  }

  /** The look for what `placeAsCoverLifts` will ask, in pieces. */
  settleAsCoverLifts(): Promise<void> | undefined {
    return this.besideStart ? this.ctx.arrivalLook?.(this.arrivalOccupants().filter(o => o.human), 'lifting') : undefined
  }
  /** As the cover lifts: a link's start that depends on that moment is chosen by it, before anybody has seen the world. */
  placeAsCoverLifts(): void {
    if (!this.besideStart) return
    const occupants = this.arrivalOccupants(), start = this.askedStart(occupants, 'lifting')
    if (start) this.placePlayerAtMaterialization(start, occupants)
  }

  private placeArrivalAfterWelcome(): void {
    if (this.looking) return
    if (this.ctx.restoreArrivalPose?.(false)) { this.arrivalSpawnNeeded = false; this.arrivalPlacedPad = null; return }
    this.ctx.onFreshArrival?.()
    this.afterLook(false, this.arrivalOccupants(), hour => this.placeFirst(hour))
  }
  /** `hour`: the one they are at is not the one the start was looked for, so it is looked for once more. */
  private placeFirst(hour: boolean): void {
    this.arrivalSpawnNeeded = false
    const occupants = this.arrivalOccupants()
    const indexById = new Map<number, number>()
    let remoteIdx = 0
    for (const [id, r] of this.remotes) {
      const heard = r.buffer?.newest?.p
      const p = heard ? { x: heard[0], y: heard[1], z: heard[2] } : r.vehicle.body.translation()
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue
      indexById.set(id, remoteIdx++)
    }
    const pad = this.askedStart(occupants) ?? this.ctx.terrain.materializationPoint?.() ?? this.ctx.terrain.spawnPoint(0)
    const expected = new Set<number>()
    for (const p of this.players.values()) {
      if (p.id !== this.id && !this.remotes.has(p.id) && !(this.isHost && isBotId(p.id))) expected.add(p.id)
    }
    const placed = this.placePlayerAtMaterialization(pad, occupants)
    const padCopy = pad.position.clone()
    this.arrivalPlacedPad = { pad: new THREE.Vector3(pad.position.x, pad.position.y, pad.position.z), heading: pad.heading }
    if (expected.size > 0 || hour && this.besideStart) {
      this.pendingPadStack = {
        pad: padCopy,
        heading: pad.heading,
        expected,
        seen: new Set(),
        occupants,
        indexById,
        waited: 0,
        counted: performance.now(),
        clockChanged: hour,
      }
    } else this.ctx.audio?.play('materialize', placed)
  }

  /**
   * Whether an arrival has waited long enough to hear where the others stand. A new page is often blocked for longer than the
   * whole wait while it makes the world, with their news queued behind it. That time counts for little: by the clock alone the
   * wait was over before the first of it was read, and the newcomer landed on the player already there (#1197).
   */
  private padWaitOver(): boolean {
    const p = this.pendingPadStack!, now = performance.now()
    p.waited += Math.min(now - p.counted, PAD_WAIT_STEP_MS)
    p.counted = now
    return p.waited >= PAD_WAIT_MS
  }

  private finishPadStack(): void {
    const pending = this.pendingPadStack
    if (!pending) return
    this.pendingPadStack = null
    // Refresh live remote poses before settling in case a peer moved or joined during the wait (#1197).
    const indexById = pending.indexById ?? (pending.indexById = new Map())
    for (const [id, r] of this.remotes) {
      const heard = r.buffer?.newest?.p
      const p = heard ? { x: heard[0], y: heard[1], z: heard[2] } : r.vehicle.body.translation()
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue
      const entry = { x: p.x, y: p.y, z: p.z, human: !isBotId(id) }
      const existing = indexById.get(id)
      if (existing !== undefined) pending.occupants[existing] = entry
      else { indexById.set(id, pending.occupants.length); pending.occupants.push(entry) }
    }
    // Whoever opened the same link before is mostly heard from only now, and a link's start keeps clear of them, its lens too.
    // Also re-check if the room host just adjusted the solar hour before reveal (#1274).
    if (this.besideStart && (pending.occupants.some(o => o.human) || pending.clockChanged)) this.afterLook(true, pending.occupants, () => this.standDown(pending, this.askedStart(pending.occupants, true)))
    else this.standDown(pending)
  }
  /** Put the car where it is to be seen, and say so. */
  private standDown(pending: { pad: THREE.Vector3; heading: number; occupants: readonly MaterializationOccupant[]; seen?: ReadonlySet<number> }, again?: { position: THREE.Vector3; heading: number }): void {
    const target = again ?? { position: pending.pad, heading: pending.heading }
    const placed = this.placePlayerAtMaterialization(target, pending.occupants, pending.seen)
    this.arrivalPlacedPad = { pad: new THREE.Vector3(target.position.x, target.position.y, target.position.z), heading: target.heading }
    this.ctx.audio?.play('materialize', placed)
    this.announcePose()
  }

  /** Announce the settled pose even on a hidden page where the heartbeat may be throttled. */
  private announcePose(): void {
    if (!this.connected) return
    if (this.heartbeat.paused || this.pauseReason !== null || (typeof document !== 'undefined' && document.hidden)) {
      this.sendHeartbeat()
    } else {
      this.sendTimer = 0
      this.sendState()
    }
  }

  // -------------------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------------------

  /** Forget privileges synchronously. Only the latest proof on this socket can grant them. */
  private creatorChanged(): void {
    this.creatorRevision++
    if (this.outsideWorld) return
    const me = this.players.get(this.id)
    if (me) delete me.role
    setCreatorSession(false)
    if (this.connected) this.sendCreatorKey()
  }

  private sendCreatorKey(): void {
    if (this.roomCreatorSync) this.send({ type: 'creator-key', request: this.creatorRevision, ...helloCreatorField() })
  }

  private send(msg: ClientMessage): void {
    // World settings waiting for the end of the tick go first: the wire keeps the order of events.
    this.paramOutbox.flush()
    this.conn.send(JSON.stringify(msg))
  }

  private onState(data: ArrayBuffer): void {
    const s = decodeState(data)
    if (!s || s.id === this.id) return
    // The host already simulates the bots; ignore any stragglers from a previous host.
    if (s.bot && this.isHost) return
    const info = this.players.get(s.id)
    if (!info) return
    let r = this.remotes.get(s.id)
    if (!r) {
      longFrames.event('network.remote.spawn')
      r = this.spawnRemote(info, s)
    }
    // A state handled long after our last frame waited behind a local stall (terrain rebuild,
    // shader compile, a hidden tab): its age says nothing about the network.
    const at = performance.now()
    const measure = at - this.frameAt < LOCAL_STALL_MS && at > this.stallUntil
    r.push(s, this.clock.now(), netSendRate.value, measure)
    // Also when a frame is drawn before the next physics step: at its first state it would be ahead of itself.
    if (r.arriving) r.steer(this.clock.now() - r.delay, netExtrapolate.value, this.ctx.player.body.translation(), netProxyRadius.value, netProxyBlend.value)
    this.stats.statesReceived++
    if (this.pendingPadStack) {
      const pending = this.pendingPadStack
      if (pending.expected.has(s.id)) pending.seen.add(s.id)
      if (Number.isFinite(s.p[0]) && Number.isFinite(s.p[1]) && Number.isFinite(s.p[2])) {
        const entry = { x: s.p[0], y: s.p[1], z: s.p[2], human: !s.bot }
        const indexById = pending.indexById ?? (pending.indexById = new Map())
        const existing = indexById.get(s.id)
        if (existing !== undefined) pending.occupants[existing] = entry
        else { indexById.set(s.id, pending.occupants.length); pending.occupants.push(entry) }
      }
      if (pending.seen.size >= pending.expected.size || this.padWaitOver()) {
        this.finishPadStack()
      }
    }
  }

  /** Where another player's horn is now, or nothing once it can no longer be heard: they left, we lost the room, or they were muted here. */
  private hornAt(id: number): { x: number; y: number; z: number } | undefined {
    return this.connected && !this.chat.muted.has(id) ? this.remotes.get(id)?.vehicle.object.position : undefined
  }

  /**
   * A player's place among the people here, by who arrived first (#869). Everyone holds the same
   * list, so everyone hears the same player on the same part of the chord. The first three
   * people take its three parts and a fourth starts again at the root, so in a bigger room two
   * people may share a part. Room numbers alone would not do: they only climb, so players 1 and
   * 4, once 2 and 3 have left, would share one with nobody on the others.
   */
  private hornPlace(id: number): number {
    let place = 0
    for (const p of this.players.values()) if (!p.bot && p.id < id) place++
    return place
  }

  private onMessage(msg: ServerMessage): void {
    // Anything the room says may change what the status, scores or tags show.
    this.uiDirty = true
    switch (msg.type) {
      case 'voice-session':
      case 'voice-answer':
      case 'voice-offer':
      case 'voice-drop':
      case 'voice-ice':
      case 'voice-end':
      case 'voice-ready':
      case 'voice-channel':
        this.voice?.receive(msg)
        break
      case 'voice-mics':
        this.micsRevision++
        this.mics.clear()
        if (Array.isArray(msg.off)) for (const id of msg.off) this.mics.set(id, false)
        if (Array.isArray(msg.open)) for (const id of msg.open) this.mics.set(id, true)
        break
      case 'race':
        this.raceBridge.receive(msg.race)
        break
      case 'build':
        roomBuild.onPart(msg)
        break
      case 'build-authors': roomBuild.onAuthors(msg); break
      case 'build-edit': roomBuild.onEdit(msg); break
      case 'build-ok': roomBuild.onOk(msg); break
      case 'build-no': roomBuild.onNo(msg); break
      case 'welcome': {
        this.micsRevision++
        this.mics.clear() // the room says again, after this, if anyone is in voice
        const room = this.ctx.room
        if (createdPublicRoom(room) && msg.room !== room) {
          // Some other room's world: never taken, and no proof that ours is gone. A room server on
          // another build can answer so for a while. Drive on here and ask again (#1443).
          this.onDisconnect(true)
          this.conn.reconnectSoon(Math.min(5000, 250 * 2 ** Math.min(this.busyRetries++, 5)))
          break
        }
        const sierraWelcome = msg.params['terrain.kind'] === KIND_ALPINE && msg.params['terrain.alpineAscent'] === 1
          && msg.params['terrain.alpineRelief'] === ALPINE_SIERRA_SETTINGS['terrain.alpineRelief']
        if (this.offeredSierra && msg.alpineRelief4 !== true && !sierraWelcome) {
          this.roomDecision('stop', 'Alpine update required')
          this.stopExactJoin('This server needs an update to open this Alpine world.')
          reloadForNewProtocol()
          break
        }
        // Assignment can silently move a returning player from a numbered planet back to the first.
        if (this.assignedRoom && typeof msg.room === 'string' && msg.room !== this.assignedRoom && isDefaultRoom(room)) {
          this.roomDecision('move', 'public seat reassigned', this.interruptedBy)
        }
        this.interruptedBy = undefined
        if (createdPublicRoom(room)) clearPublicWorldClaim(room)
        this.hostTerm++
        longFrames.event('network.welcome')
        this.welcomedAt = performance.now()
        this.disconnectedAt = 0
        // Bot-on-bot rams are reported only to a room that says it understands them.
        this.botRams.enabled = msg.botRams === true
        this.roomChargeAim = msg.chargeAim === true
        this.roomFloes = msg.floes === true
        this.floeSync.reset()
        this.roomHorn = msg.horn === true
        this.roomTunes = msg.tunes === true
        this.roomCreatures = Array.isArray(msg.creatures)
        resetCreatureEvents((msg.creatures ?? []).flatMap(raw => agreedCreatureEvent(raw, msg.chimeVehicle) ?? []))
        this.roomCanReport = msg.canReport === true
        this.uiDirty = true
        this.chargeAim.reset()
        this.botChargeAim.clear()
        this.localAfterFull = false
        this.localOffline = false
        // From here the room says who hosts (see updateBotRole).
        this.hostThroughDrop = false
        this.joinStatus = ''
        this.overflowRetries = 0
        this.busyRetries = 0
        this.refusedRoom = null
        // Seats are given lowest first, so a later planet that was not this tab's own means the first is full.
        const movedTo = isDefaultRoom(this.ctx.room) && typeof msg.room === 'string' && msg.room.includes('#') && msg.room !== this.assignedRoom ? msg.room : null
        if (typeof msg.room === 'string' && (isDefaultRoom(this.ctx.room) || exactPublicRoom(this.ctx.room) === msg.room)) {
          this.assignedRoom = msg.room
          if (isDefaultRoom(this.ctx.room)) this.saveAssignedSeat(canonicalRoom(this.ctx.room), msg.room)
        }
        // Another world, or another copy of a full one: ids mean other people there.
        const sameRoom = this.chatRoom !== null && this.chatRoom === msg.room
        if (this.chatRoom !== null && this.chatRoom !== msg.room) {
          this.chat.newRoom()
          this.botPlay?.clear()
        }
        this.chatRoom = msg.room
        this.id = msg.id
        this.slot = msg.slot
        // The vehicle's own fall and underground rescue puts it back at this slot.
        this.ctx.player.spawnSlot = msg.slot
        this.clock.seed(msg.serverTime)
        this.players.clear()
        for (const p of msg.players) this.players.set(p.id, p)
        this.roomCreatorSync = !!msg.creatorSync
        setLocalPortal(msg.creatorSync === 'local')
        const me = this.players.get(this.id)
        // The portal may have changed between hello and welcome.
        if (this.helloCreatorRevision !== this.creatorRevision) {
          if (me) delete me.role
          this.sendCreatorKey()
        }
        setCreatorSession(me?.role === 'creator')
        this.game = normalizeGame(msg.game)
        this.roomKind = msg.roomKind ?? null
        this.botTraits.clear()
        for (const [id, traits] of Object.entries(msg.botTraits ?? {})) this.applyBotTraits(Number(id), traits)
        this.botKindOverrides.clear()
        for (const [id, kind] of Object.entries(msg.botKinds ?? {})) {
          const clean = cleanBotKind(kind)
          if (clean) this.applyBotKindOverride(Number(id), clean)
        }
        this.roomBotPlay = msg.botPlay !== undefined && typeof msg.botPlay === 'object' && msg.botPlay !== null
        if (this.botPlay) {
          if (this.roomBotPlay) {
            this.botPlay.clear()
            const nowSec = performance.now() / 1000
            for (const [rawId, state] of Object.entries(msg.botPlay ?? {})) {
              const id = Number(rawId)
              if (Number.isInteger(id) && id > 0 && state && typeof state === 'object') this.botPlay.set(id, { state: { ...state }, at: nowSec })
            }
          } else if (!sameRoom) {
            this.botPlay.clear()
          } else {
            for (const id of [...this.botPlay.keys()]) if (!this.players.has(id)) this.botPlay.delete(id)
          }
        }
        // The room's world (seed included) first: the terrain regenerates before anything
        // spawns, and onTerrainRegenerated seats us on the new ground.
        // The room's world replaces ours entirely, gaps included; see applyRoomWorld.
        applyRoomWorld(msg.params)
        // After the world it belongs to: a record of another seed is dropped.
        cloudsOfRoom(msg.clouds)
        noteAlpineRoom(msg.room)
        // Terrain queues its rebuild while applying the snapshot. A matching snapshot must
        // not exempt the next deliberate world change from ordinary arrival placement.
        this.offlineArrival = this.offlineArrival === 'waiting' && this.ctx.terrain.ready === false ? 'rebuilding' : null
        this.roomPortals = msg.portalSync === true
        roomBuild.onWelcome(msg.buildSync === true, msg.buildWorld, {
          send: m => this.send(m), me: () => this.id,
          builder: () => this.connected ? this.game.builder ?? this.game.host : 0,
        })
        this.portalGroundKey = terrainGroundKey()
        this.portalWorldKey = worldIdentity()
        this.portals?.clearAll()
        if (Array.isArray(msg.portals)) {
          for (const entry of msg.portals) {
            this.portals?.applyRemote(entry.from, { slot: entry.slot, p: entry.p, n: entry.n, up: entry.up })
          }
        }
        this.ctx.proposeAlpineCreation = false
        this.mapTimer = 0
        if (this.everWelcomed && !this.welcomed) this.sessionRejoins++
        try { this.ctx.onWelcome?.(movedTo, this.enteredWorld) } catch (error) { console.error('Mira: the welcome hook failed', error) }
        this.welcomed = true
        this.syncBotPlayerCount()
        if (msg.voice) void this.enterVoiceRoom(msg.id, msg.room)
        else this.leaveVoiceRoom()
        this.raceBridge.receive(msg.race ?? null)
        this.raceBridge.update()
        this.botKinds.clear()
        this.updateBotRole()
        this.applyHostBotOverrides()
        this.bounds.slot = msg.slot
        if (this.arrivalSpawnNeeded && this.ctx.terrain.ready !== false && !this.ctx.arrivalHeld?.()) this.placeArrivalAfterWelcome()
        this.everWelcomed = true
        this.roomBatchesParams = msg.paramBatch === true
        this.resendUnsent()
        this.resendProfile()
        this.syncRescueAfterWelcome()
        if (!this.arrivalPlacementPending && !this.rebuildingLateArrival) this.announcePose()
        this.event(joinedText(msg.room, this.players.get(msg.id)?.name))
        break
      }
      case 'pong':
        if (this.clock.pong(msg.t, msg.serverTime)) {
          // Local clock stepped (e.g. device sleep paused performance.now(), #948): restart remote
          // latency estimates so pre-snap negative ages cannot pin autoDelay high, and refine RTT fast.
          for (const r of this.remotes.values()) r.buffer.restartEstimate()
          this.pingsSent = Math.min(this.pingsSent, 1)
          this.pingTimer = Math.min(this.pingTimer, 0.25)
        }
        break
      case 'join':
        longFrames.event('network.join')
        this.players.set(msg.player.id, msg.player)
        this.syncBotPlayerCount()
        if (!msg.player.bot) this.event(`${msg.player.name} joined`)
        break
      case 'profile': {
        longFrames.event('network.profile')
        const self = msg.player.id === this.id
        if (self && msg.creatorRequest !== undefined && msg.creatorRequest !== this.creatorRevision) break
        // A profile already in flight (for example a rename) cannot undo sign-out.
        if (self && msg.creatorRequest === undefined && !this.players.get(this.id)?.role) delete msg.player.role
        const before = this.players.get(msg.player.id)?.name
        this.players.set(msg.player.id, msg.player)
        if (self) setCreatorSession(msg.player.role === 'creator')
        this.applyProfile(msg.player)
        // Name tags, the Players list and later messages read the roster, so they follow at once.
        if (before && before !== msg.player.name) {
          this.voice?.refreshRoster()
          if (msg.player.id !== this.id && !msg.player.bot) this.event(`${before} is now ${msg.player.name}`)
        }
        break
      }
      case 'leave':
        longFrames.event('network.leave')
        this.departed.set(msg.id, this.displayName(msg.id))
        if (this.departed.size > 32) this.departed.delete(this.departed.keys().next().value!)
        if (!isBotId(msg.id)) this.event(`${this.nameOf(msg.id)} left`)
        this.botKinds.delete(msg.id)
        this.botPlay?.delete(msg.id)
        this.players.delete(msg.id)
        this.syncBotPlayerCount()
        // #993: a vehicle that drove into the world arch is gone through it, with no departure effect.
        this.removeRemote(msg.id, !this.leftThroughArch(msg.id))
        if (this.pendingPadStack?.expected.delete(msg.id)) {
          this.pendingPadStack.seen.delete(msg.id)
          if (this.pendingPadStack.seen.size >= this.pendingPadStack.expected.size) this.finishPadStack()
        }
        break
      case 'param':
        longFrames.event('network.param')
        if (msg.id === buildEveryone.def.id && msg.value !== buildEveryone.value && msg.from !== this.id && msg.from !== 0) {
          this.event(msg.value ? `${this.nameOf(msg.from)} opened building to everyone` : `${this.nameOf(msg.from)} closed building to others`)
        }
        params.set(msg.id, msg.value, 'remote')
        if (msg.id.startsWith('map.')) this.mapTimer = 0
        // The room forgets its record with the setting.
        if (msg.id === weatherShared.def.id && !msg.value) forgetClouds()
        if (msg.from === 0) this.event(BUILDER_PARAMS.has(msg.id) ? 'Only the player who started this world can change who builds in it' : `Shared sliders are locked by the host`)
        // Co-arriving `?meet=` guest in a fresh overflow room: if the room opener sets the camp hour
        // before we have revealed the world, re-evaluate our start so we arrive at the campfire too (#1274).
        if ((msg.id === 'sun.timeOfDay' || msg.id === 'sun.dayEpoch') && !this.isHost) {
          // In the first look of all nobody has a start yet: it is over soon, and is told then.
          if (this.looking && this.arrivalSpawnNeeded) this.looking.hour = true
          else if (this.besideStart === undefined) break
          else if (this.pendingPadStack) this.pendingPadStack.clockChanged = true
          else {
            const occupants = this.meetClockOccupants()
            this.afterLook(true, occupants, () => {
              const again = this.askedStart(occupants, true)
              if (again) this.placePlayerAtMaterialization(again, occupants)
            })
          }
        }
        break
      case 'clouds':
        takeRoomClouds(msg.record)
        break
      case 'fire':
        if (this.players.has(msg.from)) {
          const near = this.nearShot(msg.shot)
          if (msg.shot.k === 'pester') this.pesters.spawn(msg.from, near, this.clock.now() - msg.shot.t)
          else {
            const shooter = this.vehicleOf(msg.from) as (Vehicle & { onBlasterShot?(dirWorld?: THREE.Vector3, red?: boolean): void }) | undefined
            shooter?.onBlasterShot?.(this.blasterDirTmp.set(near.d[0], near.d[1], near.d[2]), msg.shot.k === 'red')
            this.lasers.spawn(msg.from, near, this.clock.now() - msg.shot.t)
          }
          if (msg.shot.k === 'pester') { const [x, y, z] = near.o; this.ctx.audio?.play('laserShot', { x, y, z }) }
          else this.shotSound(near.o, false)
          // The bolt is away: its charge is over, whether or not its "ended" has arrived yet.
          if (msg.shot.k === 'red') this.remoteCharges.end(msg.from)
        }
        break
      case 'creature-refused': {
        const e = decodeCreatureEvent(msg.e)
        if (e) refuseCreatureEvent(e)
        break
      }
      case 'creature': {
        const e = agreedCreatureEvent(msg.e, msg.chimeVehicle)
        if (e) receiveCreatureEvent(e)
        break
      }
      case 'tune': {
        const e = decodeHornTune(msg.e)
        // A tune that began a while ago, held up by a hidden tab, is over for everyone else.
        const wait = e ? e.start - this.clock.now() : 0
        if (!e || wait < -3 || wait > 10) break
        const players = e.band.map(id => () => this.chat.muted.has(id) ? undefined : this.vehicleOf(id)?.object.position)
        try { this.ctx.audio?.hornTune?.(e.tune, players, wait) } catch { /* audio without a horn */ }
        break
      }
      case 'charge':
        // Our own bots' charges are drawn by their own gear here.
        if (msg.from !== this.id && this.players.has(msg.from) && !this.botGear.has(msg.from)) this.remoteCharges.apply(msg.from, msg.c)
        break
      case 'horn': {
        // Heard from where their vehicle is drawn here. One we cannot see is one we cannot hear,
        // and a player we muted is muted here too.
        const { from } = msg, audio = this.ctx.audio
        if (from === this.id) break
        try {
          if ('end' in msg) { audio?.remoteHornUp?.(from, cleanHornMs(msg.end) ?? 0); break }
          const hz = cleanHornHz(msg.hz), at = this.hornAt(from)
          if (!at || hz === null) break
          if (msg.hold) audio?.remoteHornDown?.(from, () => this.hornAt(from), hz, this.hornPlace(from))
          else audio?.remoteHorn?.(at, hz, this.hornPlace(from))
        } catch { /* audio without a horn */ }
        break
      }
      case 'cord':
        if (this.players.has(msg.from)) (this.botGear.get(msg.from)?.bungee ?? this.bungee).applyRemote(msg.from, msg.cord, this.clock.now() - msg.t)
        break
      case 'yoink':
        if (this.players.has(msg.from)) (this.botGear.get(msg.from)?.yoink ?? this.yoink).applyRemote(msg.from, msg.y)
        if (msg.y.s === 'grab' || msg.y.s === 'fling') this.onStruck(msg.y.to, msg.from)
        break
      case 'portal':
        if (msg.portal.slot === 'clear' && msg.from === this.id) this.portals?.forgetOwner(this.id)
        else if (msg.from !== this.id && this.players.has(msg.from)) this.portals?.applyRemote(msg.from, msg.portal)
        break
      case 'portal-refused':
        this.portals?.refused(msg.slot, msg.p, msg.held)
        break
      case 'unhook':
        // The player our cord (or our bot's) is tied to asked to be let go. The room checked it.
        if (msg.owner === this.id) this.bungee.letGo('unhooked')
        else if (this.isHost && isBotId(msg.owner)) {
          this.botGear.get(msg.owner)?.bungee.letGo('unhooked')
          this.onBotUnhooked(msg.by, msg.owner)
        }
        break
      case 'shove': {
        if (materializing(this.ctx.player) || materializing(this.vehicleOf(msg.from))) break
        const push = cleanShove(msg.push)
        if (push) {
          const v = this.ctx.player.body.linvel()
          let oldVel: [number, number, number]
          if (this.velHistCount > 0) {
            const oldIdx = (this.velHistHead - this.velHistCount + VEL_HISTORY) % VEL_HISTORY
            oldVel = [this.velHistX[oldIdx], this.velHistY[oldIdx], this.velHistZ[oldIdx]]
          } else {
            oldVel = [v.x, v.y, v.z]
          }
          this.shoves.add(msg.from, push, this.ctx.game.time, this.remotes.get(msg.from)?.delay ?? 0.1, [v.x, v.y, v.z], oldVel)
        }
        break
      }
      case 'detonated': {
        const [x, y, z] = msg.at
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) break
        const size = this.wrapSize, me = this.ctx.player.body.translation()
        const at = new THREE.Vector3(size > 0 ? nearestImage(x, me.x, size) : x, y, size > 0 ? nearestImage(z, me.z, size) : z)
        this.lasers.detonated(msg.shooter, msg.shot, at, msg.cause)
        break
      }
      case 'hit': {
        const victim = this.vehicleOf(msg.victim)
        this.hitAt.set(msg.victim, this.ctx.game.time)
        this.onStruck(msg.victim, msg.shooter)
        this.lasers.confirmHit(msg.shooter, msg.shot, victim?.object.position)
        this.pesters.confirmHit(msg.shooter, msg.shot)
        // The judging client already played it.
        if (victim && victim !== this.ctx.player && !(isBotId(msg.victim) && this.isHost)) {
          this.ctx.audio?.play('laserHit', victim.object.position)
        }
        break
      }
      case 'game':
        this.onGame(msg)
        break
      case 'reset': {
        longFrames.event('network.reset')
        // Defaults for whatever the server does not know, then the room's values.
        applyRoomWorld(msg.params)
        forgetClouds()
        roomBuild.onReset()
        this.portals?.clearAll()
        this.portalGroundKey = terrainGroundKey()
        this.portalWorldKey = worldIdentity()
        // The room forgot the old world's animal trips with it.
        resetCreatureEvents()
        this.zoneTimer = 0
        this.mapTimer = 0
        this.onGame({ type: 'game', game: msg.game })
        this.event(msg.reason === 'host' ? `${this.nameOf(msg.from)} reset the world to defaults`
          : msg.reason === 'join' ? 'A new player brought their world' : 'The room was idle: world reset to defaults')
        break
      }
      case 'chat':
      case 'chat-refused':
        this.chat.receive(msg)
        break
      case 'ejected':
        this.onEjected(msg)
        break
      case 'bot-traits':
        this.applyBotTraits(msg.bot, msg.traits)
        break
      case 'bot-kind': {
        const clean = cleanBotKind(msg.kind)
        if (clean) this.applyBotKindOverride(msg.bot, clean)
        break
      }
      case 'bot-play': {
        if (this.botPlay) {
          if (msg.state && typeof msg.state === 'object') this.botPlay.set(msg.player, { state: { ...msg.state }, at: performance.now() / 1000 })
          else this.botPlay.delete(msg.player)
        }
        this.onBotPlayState?.(msg.player, msg.state ?? null)
        break
      }
      case 'banishes':
        this.ctx.onBanishes?.(msg.list)
        break
      case 'banish-refused':
        this.ctx.onBanishRefused?.()
        break
      case 'report-result': {
        const list = this.pendingReports.get(msg.id)
        if (list?.length) {
          const entry = list.shift()!
          if (!list.length) this.pendingReports.delete(msg.id)
          clearTimeout(entry.timer)
          entry.resolve({ ok: msg.ok, status: msg.status, ...(msg.wait !== undefined ? { wait: msg.wait } : {}) })
        }
        break
      }
      case 'release':
        // This build is not the release the server runs, so the room holds only players on this
        // build (#836). The update notice says so and offers the reload (ui/updates/UpdateNotice.ts).
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('mira:off-release', { detail: { current: msg.current } }))
        break
      case 'error':
        if (msg.message === 'busy' || msg.message === 'room unavailable') break
        if (msg.message === 'room is full') {
          // The error and ejection messages arrive before close. Deliberately closing here
          // detaches that callback, so use the server's matching protocol code once.
          const maxRetries = this.ctx.meet ? MEET_OVERFLOW_RETRIES : 2
          if (isDefaultRoom(this.ctx.room) && this.overflowRetries < maxRetries) {
            this.roomDecision('move', 'room full', CLOSE_FULL)
            const base = canonicalRoom(this.ctx.room)
            // Overflow rooms always include msg.room (server/room.ts); an omitted room means the base room refused.
            this.refusedRoom = (msg as { room?: string }).room ?? base
            this.assignedRoom = null
            this.clearAssignedSeat(base)
            const delay = this.overflowRetries === 0 ? 150 : 180 + Math.round(Math.random() * 180)
            this.overflowRetries++
            this.conn.reconnectSoon(delay)
            break
          }
          if (this.fallbackMeetExactJoin((msg as { room?: string }).room)) {
            this.roomDecision('move', 'meet room full', CLOSE_FULL)
            break
          }
          this.roomDecision('stop', 'room full', CLOSE_FULL)
          if (exactPublicBase(this.ctx.room)) this.stopExactJoin('This public planet is full. Choose another planet in the galaxy.')
          else this.onRoomFull()
          break
        }
        this.event(`Server: ${msg.message}`)
        if (msg.message.includes('protocol')) reloadForNewProtocol()
        break
    }
  }

  // -------------------------------------------------------------------------------------
  // Player panel: moderation and the player's own sharing (the room enforces every rule)
  // -------------------------------------------------------------------------------------

  /** The room's host id, or 0. */
  get hostId(): number { return this.game.host }
  /** Whether this player may mute for everyone, eject or set traits for `targetId` here, and the rule that decides it. */
  moderation(targetId: number): { ok: boolean; reason: ModerationReason } {
    const me = this.players.get(this.id), target = this.players.get(targetId)
    if (!this.roomKind || !me || !target) return { ok: false, reason: 'unknown' }
    if (target.bot) return botManagement(this.isHost)
    const who = (p: PlayerInfo) => ({ id: p.id, host: p.id === this.game.host, ...(p.role === 'creator' ? { role: 'creator' as const } : {}), ...(p.bot ? { bot: true } : {}), ...(p.id === this.game.builder ? { builder: true } : {}) })
    return canModerate(who(me), who(target), this.roomKind)
  }
  /** Mute for everyone (moderators); the personal "Mute for me" is chat.mute(id). */
  muteForEveryone(id: number, muted: boolean): void { this.send({ type: 'mute', id, muted }) }
  /** Eject a player, kept out of this world for `banish`, or remove a bot. */
  eject(id: number, banish: BanishChoice = 'none'): void { this.send({ type: 'eject', id, banish }) }
  /** True when this room accepts player reports (server advertised `canReport: true`). */
  get canReport(): boolean { return this.connected && this.roomCanReport }
  /** Report another person in this room (#249). Returns immediately when reporting is unavailable. */
  reportPlayer(id: number, reason: ReportReasonId, note?: string): Promise<ReportResult> {
    if (!this.canReport) return Promise.resolve({ ok: false, status: 'unavailable' })
    const trimmed = typeof note === 'string' ? note.trim() : ''
    return new Promise<ReportResult>(resolve => {
      const entry = {
        resolve,
        timer: setTimeout(() => {
          const list = this.pendingReports.get(id)
          if (list) {
            const at = list.indexOf(entry)
            if (at >= 0) list.splice(at, 1)
            if (!list.length) this.pendingReports.delete(id)
          }
          resolve({ ok: false, status: 'failed' })
        }, 15_000),
      }
      const list = this.pendingReports.get(id) ?? []
      list.push(entry)
      this.pendingReports.set(id, list)
      this.send({ type: 'report', id, reason, ...(trimmed ? { note: trimmed } : {}) })
    })
  }
  private clearPendingReports(status: ReportStatus): void {
    if (!this.pendingReports) return
    for (const list of this.pendingReports.values()) {
      for (const entry of list) {
        clearTimeout(entry.timer)
        entry.resolve({ ok: false, status })
      }
    }
    this.pendingReports.clear()
  }
  /** Set traits (0..1) or drop overrides (null: back to the bot's nature, PlayerInfo.nature). */
  setBotTraits(bot: number, traits: BotTraitsPatch): void { this.send({ type: 'bot-traits', bot, traits }) }
  /** Host only: switch a bot's vehicle kind in place and replicate to the room. */
  setBotKind(bot: number, rawKind: string): boolean {
    if (!this.moderation(bot).ok || !isBotId(bot)) return false
    const kind = cleanBotKind(rawKind)
    if (!kind) return false
    const swapped = this.bots?.setBotKind?.(bot - BOT_ID_BASE, kind) ?? false
    if (!swapped && this.bots?.setBotKind) return false
    this.botKindOverrides.set(bot, kind)
    this.botKinds.set(bot, kind)
    const info = this.players.get(bot)
    if (info && info.kind !== kind) { info.kind = kind; this.uiDirty = true }
    if (this.connected) this.send({ type: 'bot-kind', bot, kind })
    return true
  }
  requestBanishes(): void { this.send({ type: 'banishes' }) }
  unbanish(ref: string): void { this.send({ type: 'unbanish', ref }) }
  /** Show my region and country to others, or not: kept on this device and told to the room. */
  setShareLocation(on: boolean): void {
    try { localStore()?.setItem(SHARE_LOCATION_KEY, on ? '1' : '0') } catch { /* kept for this visit only */ }
    if (this.connected) {
      this.unsentShareLocation = null
      this.send({ type: 'profile', shareLocation: on })
    } else if (this.everWelcomed || this.helloSent) {
      this.unsentShareLocation = on
    }
  }
  get shareLocation(): boolean { return shareLocationPreference() }

  /** One bot's overrides: kept for display, and applied to its mind where this client simulates it. */
  private applyBotTraits(bot: number, traits: BotTraits): void {
    this.botTraits.set(bot, traits)
    const info = this.players.get(bot)
    if (info && (info.nature || Object.keys(traits).length)) {
      info.traits = { ...info.nature, ...traits }
      this.uiDirty = true
    }
    if (this.isHost) this.bots?.setBotTraits?.(bot - BOT_ID_BASE, traits)
  }
  /** One bot's vehicle override: kept across hosts and applied immediately when simulating. */
  private applyBotKindOverride(bot: number, kind: BotVehicleKind): void {
    this.botKindOverrides.set(bot, kind)
    const info = this.players.get(bot)
    if (info && info.kind !== kind) { info.kind = kind; this.uiDirty = true }
    if (this.isHost) {
      this.bots?.applyBotKindOverride?.(bot - BOT_ID_BASE, kind)
      this.botKinds.set(bot, kind)
    }
  }
  /** Apply the room's stored bot overrides once this client holds host authority. */
  private applyHostBotOverrides(): void {
    if (!this.isHost) return
    this.bots?.clearBotOverrides?.()
    for (const [id, traits] of this.botTraits) this.bots?.setBotTraits?.(id - BOT_ID_BASE, traits)
    for (const [id, kind] of this.botKindOverrides) {
      this.bots?.applyBotKindOverride?.(id - BOT_ID_BASE, kind)
      this.botKinds.set(id, kind)
    }
  }
  /** Ejected, or turned away as banished: no reconnecting, and the UI takes it from here. */
  private onEjected(msg: Extract<ServerMessage, { type: 'ejected' }>): void {
    this.roomDecision('stop', msg.banish === 'none' ? 'ejected' : 'banished', CLOSE_EJECTED)
    const by = msg.by ? this.displayName(msg.by) : 'the host'
    this.stopExactJoin(msg.banish === 'none' ? 'You were ejected from this world. You may rejoin when you like.' : 'You were ejected from this world.')
    this.ctx.onEjected?.({ by, banish: msg.banish, seconds: msg.seconds })
  }

  private onGame(msg: Extract<ServerMessage, { type: 'game' }>): void {
    const before = this.game
    if (msg.game.host !== before.host) this.hostTerm++
    this.game = normalizeGame(msg.game)
    msg.game = this.game
    if (msg.game.host !== before.host) this.updateBotRole()
    for (const [id, score] of Object.entries(msg.game.scores)) {
      const p = this.players.get(Number(id))
      if (p) p.score = score
    }
    const a = msg.actor ? this.nameOf(msg.actor) : ''
    const b = msg.target ? this.nameOf(msg.target) : ''
    const is = (name: string) => (name === 'You' ? 'are' : 'is'), was = (name: string) => (name === 'You' ? 'were' : 'was')
    switch (msg.event) {
      case 'ram': this.event(`${a} rammed ${b} and ${is(a)} it`); break
      case 'laser': this.event(`${a} tagged ${b} with a beam and ${is(a)} it`); break
      case 'score': this.event(`${a} tagged ${b}`); break
      case 'default': if (msg.actor !== this.id) this.event(`${a} is it`); break
      case 'leave': if (msg.game.it && msg.game.it !== this.id) this.event(`${this.nameOf(msg.game.it)} is it`); break
      case 'lock': this.event(msg.game.locked ? 'Host locked shared sliders' : 'Host unlocked shared sliders'); break
      case 'host': {
        // Who had it and why (newer rooms say), once per change: a clear line for everyone.
        const from = msg.from ? this.departed.get(msg.from) ?? this.nameOf(msg.from) : ''
        // The leave and eject lines have already said what happened, and the UI's own notice tells
        // the new host (onHostChange): only an away host needs a line of its own here.
        if (msg.actor !== this.id) this.event(`${a} is now the host.`)
        else if (msg.reason === 'away') this.event(`${from} is away.`)
        else if (!msg.reason) this.event('You are now the host of this world.')
        try { this.ctx.onHostChange?.(msg.actor ?? 0, msg.from, msg.reason) } catch (error) { console.error('Mira: the host change hook failed', error) }
        // The room's bot overrides outlast the host: the new host's bots take them on.
        if (msg.actor === this.id) this.applyHostBotOverrides()
        break
      }
      case 'mute': this.event(msg.muted ? `${b} ${was(b)} muted for everyone` : `${b} can be heard again`); break
      case 'eject':
        this.event(`${b} ${was(b)} ejected from this world`)
        if (msg.target !== undefined && isBotId(msg.target)) {
          // Shift every client's stored overrides in lockstep with host and room (#976).
          shiftBotOverrides(this.botTraits, msg.target)
          shiftBotOverrides(this.botKindOverrides, msg.target)
          this.uiDirty = true
          // The host's simulation drops that very bot (the room has already lowered the count).
          if (this.isHost) {
            this.bots?.ejectBot?.(msg.target - BOT_ID_BASE)
            // Evict shifted surviving slots from botKinds so sendBots() re-announces their true
            // kind and nature even if the new occupant has the same vehicle kind; keep the vacated
            // top slot so sendBots() emits bot-leave for it.
            const kept = this.bots?.vehicles?.length
            if (typeof kept === 'number') {
              for (const id of [...this.botKinds.keys()]) {
                if (id >= msg.target && id < BOT_ID_BASE + kept) this.botKinds.delete(id)
              }
            }
          }
        }
        break
      case 'mode': this.event(msg.game.mode === MODE_KOTH ? 'King of the Hill: get to the rim and hold it' : msg.game.mode === MODE_TAG ? 'Tag: ram or beam whoever is it' : 'Explore: no game running'); break
      case 'capture': this.event(`${a} ${msg.actor === this.id ? 'hold' : 'holds'} the hill`); break
      case 'contest': this.event('The hill is contested'); break
      // Our own vehicle in the lava already has its calm local line (LocalRescue.onStuck and the
      // status line, both from our own physics, never waiting on the room): no second, scarier one.
      case 'stuck': if (msg.actor !== this.id) this.event(`${a} is in the lava: off the hill`); break
      case 'dunk': this.event(`${a} dunked ${b}: +${kothKnockBonus.value}`); break
      case 'win':
        this.event(`${a} ${msg.actor === this.id ? 'win' : 'wins'} the hill!`)
        this.ctx.audio?.play('materialize', this.vehicleOf(msg.actor ?? 0)?.object.position)
        break
      case 'reset': this.event('New round'); break
    }
    if (before.it !== msg.game.it && msg.game.it === this.id) this.event('You are it')
  }

  private onParamChange(id: string, value: ParamValue, source: string): void {
    if (id === 'voice.on') this.voice?.update(this.raceBridge.driving)
    if (source === 'remote') return
    // "Bots may play with me" is personal: it goes to the room as part of who we are.
    if (id === playWithMe.def.id) { if (this.connected) this.send({ type: 'profile', play: value !== false }); return }
    const p = params.get(id)
    if (!p || p.def.scope !== 'world') return
    // A local reset can resolve to concrete seconds inside the clock listener.
    if (id === 'sun.dayLength') value = p.value
    // Before hello carries our world; once hello is in flight or a welcome has arrived, a change
    // made while disconnected or awaiting welcome waits in unsentWorld so we apply it if host.
    if (!this.connected) { if (this.everWelcomed || this.helloSent) this.unsentWorld.set(id, value); return }
    // Presets are local actions too, so they sync like slider moves. A whole world pasted or
    // reset in one tick leaves as one message, which the room takes whole (#967).
    this.paramOutbox.push(id, value as ParamWireValue)
  }

  /** What the browser saw when the last socket died, sent once with the next hello. */
  private dropReport: DropReport | null = null
  private hiddenAt = -Infinity
  private frozenAt = -Infinity
  /** [time, gap] ring buffer of the last five seconds of frames, for the drop report. */
  private readonly frameGapTime = new Float64Array(FRAME_GAP_CAP)
  private readonly frameGapMs = new Float64Array(FRAME_GAP_CAP)
  private frameGapHead = 0
  private frameGapCount = 0

  private recordFrameGap(at: number, gap: number): void {
    const tail = (this.frameGapHead + this.frameGapCount) % FRAME_GAP_CAP
    this.frameGapTime[tail] = at
    this.frameGapMs[tail] = gap
    if (this.frameGapCount < FRAME_GAP_CAP) this.frameGapCount++
    else this.frameGapHead = (this.frameGapHead + 1) % FRAME_GAP_CAP
    const cutoff = at - 5000
    while (this.frameGapCount > 0 && this.frameGapTime[this.frameGapHead] < cutoff) {
      this.frameGapHead = (this.frameGapHead + 1) % FRAME_GAP_CAP
      this.frameGapCount--
    }
  }

  private maxFrameGap(): number {
    let best = 0
    for (let i = 0; i < this.frameGapCount; i++) {
      const g = this.frameGapMs[(this.frameGapHead + i) % FRAME_GAP_CAP]
      if (g > best) best = g
    }
    return best
  }

  /** Builds the drop report from the connection's record of the close that just happened. */
  private noteDrop(): void {
    const c = this.conn.closes.at(-1)
    if (!c) return
    const now = performance.now(), ago = (t: number) => Number.isFinite(t) ? Math.round(now - t) : -1
    this.dropReport = {
      code: c.code, reason: c.reason, clean: c.clean, wasOpen: c.wasOpen, openMs: c.openMs, rxMs: c.rxMs, txMs: c.txMs,
      vis: document.hidden ? 'hidden' : 'visible', hiddenMs: ago(this.hiddenAt), frozenMs: ago(this.frozenAt),
      online: navigator.onLine !== false, frameMs: Math.round(this.maxFrameGap()),
    }
  }

  /** True from losing the socket as host, while retrying, until the next welcome. */
  private hostThroughDrop = false
  /** The room a dropped connection was in, and whether it had us down as who started its world (hello.startedWorld). */
  private droppedFrom: { room: string; started: boolean } | null = null
  private disconnectedAt = 0

  private onDisconnect(retrying = true): void {
    // A dropped connection that is retrying keeps the room's build on show; the next welcome renews it.
    if (!retrying) { roomBuild.onClose(); this.droppedFrom = null }
    else if (this.welcomed) this.droppedFrom = this.game.builder === undefined ? null : { room: this.ctx.room, started: this.game.builder === this.id }
    this.leaveVoiceRoom()
    if (retrying) this.chat?.connectionLost(); else this.chat?.clearPendingEcho()
    // What was looked for was for that room: the next welcome places them.
    this.looking = undefined
    this.pendingPadStack = null
    this.arrivalPlacedPad = null
    if (this.welcomed && retrying) { this.sessionDrops++; this.disconnectedAt = Date.now() }
    if (!retrying) this.disconnectedAt = 0
    this.hostThroughDrop = retrying && this.wasHost
    if (retrying) { try { this.noteDrop() } catch { /* diagnostics only */ } }
    // A reconnect is a new connection: our bots' kinds are announced to the room afresh.
    this.botKinds.clear()
    this.shoves?.clear()
    this.botRams?.reset()
    this.struck?.clear()
    this.botShotAt?.clear()
    this.remoteTints?.clear()
    this.helloSent = false
    // The room drops our cord and carry when it loses us; drop everything here too, since a
    // reconnect may land in a world that has changed meanwhile. The connection's own state
    // goes first, and each cleanup step runs even if an earlier one throws (a renderer that
    // had lost its GPU once threw from disposing a remote vehicle); the first error is thrown
    // on afterwards, for the Connection to report. Reconnecting never waits on any of this.
    this.welcomed = false
    this.roomCanReport = false
    this.clearPendingReports('failed')
    this.clock.reset()
    this.pingsSent = 0
    this.lastPingAt = -Infinity
    let failed = false
    let first: unknown
    const step = (fn: () => void) => {
      try { fn() } catch (error) { if (!failed) { failed = true; first = error } }
    }
    step(() => this.resetGear())
    step(() => this.raceBridge.disconnect())
    for (const id of [...this.remotes.keys()]) step(() => this.removeRemote(id))
    step(() => this.finishRemoteDepartures())
    if (retrying) step(() => this.event('Disconnected, reconnecting'))
    if (failed) throw first
  }

  /**
   * After a welcome: the world settings changed while we were away are set again, and so sent,
   * if we are the host. Anyone else's changes were never the room's to take and are dropped.
   */
  private resendUnsent(): void {
    if (!this.unsentWorld.size) return
    const pending = [...this.unsentWorld]
    this.unsentWorld.clear()
    if (this.game.host !== this.id) return
    for (const [id, value] of pending) params.set(id, value)
  }

  /**
   * After a welcome (held rejoin or a change made while hello was in flight): announce any local
   * vehicle, colour, trim, skin, name, play-with-me or location-sharing state that differs from what
   * the room holds for us (#949).
   */
  private resendProfile(): void {
    const self = this.players.get(this.id)
    let pendingName = this.unsentName
    try {
      // The lobby seeds setName before hello. A stale startup name is not a rename.
      if (!pendingName && sessionStorage.getItem(this.pendingRenameKey) === chosenName) pendingName = chosenName
    } catch { /* Session storage is optional. */ }
    this.rememberRename(null)
    const pendingShare = this.unsentShareLocation
    this.unsentShareLocation = null
    const vehicleDiffers = self !== undefined && (
      self.kind !== this.kind
      || (self.vcfg ?? 0) !== this.vcfg
      || self.colors[0] !== this.colors[0]
      || self.colors[1] !== this.colors[1]
      || (self.trim ?? DEFAULT_TRIM) !== this.trim
      || (self.skin ?? DEFAULT_SKIN) !== this.skin
    )
    const name = pendingName && pendingName !== self?.name ? pendingName : undefined
    const playDiffers = self !== undefined && (self.play !== false) !== playWithMe.value
    if (!vehicleDiffers && name === undefined && !playDiffers && pendingShare === null) return
    this.send({
      type: 'profile',
      ...(vehicleDiffers ? this.vehicleProfile() : {}),
      ...(name !== undefined ? { name } : {}),
      ...(playDiffers ? { play: playWithMe.value } : {}),
      ...(pendingShare !== null ? { shareLocation: pendingShare } : {}),
    })
  }

  /**
   * After a welcome in King of the Hill: reconcile the local lava rescue state with the room's
   * `koth.out` record so a player who crawled free during a dropout counts on the hill again
   * right away, and one who sank into lava while disconnected does not (#950).
   */
  private syncRescueAfterWelcome(): void {
    if (this.game.mode !== MODE_KOTH) return
    if (this.seat.rescue.stuck) {
      if (this.ctx.terrain.ready !== false) this.send({ type: 'stuck', held: true })
    } else if (this.game.koth.out[this.id]) {
      this.send({ type: 'freed' })
    }
  }

  /** Our place continued on another connection: stop here, as for a full room, and say so. */
  private onReplaced(): void {
    this.roomDecision('stop', 'replaced', CLOSE_REPLACED)
    this.conn.close()
    try { this.onDisconnect(false) } finally { this.stoppedHere('This game continued in another tab.') }
  }

  /**
   * Stopped on purpose (replaced, or the room is full): local play with bots, and the reason
   * shown. Runs even when the disconnect cleanup threw, so the player is always told.
   */
  private stoppedHere(status: string): void {
    this.players.clear()
    this.localAfterFull = true
    this.localOffline = false
    this.joinStatus = status
    this.updateBotRole()
    this.syncBotPlayerCount()
    this.uiDirty = true
    this.ctx.onJoinStatus?.(this.joinStatus)
  }

  /** A full room is a refusal, not a transient transport failure. */
  private onRoomFull(): void {
    this.conn.close()
    try { this.onDisconnect(false) } finally { this.stoppedHere(ROOM_FULL_STATUS) }
  }

  private stopExactJoin(status: string): void {
    this.roomRecovery?.abort()
    this.roomRecovery = undefined
    this.conn.close()
    this.assignedRoom = null
    try { this.onDisconnect(false) } finally { this.stoppedHere(status) }
  }

  private nameOf(id: number): string {
    return id === this.id ? 'You' : this.displayName(id)
  }

  /**
   * A player's chosen name; a bot's is one given name from (world seed, bot id), the same on
   * every client, whether or not the bot is in the roster right now (a toast or chat line about
   * a bot that has just left still names it). "Player N" is only for a person with no name.
   */
  displayName(id: number): string {
    if (isBotId(id) && this.ctx.names) {
      try { return this.botNamesNow().get(id) ?? this.botName(id, this.botNamesTaken) } catch { /* Fall back to the server's name. */ }
    }
    return this.players.get(id)?.name ?? `Player ${id}`
  }

  /** A bot's hidden role ("Dust Clerk"), the character its banter speaks in; '' when unknown. */
  botRole(id: number): string {
    try { return isBotId(id) ? this.ctx.botRole?.(`${worldSeed.value}:${id}`) ?? '' : '' } catch { return '' }
  }

  /**
   * One bot's name through the one injected namer (ctx.names): its own given name, or, if that
   * is in `taken` (lower case), deterministic rerolls from the same seed. The same rule as
   * uniqueBotName in src/ui/data/names.ts, which the host's offline bots use.
   */
  private botName(id: number, taken: ReadonlySet<string>): string {
    const seed = `${worldSeed.value}:${id}`
    let name = this.ctx.names!(seed, 'bot')
    for (let k = 1; taken.has(name.toLowerCase()) && k < 64; k++) name = this.ctx.names!(`${seed}~${k}`, 'player')
    return name
  }

  /**
   * The names of the bots present, resolved together: lowest id first, each avoiding the
   * people and the bots before it, so a room never shows two of one name. Rebuilt only when
   * the seed, the namer or the roster's names change.
   */
  private botNamesNow(): ReadonlyMap<number, string> {
    // What the key below is made of, checked without making it: the roster's ids and names (in
    // the map's order, against the list seen last time), the bots simulated here, the seed and
    // the namer. The key is a few arrays, a sort and a join; the names are asked for every frame
    // (the name tags, the rescue's clumsy bot), and nearly always nothing has changed.
    const bots = this.bots?.vehicles, botCount = bots?.length ?? 0
    const seen = this.rosterSeen ??= []
    this.rosterSame = true; this.rosterAt = 0
    this.players.forEach(this.checkRoster ??= (p: PlayerInfo): void => {
      const list = this.rosterSeen!, at = this.rosterAt
      if (list[at] !== p.id || list[at + 1] !== p.name) this.rosterSame = false
      this.rosterAt = at + 2
    })
    if (this.rosterSame && this.rosterAt === seen.length && this.botNamesBots === bots && this.botNamesBotCount === botCount
      && this.botNamesSeed === worldSeed.value && this.botNamer === this.ctx.names) return this.botNames
    this.botNamesBots = bots; this.botNamesBotCount = botCount; this.botNamesSeed = worldSeed.value
    seen.length = 0
    for (const p of this.players.values()) seen.push(p.id, p.name)
    const ids: number[] = [], people: string[] = []
    for (const p of this.players.values()) if (isBotId(p.id)) ids.push(p.id); else people.push(p.name.toLowerCase())
    // Bots this client simulates may not be in the roster yet.
    for (let i = 0; i < (this.bots?.vehicles.length ?? 0); i++) if (!ids.includes(BOT_ID_BASE + i)) ids.push(BOT_ID_BASE + i)
    ids.sort((a, b) => a - b)
    const key = `${worldSeed.value}|${people.sort().join('\u0000')}|${ids.join(',')}`
    if (key === this.botNamesKey && this.botNamer === this.ctx.names) return this.botNames
    this.botNamesKey = key; this.botNamer = this.ctx.names
    this.botNames.clear()
    const taken = new Set(people)
    for (const id of ids) { const name = this.botName(id, taken); this.botNames.set(id, name); taken.add(name.toLowerCase()) }
    this.botNamesTaken = taken
    return this.botNames
  }

  /** Every name in the room now, lower case: a bot not present avoids these. */
  private botNamesTaken: ReadonlySet<string> = new Set()
  private readonly botNames = new Map<number, string>()
  private botNamesKey = ''
  /** The roster as botNamesNow last built from it: id, name, id, name... Made on first use. */
  private rosterSeen?: unknown[]
  private rosterSame = true
  private rosterAt = 0
  private checkRoster?: (p: PlayerInfo) => void
  private botNamesBots: unknown = undefined
  private botNamesBotCount = -1
  private botNamesSeed: unknown = undefined
  private botNamer: unknown = undefined

  private lastMatchKey = ''

  /** Tell the shell's match display, only when something it shows changed. */
  private pushMatch(): void {
    const set = this.ctx.setMatchState
    if (!set) return
    // In Explore there is no match to show: the shell hides its match display on null.
    const state = this.connected && this.game.mode !== MODE_EXPLORE ? this.matchState() : null
    const key = JSON.stringify(state)
    if (key === this.lastMatchKey) return
    this.lastMatchKey = key
    set(state)
  }

  private matchState(): MatchState {
    const g = this.game
    const koth = g.mode === MODE_KOTH
    const lead = koth ? g.koth.holder : g.it
    const scores = [...this.players.values()]
      .map((p) => ({ name: this.displayName(p.id), score: g.scores[p.id] ?? 0, ...(p.id === this.id ? { you: true } : {}) }))
      .sort((a, b) => b.score - a.score)
    const winner = koth && g.koth.resetAt && g.koth.winner ? g.koth.winner : 0
    const extra: Partial<MatchState> = winner
      ? {
          winnerColor: this.players.get(winner)?.colors[0] ?? DEFAULT_COLORS[0],
          // Whole seconds, so the change-only push updates it once a second.
          nextRoundIn: Math.max(0, Math.ceil(g.koth.resetAt - this.clock.now())),
        }
      : {}
    return {
      ...extra,
      mode: koth ? 'koth' : 'tag',
      holderName: lead ? this.displayName(lead) : null,
      holderIsYou: lead !== 0 && lead === this.id,
      contested: koth && g.koth.contested,
      scores,
      target: koth ? kothTargetScore.value : 0,
      winner: koth && g.koth.resetAt && g.koth.winner ? this.displayName(g.koth.winner) : null,
    }
  }

  private event(text: string): void {
    this.uiDirty = true
    this.events.push({ at: performance.now(), text })
    if (this.events.length > 20) this.events.shift()
  }

  private modeLines(): string[] {
    const g = this.game
    if (g.mode === MODE_EXPLORE) return ['mode: Explore']
    if (g.mode !== MODE_KOTH) return ['mode: Tag   ram or beam whoever is it']
    const k = g.koth
    const target = kothTargetScore.value
    const lines = [`mode: King of the Hill   first to ${target}`]
    const now = this.clock.now()
    if (k.resetAt) {
      lines.push(`${this.nameOf(k.winner).toUpperCase()} ${k.winner === this.id ? 'WIN' : 'WINS'}!   next round in ${Math.max(0, Math.ceil(k.resetAt - now))} s`)
    } else if (!k.zone) {
      lines.push('hill: waiting for the host to place it')
    } else if (k.contested) {
      lines.push('hill: CONTESTED')
    } else if (k.holder) {
      const left = Math.max(0, target - (g.scores[k.holder] ?? 0))
      lines.push(`hill: held by ${k.holder === this.id ? 'you' : this.nameOf(k.holder)}   ${left} s to win`)
    } else {
      lines.push('hill: free')
    }
    if (this.rescue.stuck) lines.push('in the lava: off the hill until you drive free')
    return lines
  }

  private status(): string[] {
    const lines: string[] = []
    if (this.joinStatus) lines.push(this.joinStatus)
    if (!this.connected) {
      if (!this.localAfterFull) {
        if (this.conn.waitingForOnline) {
          lines.push(`net: offline · solo with bots (${roomLabel(this.ctx.room)})`)
        } else {
          const wait = Math.max(0, Math.ceil((this.conn.retryAt - performance.now()) / 1000))
          lines.push(this.conn.state === 'connecting' ? `net: connecting to ${roomLabel(this.ctx.room)}` : `net: offline, retry in ${wait}s (${roomLabel(this.ctx.room)})`)
        }
      }
    } else {
      // A parked (hidden tab) player is held still, so its delay is not one anybody sees.
      const delays = [...this.remotes.values()].filter((r) => !r.paused).map((r) => r.delay)
      const delay = delays.length ? `${Math.round(Math.max(...delays) * 1000)} ms` : 'none'
      lines.push(`net: ${roomLabel(this.ctx.room)}   ping ${Math.round(this.clock.rtt * 1000)} ms   delay ${delay}`)
      const host = this.game.host === this.id ? 'you' : this.nameOf(this.game.host)
      lines.push(`host: ${host}   shared sliders ${this.game.locked ? 'LOCKED (host only)' : 'open to all'}`)
      lines.push(...this.modeLines())
      const list = [...this.players.values()].sort((a, b) => Number(Boolean(a.bot)) - Number(Boolean(b.bot)) || a.slot - b.slot || a.id - b.id)
      for (const p of list) {
        const r = this.remotes.get(p.id)
        const flags = [
          this.game.mode === MODE_TAG && p.id === this.game.it ? '[IT]' : '',
          p.id === this.id ? '(you)' : '',
          p.id === this.game.host ? '(host)' : '',
          this.game.mode === MODE_KOTH && this.game.koth.out[p.id] ? '(stuck)' : '',
          this.game.mode === MODE_KOTH && this.game.koth.holder === p.id ? '[KING]' : '',
          r?.paused ? '(paused)' : r && !r.responding ? '(not responding)' : '',
        ].filter(Boolean).join(' ')
        const lead = this.game.mode === MODE_KOTH ? this.game.koth.holder === p.id : p.id === this.game.it
        lines.push(`${lead ? '>' : ' '} ${this.displayName(p.id).padEnd(14)} ${String(this.game.scores[p.id] ?? 0).padStart(3)}  ${flags}`)
      }
    }
    const now = performance.now()
    for (const e of this.events.slice(-3)) if (now - e.at < 5000) lines.push(e.text)
    return lines
  }
}

/** The bot manager's colours (BotManager.spawn), so a replica looks like the host's bot. */
export function botColors(index: number): [string, string] {
  return [`hsl(${(index * 137.508 + 15) % 360}, 85%, 55%)`, '#ffffff']
}

/**
 * The server speaks another protocol version. Usually this tab holds a stale bundle and the
 * server was updated: reload once to fetch the new client. A session flag stops a loop when
 * the server is the stale one.
 */
function reloadForNewProtocol(): void {
  const key = 'mira.protocolReload'
  try {
    if (sessionStorage.getItem(key) === String(PROTOCOL_VERSION)) return
    sessionStorage.setItem(key, String(PROTOCOL_VERSION))
  } catch {
    return
  }
  try {
    const url = new URL(location.href)
    if (url.searchParams.has('v')) {
      url.searchParams.delete('v')
      location.replace(url.href)
      return
    }
  } catch { /* fall back to reload */ }
  location.reload()
}

/** Fill fields an older room server does not send, so a mismatch degrades instead of throwing. */
function normalizeGame(g: Partial<GameState>): GameState {
  return {
    it: g.it ?? 0, scores: g.scores ?? {}, host: g.host ?? 0, ...(typeof g.builder === 'number' ? { builder: g.builder } : {}), locked: Boolean(g.locked), mode: g.mode ?? MODE_EXPLORE,
    koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {}, ...g.koth },
  }
}

/** Name chosen on the start screen, when there is one. */
let preferredName = ''
/** Name chosen in play (the Me card); wins over the start screen and ?name=. */
let chosenName = ''

/**
 * This tab's secret for one room: in a room with `game.rejoin` on, saying hello again with it
 * after a dropout carries on as the same player. Kept for the tab's lifetime (so a reload
 * rejoins too) and never shown or sent to other players. Each tab has its own.
 */
/** Random for this page load, sent with the secret: this page's own reconnect is told apart from a duplicated tab. */
const PAGE_LOAD = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')

function rejoinSecret(room: string): string | undefined {
  const key = `mira.rejoin.${room}`
  try {
    let secret = sessionStorage.getItem(key)
    if (!secret) {
      const bytes = crypto.getRandomValues(new Uint8Array(16))
      secret = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
      sessionStorage.setItem(key, secret)
    }
    return secret
  } catch {
    // No session storage (private mode, an embedded frame): this tab simply cannot rejoin.
    return undefined
  }
}

function playerName(): string {
  // An explicit ?name= wins, so links and automated checks can name players.
  if (chosenName) return chosenName
  const q = new URLSearchParams(location.search).get('name')
  if (q) return q.slice(0, 24)
  if (preferredName) return preferredName.slice(0, 24)
  const key = 'mira.name'
  let name = ''
  try {
    name = sessionStorage.getItem(key) ?? ''
    if (!name) {
      name = `Martian ${Math.floor(100 + Math.random() * 900)}`
      sessionStorage.setItem(key, name)
    }
  } catch {
    name = `Martian ${Math.floor(100 + Math.random() * 900)}`
  }
  return name
}

/** The running client, for UI code (a lock button, a colour picker) and automated checks. */
export let net: NetClient | null = null

export function loadSavedPublicSeat(room: string): string | null {
  if (!isDefaultRoom(room)) return null
  const base = canonicalRoom(room)
  try {
    const saved = sessionStorage.getItem(`mira.publicSeat.${base}`)
    return saved && (saved === base || saved.startsWith(`${base}#`)) ? saved : null
  } catch {
    return null
  }
}

/** The next entry to this public room asks for no planet of its own: the server seats it as a newcomer. */
export function forgetPublicSeat(room: string): void {
  try { sessionStorage.removeItem(`mira.publicSeat.${canonicalRoom(room)}`) } catch { /* sessionStorage optional */ }
}

/** Build the room WebSocket URL shared by NetClient.wsUrl() and preconnectRoom() (#151). */
export function roomWsUrl(room: string, assignedRoom: string | null = loadSavedPublicSeat(room), refusedRoom: string | null = null, meet = false): string {
  if (!isDefaultRoom(room)) return serverUrl(room)
  const base = canonicalRoom(room)
  const extra: Record<string, string> = { assign: '1' }
  if (meet) extra.meet = '1'
  if (assignedRoom && assignedRoom !== refusedRoom && (assignedRoom === base || assignedRoom.startsWith(`${base}#`))) {
    extra.prefer = assignedRoom
  }
  if (refusedRoom) extra.full = refusedRoom
  return serverUrl(base, extra)
}

/** Start the room WebSocket handshake early after Play is clicked, overlapping the galaxy dive (#151). */
export function preconnectRoom(room: string, meet = false, preferred?: string | null): boolean {
  return preconnectRoomSocket(roomWsUrl(room, preferred, null, meet))
}

export { closePreconnectedSocket }

export function startNetworking(ctx: NetContext): NetClient {
  preferredName = ctx.name?.trim() ?? ''
  net = new NetClient(ctx)
  net.start()
  const w = window as unknown as { miraNet?: NetClient }
  w.miraNet = net
  return net
}

/** Local-only hold signal. It is not on the wire, so the server cannot veto a remote ram. */
function materializing(vehicle: Vehicle | undefined): boolean {
  return vehicle?.object.userData.materializing === true
}

/** The player's own choice to show their region and country (default yes), kept on this device. */
const SHARE_LOCATION_KEY = 'mira.shareLocation'
function shareLocationPreference(): boolean {
  try { return localStore()?.getItem(SHARE_LOCATION_KEY) !== '0' } catch { return true }
}
/** A model only where the browser volunteers one (Android), asked for once at load; display only. */
const DEVICE_MODEL: { value?: string } = {}
if (typeof navigator !== 'undefined') void deviceModel().then(m => { DEVICE_MODEL.value = m }, () => {})
