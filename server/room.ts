/**
 * A multiplayer room, independent of any transport. The Node dev server and the Cloudflare
 * Durable Object both wrap this class; tests drive it with fake peers.
 *
 * What the room owns: who is here, the shared parameter values, who is "it" and the scores.
 * What it trusts a client for: only that client's own vehicle state. Everything else a
 * client says (parameter changes, shots, hits, rams) is validated against what the room
 * already knows before it changes shared state.
 */
import {
  BUILD_EDIT_CHARS, BUILD_EDIT_DROPS, BUILD_EDIT_RATE, BUILD_HALVES, BUILD_SENDS_PER_10S, BUILDER_PARAMS, BuildAssembler, MAX_BUILD_AUTHORS,
  buildClearance, buildEveryone, buildGuestBrush, buildGuestShare, buildParts, cleanBuildKey, isBuildHalf, type BuildHalf, type BuildRefusal,
} from '../shared/buildState'
import { BUILDER_KEY, BuildBook, type EditDone } from './buildBook'
import { PUBLIC_EMPTY_MS, publicRoomAddress, publicRoomClock, type CreatedPublicWorld, type PublicRoomClock } from '../shared/publicRooms'
import { foldPublicSearch, PUBLIC_SEARCH_LIMIT, publicPlayerQuery } from '../shared/publicSearch'
import {
  type Common, type EventName, type Extra, type Geo, type SessionRecord, cleanDevice, cleanFacts, cleanSession, commonOf, endRows,
  moderationRoomKind, NO_GEO, roomKind, sessionKind, sessionPaused, sessionSnapshot, startSession,
} from './analytics'
import { playerSearchHints } from './publicSearch'
import { recipeIdForLook } from '../shared/recipes'
import { ALPINE_SIERRA_SETTINGS } from '../shared/alpineSierra'
import { canonicalNameSeed, canonicalSeed, publicRecipeOf, randomPublicPlanet } from '../shared/publicWorldIdentity'
import { planetById, recipeKeys, type PlanetRecipe } from '../src/world/planetRecipes'
import { botManagement, canModerate, type Moderator, type RoomKind } from '../shared/moderation'
import { cleanDeviceLabel, cleanDeviceModel } from '../shared/device'
import { BANISH_MS, BanishList, isBanishChoice, type Banish } from './banish'
import { weatherShared } from '../shared/previewParams'
import { CLOUD_RECORD_MS, CLOUD_SLIDERS, type CloudLaw, type CloudRecord, cleanCloudRecord, nextCloudRecord, sameCloudLaw, windBaseHeading } from '../shared/cloudMotion'
import '../shared/mapParams'
import '../shared/omegaParams'
import '../shared/launchParams'
import '../shared/whaleSharkParams'
import '../shared/livingArrivalParams'
import '../shared/obsidianFloraParams'
import '../shared/seaLeadParams'
import '../shared/seaFloeParams'
import { ARCH_CLOCKS_GAP_MS, BIN_FLOE_STATE, FLOE_BYTES, FLOE_CLAIM_MS, FLOE_CLOCK_OFF_MS, FLOE_STATES_PER_PLAYER, FLOE_STATES_PER_SECOND, decodeFloe, encodeFloe } from '../shared/protocol'
import '../shared/skyFloorParams'
import '../src/vehicles/cyber/params'
import '../src/vehicles/effects/materializeHoldParam'
import '../src/vehicles/rey/params'
// World arch (#993): the room validates `world.arch` from this declaration.
import { archDestinations, worldArch } from '../src/world/arch/params'
import { archDestinationRoom, archGroupRecipe } from '../src/world/arch/archCrossing'
import '../src/world/chime/params'
import type { Channel } from '../shared/channel'
import { defaultForChannel, type ParamDef, params as registry, sanitize, worldGravity } from '../shared/params'
import {
  BOT_TRAITS, CLOSE_EJECTED, type BanishChoice, type BotPlayState, type BotTraits,
  type ClientMessage,
  type GameState,
  type ParamWireValue,
  type PlayerInfo,
  type PortalEntryWire,
  type PortalWire,
  type ServerMessage,
  type ShotInfo,
  type CordWire,
  type YoinkWire,
  type RaceState, type RaceUpdate,
  RACE_COUNTDOWN_MS, RACE_RUNNING_MS, RACE_RESULT_MS, RACE_COOLDOWN_MS,
  type TagEvent,
  BOT_ID_BASE,
  DEFAULT_COLORS,
  type HillZone,
  type KothState,
  MODE_EXPLORE,
  MODE_KOTH,
  MODE_TAG,
  MAX_NAME_LENGTH,
  RENAME_INTERVAL_MS,
  CLOSE_BUSY, CLOSE_FULL, CLOSE_ROOM_UNAVAILABLE, MAX_PLAYER_ID, MAX_ROOM_PLAYERS, MAX_EXTRA_ROOM_PARAMS, MAX_JSON_BYTES,
  PROTOCOL_VERSION,
  STATE_BYTES,
  type WireState,
  cleanColor,
  cleanSkin,
  cleanTrim,
  cleanKind,
  cleanVehicleConfig,
  cleanBotKind,
  shiftBotOverrides,
  cleanZone,
  inZone,
  decodeState,
  isBotId,
  encodeState,
  isVec3,
  parseJson,
  stampStateId,
  tileSize,
  MAX_BOTS, type BotVehicleKind, type WireVehicleKind,
  CLOSE_REPLACED,
  cleanDropReport, MAX_PARAM_BATCH,
  cleanHornHz,
  cleanHornMs,
  HORN_HOLD_MS,
  HORN_TOOT_MS,
} from '../shared/protocol'
// Imported for their side effect of defining world parameters, so the server knows their
// ranges. Modules that define parameters next to Three.js code cannot be imported here; their
// ids pass through with a basic type check instead.
import { MIN_CLOSING, SHOVE_SHARE, cleanShove } from '../src/net/shove'
import { wrapDistance } from '../shared/wrap'
import { logError, logEvent, roomTag, sha256Hex } from './log'
import { KeyFailures, cleanKeyHash, cleanRole, isReservedName, keyMatches, parseReservedNames, stripBadgeLookalikes } from './creator'
import { KIND_ALPINE, TERRAIN_PARAM_IDS } from '../src/world/terrain/settings'
import { DEFAULT_PLANET_HOUR, sunDayLength } from '../src/world/sky/dayParams'
import { laserInterval, laserLifetime, laserSpeed, laserWaterRange, laserWaterSpeed, lasersAllowed, underwaterSeconds } from '../src/gear/params'
import { hornsPerMinute, hornSecondsPerMinute } from '../src/audio/hornLimits'
import { bungeeAllowed, bungeeLength, bungeeSnap, bungeeVehicles } from '../src/gear/bungee/params'
import { bigRedAllowed, bigRedCooldown, bigRedSpeed, bigRedWaterSpeed } from '../src/gear/bigRedParams'
import { thunderFlareHeight, thunderFuseArm, thunderLife as thunderLifeParam } from '../src/gear/thunderParams'
import { burstPointPlausible, detonationEffect, fuseArmed, mayReport, thunderLife } from '../src/gear/thunderRules'
import { pesterAllowed, pesterCooldown, pesterLife, pesterMax, pesterRange } from '../src/gear/pester/params'
import { portalAllowed, portalRange, portalReach } from '../src/gear/portal/params'
import { yoinkAllowed, yoinkCooldown, yoinkFling, yoinkHoldDistance, yoinkHoldTime, yoinkPunt, yoinkPuntRange, yoinkRange } from '../src/gear/yoink/params'
import {
  KNOCK_WINDOW, WIN_PAUSE, raceAuto, gameMode, kothKnockBonus, kothRespawnDelay, kothTargetScore, tagCooldown, tagRamReach,
  REJOIN_GRACE, gameRejoin,
} from '../src/modes/params'
import {
  BOT_CHAT_BURST, BOT_CHAT_REFILL_S, CHAT_BURST, CHAT_REFILL_S, ChatBucket, HOST_ONLY_PARAMS, botChatter, chatOn, cleanChatText, filterChat, filterName, nameFiltered,
} from '../shared/chat'
import { CHARGE_OFF, cleanChargeAim } from '../shared/chargeAim'
import {
  ASIDE_BUDGET, ASIDE_WINDOW, CREATURE_ASIDE,
  CREATURE_EVENT_WINDOW, CREATURE_LIVE_PER_PERSON, CREATURE_TRIP_LIMITS, CREATURE_VISIT, VISIT_STILL_SPEED,
  CREATURE_PLANS, agreedCreatureEvent, creatureKey, creatureTripFits, decodeCreatureEvent, encodeCreatureEvent,
  creatureCooldown, creatureFollows, creatureTripReach, type CreatureEvent, type CreatureEventWire,
} from '../shared/creatureEvents'
import { decodeHornTune, encodeHornTune, TUNE_ROOM_GAP, TUNE_WINDOW } from '../shared/botTune'
import { DEFAULT_VOICE_CHANNEL, type VoiceChannel, voiceOn } from '../shared/voice'
import { RoomVoice } from './voice'
import type { VoiceProvider } from './voiceProvider'
import { cleanReportReason } from '../shared/report'
import {
  REPORT_ROOM_BURST, REPORT_ROOM_REFILL_S, REPORT_SENDER_BURST, REPORT_SENDER_REFILL_S,
  type PlayerReportPayload, type ReportSender,
} from './report'

/** One connection, as the room sees it. */
export interface Peer {
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  /** Keep whether this socket is in voice, and its channel, with a hibernating socket. */
  setVoiceState?(ready: boolean, channel: VoiceChannel): void
}

export interface RoomOptions {
  channel?: Channel
  createdWorld?: CreatedPublicWorld
  /** Milliseconds. Injected so tests can control time. */
  now?: () => number
  /** Run once after this many milliseconds. Injected with `now`. */
  later?: (ms: number, run: () => void) => void
  maxPlayers?: number
  /** Called after anything worth persisting changes (params, tag state, scores). */
  onPersist?: (snapshot: RoomSnapshot) => void
  /**
   * Launch analytics (server/analytics.ts): the transport's bounded writer. Called only on a
   * session's start and end and on a refusal as full, never per message. Must not throw.
   */
  analytics?: (event: EventName, common: Common, extra?: Extra) => void
  /** SHA-256 (hex) of the creator key, the CREATOR_KEY_SHA256 secret; unset turns the role off. */
  creatorKeySha256?: string
  /** Local server only. Even a malformed configured hash disables this fallback. */
  devOpenPortalCreator?: boolean
  /** Names only the creator may take, comma separated (CREATOR_RESERVED_NAMES); only while the hash is set. */
  reservedNames?: string
  /** This world's banishes (server/banish.ts), kept apart from the snapshot, and where to save them. */
  banishes?: unknown
  onBanishes?: (list: Banish[]) => void
  /**
   * Called when a part of the room's build must be stored or forgotten (#542): one key for each half
   * and one small entry naming the world and the revisions (BUILD_STORE_KEYS). `null` forgets the key.
   * Kept apart from the snapshot, which is rewritten on every pause and score and would drag the
   * whole build along each time. What was stored is handed back to restore().
   */
  onBuildStore?: (key: string, value: unknown | null) => void
  /**
   * Cloudflare Realtime SFU and TURN (server/voiceProvider.ts), or null/absent where voice is
   * not configured or the server's VOICE switch is off: then no room offers voice.
   */
  voice?: VoiceProvider | null
  /**
   * The clock an arriving driver would find in another private room holding the world `recipe` (#993), or null: never
   * starts that room, and gives up soon. Absent: rings lead to worlds nobody can ask about.
   */
  askClock?: (room: string, recipe: string) => Promise<unknown>
  /** Register asynchronous work (SFU/TURN calls) so a Durable Object keeps it alive across teardown. */
  track?: (p: Promise<unknown>) => void
  /**
   * Optional player report dispatcher (server/report.ts), wired only when `PLAYER_REPORT_EMAIL` is
   * bound. Absent/null keeps reporting hidden (`canReport` omitted from welcome).
   */
  reportPlayer?: ReportSender | null
}

/** Where the room's build is stored (#542, RoomOptions.onBuildStore): the world and revisions, then each half. */
export const BUILD_META_KEY = 'build:meta'
export const buildHalfKey = (half: BuildHalf): string => `build:${half}`
export const BUILD_STORE_KEYS: readonly string[] = [BUILD_META_KEY, ...BUILD_HALVES.map(buildHalfKey)]

/** Who started a world, by everything that can tell them again: see Room.builder. */
interface BuilderRecord {
  id: number; token: string | null; aid: string | null
  /**
   * Server ms when they started the world. The stored build carries the same number, so a build
   * left in storage by an earlier world (a cleanup cut short) is never taken for this one's.
   */
  at: number
  /**
   * There while whoever really started this world may still come and say so (hello.startedWorld): a deploy seats the
   * players of the old release in a new, empty room, and a friend's browser may be back before theirs. Until this time,
   * server ms, nobody builds; 0 once whoever hosts has been given the world instead (tickBuild).
   */
  due?: number
}
/** How long a room waits for whoever started its world before whoever hosts may build in it, ms. */
const BUILDER_RETURN_MS = 20_000

const CHIME_KEY = creatureKey({ plan: CREATURE_PLANS.fireChime, group: 0, member: 0 })
const BOT_PLAY_COOLDOWN_S = 600
const BOT_PLAY_MAX_BREAKS = 10
const BOT_PLAY_MAX_ENTRIES = 64

interface StoredBotPlay {
  stopped?: true
  /** Server epoch seconds (`this.now() / 1000`) when the play cooldown expires. */
  cooldownUntil?: number
  played?: true
  breaks?: number
}

/** What a Durable Object stores to survive hibernation. */
export interface RoomSnapshot {
  /** Who started this world and so builds in it (#542). */
  builder?: BuilderRecord
  /** A driver can change vehicles while the Chime is still answering the first one. */
  chime?: { e: CreatureEventWire; vehicle: WireVehicleKind; blocking: boolean }
  /** Defaults for the current world, even if a socket joins through a different hostname. */
  channel?: Channel
  createdWorld?: CreatedPublicWorld
  /** Bots' personality overrides by bot id (onBotTraits). */
  botTraits?: Record<number, BotTraits>
  /** Bots' vehicle overrides by bot id (onBotKindChange). */
  botKinds?: Record<number, BotVehicleKind>
  /** Per-player playful-bot consent and cooldown expiry, by player id (#978). */
  botPlay?: Record<number, StoredBotPlay>
  params: Record<string, ParamWireValue>
  it: number
  scores: Record<number, number>
  nextId: number
  host: number
  locked: boolean
  zone?: HillZone | null
  /** Server ms when an active (not parked) player was last seen; see IDLE_RESET_MS. */
  activeAt?: number
  publicEmptyUntil?: number
  /** The world was reset for being idle: the next player to join brings theirs. */
  vacant?: boolean
  /** Where the clouds are (#871). Absent while nobody has moved a slider that moves them. */
  clouds?: CloudRecord
  /**
   * 2 once Explore exists. A snapshot without it was stored when Tag was the default and
   * every room was a game of Tag whether or not anyone chose one: its mode 0 is read as
   * Explore, so a room that outlives the release does not start a game nobody asked for.
   */
  modes?: number
  /**
   * The room's log tag (server/log.ts roomTag), never its name. The Durable Object reads it
   * after an eviction, when an alarm finds no sockets and no room in memory to ask.
   */
  tag?: string
  /**
   * 2 once a world's day length defaults to its orbit. A snapshot without it stored the old
   * default, a stopped clock (0), for every room whether or not anyone chose it: that 0 is
   * dropped, so the room takes its planet's orbit day like a room that stored nothing.
   */
  days?: number
  /**
   * With `game.rejoin` on: who was in the room, by their rejoin secret, so that a room
   * rebuilt from storage (a release reset it, everyone dropped at once) can hold their
   * places. `at` is server ms when the entry was written. `state` carries the last binary
   * vehicle state in base64 so newcomers still see parked players after eviction.
   */
  roster?: { token: string; info: PlayerInfo; at: number; paused?: boolean; state?: string; session?: SessionRecord; alpineRelief4?: true; terrainRevision?: number }[]
  race?: { state: RaceState | null; deadline: number; cooldownUntil: number; lastId: string }
}

interface Player {
  /** Server ms when this player was last told the far rooms' clocks (arch-clocks). */
  clocksAskedAt?: number
  alpineRelief4?: true
  /**
   * The highest terrain generation revision this client can build for its world's biome (hello.terrainRevision;
   * 0 when absent). Only Alpine is versioned so far (terrain.alpineRevision, #762).
   */
  terrainRevision?: number
  /** The anonymous id the client sent (server/banish.ts identifies a banished person by it). */
  aid?: string
  populationKey?: string
  /** The page said it is under browser automation (navigator.webdriver): left out of the lobby's counts (#759). */
  automated?: boolean
  /** The player's own choice to show their region and country (PlayerInfo.country, region). */
  shareLocation?: boolean
  /** Explicit local driving state, independent of hidden-tab heartbeats. */
  raceDriving: boolean
  /**
   * The client said it is not driving (race-ready, driving false): the person is in the lobby
   * with the world still running behind it. Such a player cannot hold the hill, keep "it" or be
   * preferred as host (#944). False until told, so a client that never says counts as playing.
   * This is presence in play and nothing else: `info.play` is the bots preference, a separate fact.
   */
  inLobby: boolean
  /**
   * Counts every change to what a wake must not forget: `info` as the player set it (vehicle,
   * configuration, colours, trim, name, bots preference, location, role, mute) and the driving
   * word above. A transport compares it per message and rewrites what it keeps with the socket
   * (profileVersionOf, #946). A cheap number, so the check costs nothing on a state.
   */
  profileVersion: number
  /** Launch analytics: this player's session (server/analytics.ts), or null for none. */
  session?: SessionRecord | null
  /** Bumped when the session's pause or vehicle changes, for a transport keeping a copy. */
  sessionVersion?: number
  /** Server ms the player dropped (its place then held), for the session's end. */
  droppedAt?: number
  info: PlayerInfo
  lastState: WireState | null
  /**
   * Paused as last known before this room was rebuilt (a hibernation wake, a restore after a
   * release), until this player's next state says otherwise: see pausedOf.
   */
  pausedBefore?: boolean
  /** Server ms when lastState arrived. */
  lastStateAt: number
  /** Server ms when anything at all last arrived from this player. */
  lastHeardAt: number
  /** The fastest this player has been in the last half second, m/s, and when: its speed
   * going into a ram, even if its newest state is from after the impact. */
  fast: number
  fastAt: number
  /** Server ms of the last push relayed from this player, by rammed player id. */
  shoved: Map<number, number>
  /** The room last relayed this player's Bungee cord as attached. */
  cordOn: boolean
  /** The vehicle that cord is tied to, or null for a ground anchor, so it can be let go when that vehicle goes. */
  cordTo: number | null
  /** Room clock ms since when the owner of a cord on someone else has been paused or quiet; see CORD_AWAY_MS. */
  cordAwaySince?: number
  /** Server ms of this player's last accepted rename (profile `name`); see RENAME_INTERVAL_MS. */
  renamedAt?: number
  /** The vehicle this player is carrying with Yoink, and since when (server ms). */
  carry: { to: number; at: number } | null
  /** Server ms of this player's last relayed grab or fling, and of its last gust per target. */
  yoinkAt: number
  gusted: Map<number, number>
  /** At most one active Portal Gun A/B pair per connected player (#37), bounded by room player count. */
  portals: [PortalEntryWire | null, PortalEntryWire | null]
  lastPortalAt: number
  /** The secret this player may rejoin with, when it sent a valid one. */
  token: string | null
  /** The page load that holds this place (hello `page`): its own reconnect takes it back at once. */
  page: string | null
  /** Server ms until which a dropped player's place is held, or 0 while connected. */
  heldUntil: number
  lastFireAt: number
  /** Server ms of the last Big Red (Gear lane), rate limited on its own. */
  lastRedAt: number
  /** A Plasma Thunder charge the room has relayed and not yet seen end, and the server ms of its last relay. */
  charging?: boolean
  chargeAt?: number
  /** The horns the room relayed for this player in the last minute, oldest first: server ms begun and the ms it took of their minute (#847, #1039). */
  horns?: { at: number; ms: number }[]
  /** Live Pesters (Gear lane): shot id to server ms of launch. Capped at pester.max. */
  pesters: Map<number, number>
  /** Who each live Pester chases. */
  pesterTargets: Map<number, number>
  lastPesterAt: number
  /** Shots fired recently, by shot id, with server ms of firing. */
  shots: Map<number, number>
  /** Which of `shots` are Plasma Thunder (shot id to server-validated boost speed), the only kind that detonates. */
  reds: Map<number, number>
  /** Server ms of this player's last tag change. */
  lastTag: number
  /** Simple per second budgets against floods. */
  windowStart: number
  stateCount: number
  jsonCount: number
  /** Server ms of joining; 0 for a player adopted after hibernation (not newly arrived). */
  joinedAt: number
  /** This player's chat allowance, made on its first line. */
  chat: ChatBucket | null
  voiceChannel: VoiceChannel
  voiceBudget: ChatBucket | null
}

const ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/
const FORBIDDEN_PARAM_IDS = new Set(['__proto__', 'constructor', 'prototype'])

const MAX_STATES_PER_SECOND = 70
const MAX_JSON_PER_SECOND = 40
/**
 * A `params` message counts against MAX_JSON_PER_SECOND as one message for every this many
 * settings it carries. Each accepted setting is still one broadcast to every player, so the
 * charge keeps what one sender can cause near 200 settings a second (40 x 5): a full batch of
 * MAX_PARAM_BATCH costs 20, and a pasted world of 80 settings costs 16 where it used to need
 * 80 messages and lose half (#967).
 */
const PARAM_BATCH_PER_JSON = 5
/** A player whose state is older than this cannot ram or be rammed (the original's isResponding). */
const RESPONDING_MS = 1500
/** The least time between two relayed charge aims from one vehicle (the sender paces itself at 150 ms). */
const CHARGE_RELAY_MS = 80
/**
 * The least time between two relayed horns from one vehicle (#847): closer than two quick taps,
 * so only a script is ever refused for it.
 */
export const HORN_RELAY_MS = 100
const hornMs = (horns: readonly { ms: number }[]): number => horns.reduce((sum, horn) => sum + horn.ms, 0)
/** The longest the last of these may sound: one press's limit, or what the others leave of the minute's. */
const hornLongest = (horns: readonly { ms: number }[], minuteMs: number): number =>
  Math.min(HORN_HOLD_MS, Math.max(HORN_TOOT_MS, minuteMs - hornMs(horns) + horns[horns.length - 1].ms))
/** Seconds a `held` stuck report keeps a player off the hill if its `freed` never arrives. */
const HELD_STUCK_S = 600
/** Edits to the build are stored once nobody has built for this long, or this often while somebody goes on, ms (Room.tickBuild). */
const BUILD_SAVE_PAUSE_MS = 2000
const BUILD_SAVE_MOST_MS = 10_000
/**
 * How often a transport ticks the room on its own clock while a time based rule is in play
 * (see Room.needsClock), ms. Without it the room only notices time when a message arrives,
 * so a holder whose page stalled (just after a teleport, a phone under load) scored nothing
 * while every screen still showed them holding the hill.
 */
export const CLOCK_MS = 1000
/**
 * A connected person still holds or contests the hill this long after their last state, ms.
 * Longer than RESPONDING_MS so a short stall does not flap the hill between holder and
 * nobody once the room ticks on its own clock; short enough that a page which has truly
 * stopped lets go within a few seconds. A paused player or a held place never counts.
 */
const HILL_FRESH_MS = 3000
/**
 * The most hill time credited between two ticks, ms. Above CLOCK_MS so timer jitter loses
 * nothing; bounded so a long silence is never paid out in one go.
 */
const HILL_STEP_MS = 3 * CLOCK_MS
/**
 * A bot holds or contests the hill only while moving faster than this (m/s): a parked or
 * stuck bot must not block the hill forever. People count whether moving or not.
 */
const BOT_CONTEST_SPEED = 2
/** A bot the host has not updated for this long is gone (bot count lowered, or no host). */
const BOT_EXPIRY_MS = 5000
/**
 * The host simulates the bots, so a host whose simulation has stopped this long passes host
 * to a guest who is playing; otherwise every guest watches the bots freeze, and the room only
 * notices when the connection goes silent (SILENT_MS, three minutes). Stopped means its states
 * are flagged paused (src/net/PausedHeartbeat.ts: the game loop is stopped by the player's own
 * pause or a hidden page; see HOST_USER_PAUSE_MS for the former) or it has sent no state at all
 * (a frozen or stalled page). Opening Settings or running the performance check keeps the loop
 * and its states running, so they do not count. Shorter than BOT_EXPIRY_MS, so the bots move to
 * the new host before they expire.
 */
const HOST_AWAY_MS = 3000
/**
 * A cord tied to someone else's vehicle is let go once its owner has been paused or quiet for
 * this long. Everything that ends a cord otherwise (its time limit, its stretch snap, the button)
 * runs on the owner's own screen, which a pause or a hidden page stops (#986). Long enough that
 * a stall or a tap of pause does not cost them their catch.
 */
const CORD_AWAY_MS = 3000
/**
 * The same for a host stopped by its own pause (FLAG_USER_PAUSE): long enough to take a
 * screenshot or answer the door without losing the room's lock, settings and mode. Its bots
 * stand still meanwhile. Infinity would keep host through any user pause.
 */
const HOST_USER_PAUSE_MS = 20_000
/**
 * In tag, "it" moves on when its holder has been away this long (phone locked, tab hidden,
 * connection gone quiet). Otherwise one person putting their phone down stops the game for
 * the whole room: a parked player cannot be rammed, and never reports being tagged.
 */
const IT_ABSENT_MS = 8000
/**
 * A connection that has sent nothing at all for this long is closed. A hidden tab still sends
 * a heartbeat (Chrome slows timers in long hidden tabs to once a minute), so only a client
 * that is truly gone, without its socket ever closing, goes this quiet. It would otherwise
 * hold a place in the room and a line in everyone's player list. If it comes back, it rejoins.
 */
export const SILENT_MS = 180_000
/** Grace for a newly upgraded socket to finish client startup/precompile and send hello, ms. */
const PENDING_HELLO_MS = 60_000
/** No carry lasts longer than this, whatever the sliders say, ms. */
const YOINK_MAX_CARRY_MS = 30_000
/** Grace past the carry time limit before the room ends a carry itself, ms. */
const YOINK_CARRY_SLACK_MS = 1500
/**
 * The most of a player's reported speed that the room believes when a check gives leeway for
 * speed, m/s. Positions and velocities are each client's own word. Several checks rightly
 * allow more distance to a faster vehicle (a beam leaves from "near" its sender, a ram
 * reaches "about as far as the two travelled since their last states"), which made the
 * allowance as large as a client cared to claim: a state saying 10,000 m/s let a beam start
 * five kilometres away, beside anyone, and let a "ram" pass the tag across the whole world.
 * No vehicle here approaches this; anything above it earns no more leeway.
 */
const TRUSTED_SPEED = 100

/** A player's speed for the purpose of leeway: see TRUSTED_SPEED. */
function leewaySpeed(v: readonly number[]): number {
  return Math.min(TRUSTED_SPEED, Math.hypot(v[0], v[1], v[2]))
}

/** The most of a sender's own reported speed that counts toward its fling limit, m/s. */
const YOINK_OWN_SPEED = 60
/** Metres from a vehicle's centre to its muzzle, plus how far a portal stands off the spot aimed at, with room to spare. */
const PORTAL_PLACE_SLACK_M = 15
/** Seconds of the owner's own travel allowed on top of their last state's age: over twice the slowest send interval. */
const PORTAL_PLACE_SLACK_S = 0.5
/** At most one relayed push per rammer and rammed player in this time. */
const SHOVE_REPEAT_MS = 500
/** How long a player's top speed is remembered for bounding its push. */
const SHOVE_SPEED_MEMORY_MS = 500
/**
 * A room nobody is actually playing in forgets its world, so the next visitor does not inherit
 * a stale night sky or someone's gravity. "Active" means connected and sending live (not
 * parked) states, or joined in the last JOIN_GRACE_MS. With no active player for
 * IDLE_RESET_MS (only hidden tabs left), or for LEFT_RESET_MS after the last active player
 * left (long enough to survive a page reload), the world parameters and game state return to
 * defaults and the next player to join brings their world, as into an empty room.
 */
export const IDLE_RESET_MS = 5 * 60_000
/** The Alpine terrain revision (#762, shared/previewParams.ts alpineRevisionParam). */
const REVISION_ID = 'terrain.alpineRevision'
/** A non-negative integer revision, 0 for anything else. */
function cleanRevision(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}
/** The terrain revision a hello says its client can build (0 for clients from before the field). */
export function terrainRevisionOf(msg: { terrainRevision?: unknown }): number {
  return cleanRevision(msg.terrainRevision)
}
export const LEFT_RESET_MS = PUBLIC_EMPTY_MS
const ACTIVE_STATE_MS = 5000
const JOIN_GRACE_MS = 10_000
/** At most one malformed-message line per connection in this time, ms. */
const MALFORMED_LOG_MS = 60_000
/** At most one client-reported rescue error line per connection in this time, ms. */
const RESCUED_LOG_MS = 10_000
/** At most one hill capture line per room in this time, ms; later ones are counted into it. */
const CAPTURE_LOG_MS = 30_000
/** How often, at most, a busy room persists "still active" for the Durable Object. */
const ACTIVE_PERSIST_MS = 30_000
/**
 * A pause or resume is written to storage (the roster's `paused`, for a restore after a
 * release) lazily: at the first accepted state at least this long after the room last
 * persisted, ms. No client input can therefore cause more than one pause-driven snapshot
 * write per room per PAUSE_PERSIST_MS (six a minute), however fast it flips the bit. The
 * cost: a pause less than this old at a release is restored as not paused, and that player
 * counts as active from their rejoin until their next state (a running page sends one at
 * least every second; a frozen page cannot rejoin, and a held place is never counted).
 */
export const PAUSE_PERSIST_MS = 10_000
/**
 * A transport rewrites a socket's kept pause bit (server/worker.ts Attachment.paused) at most
 * this often per socket, ms. Here, not in the Worker's entry module, which may export only
 * handlers and functions. The cost: a flip within this time of the last rewrite, followed by
 * silence, is kept stale until the socket's next message or its close as silent.
 */
export const ATTACHMENT_PAUSE_MS = 1000
/**
 * A transport refreshes a socket's kept last-heard timestamp (server/worker.ts Attachment.heardAt)
 * at most this often when no pose or pause write already carried it, ms (#997). Well below
 * SILENT_MS so hidden-tab heartbeats and lobby pings stay current across hibernation wakes
 * without adding attachment churn.
 */
export const ATTACHMENT_HEARD_MS = 15_000

export class Room {
  readonly name: string
  /** The room in log lines: never its name, which a person may have typed. See server/log.ts. */
  readonly tag: string
  /** Server ms of the last malformed-message line, per connection. */
  private readonly malformedAt = new WeakMap<Peer, number>()
  /** Server ms of the last client-reported rescue log line, per connection. */
  private readonly rescuedAt = new WeakMap<Peer, { at: number; suppressed: number }>()
  /** Server ms of the last hill capture line, and captures since that were not logged. */
  private captureLoggedAt = -Infinity
  private capturesUnlogged = 0
  private readonly now: () => number
  private readonly banished: BanishList
  private readonly onBanishes?: (list: Banish[]) => void
  private readonly onBuildStore?: (key: string, value: unknown | null) => void
  /** Bots' personality overrides by bot id (shared/protocol.ts BOT_TRAITS), kept across host changes. */
  private readonly botTraits = new Map<number, BotTraits>()
  /** Per-player playful-bot consent and cooldown expiry by player id, kept across host changes (#978). */
  private readonly botPlay = new Map<number, StoredBotPlay>()
  /** Why the host is leaving right now, for the host event (set only during an eject). */
  private leaving: 'ejected' | null = null
  private readonly maxPlayers: number
  private readonly onPersist?: (s: RoomSnapshot) => void
  private readonly analytics?: RoomOptions['analytics']
  /** Where each connected peer is (the Worker's request.cf codes), until its hello. */
  private readonly geo = new WeakMap<Peer, Geo>()
  private readonly peerChannels = new WeakMap<Peer, Channel>()
  private worldChannel: Channel
  /** Connected peers that have not said hello yet, mapped to connection timestamp (ms). */
  private readonly pending = new Map<Peer, number>()
  private readonly players = new Map<Peer, Player>()
  /** Players today digests by socket, from the Worker (setPlayersTodayKey). */
  private readonly todayKeys = new WeakMap<Peer, string>()
  /** Sockets whose page reported browser automation, kept across a wake. */
  private readonly automatedPeers = new WeakSet<Peer>()
  private readonly voice: RoomVoice
  private readonly trackTask?: (p: Promise<unknown>) => void
  private readonly reportSender: ReportSender | null
  private readonly reportRoomBucket: ChatBucket
  private readonly reportSenderBuckets = new Map<string, { bucket: ChatBucket; at: number }>()
  /** Vehicles the host simulates, by bot id. */
  private readonly bots = new Map<number, Player>()
  /**
   * Animal trips the room accepted (shared/creatureEvents.ts), by animal, until their end. A
   * trip whose person left stops `blocking` new ones for its animal at once, but is still
   * handed to newcomers until it ends, since every client present is still playing it. `chain` is
   * the trips the walker interrupted to get to this one, itself last: at most
   * CREATURE_CHAIN_MOST, and all sent to a newcomer, who needs them to know where the walker is.
   */
  private readonly creatures = new Map<number, { e: CreatureEvent; blocking: boolean; chain: CreatureEvent[] }>()
  /** Last claim and recent step reservations per animal. A step lasts at least one second. */
  private readonly cooldowns = new Map<number, { who: number; kind: number; until: number }>()
  private readonly asides = new Map<number, { who: number; start: number; end: number }[]>()
  private readonly values = new Map<string, ParamWireValue>()
  private unknownCount = 0
  private it = 0
  private host = 0
  /** Where the clouds are with weather.shared on (#871, shared/cloudMotion.ts). Written here alone. Null: by the plain formula. */
  private clouds: CloudRecord | null = null
  /** When a record last went out to the room, ms, and whether a newer one waits for its turn. */
  private cloudsSentAt = -Infinity
  private cloudsOwed = false
  private cloudsTimer = false
  private readonly later: NonNullable<RoomOptions['later']>
  private race: RaceState | null = null
  private raceDeadline = 0
  private raceCooldownUntil = 0
  private lastRaceId = ''
  /** The race whose end was last logged; see publishRace. */
  private raceLogged: RaceState | null = null
  private locked = false
  private mode: number = MODE_EXPLORE
  private koth: KothState = emptyKoth()
  /** Fractions of a point earned on the hill, per player. */
  private readonly holdFrac = new Map<number, number>()
  /** Who last touched each vehicle, and when (server ms), for dunk credit. */
  private readonly lastContact = new Map<number, { by: number; at: number }>()
  private lastTick = 0
  private scores: Record<number, number> = {}
  private nextId = 1
  /** Server ms an active player was last seen. */
  private activeAt: number
  private activePersistedAt = 0
  /** The last active player left; the shorter LEFT_RESET_MS applies. */
  private activeLeft = false
  /** Reset for idleness: the next hello brings its world, as into an empty room. */
  private vacant = false
  /**
   * Who started this world: the first player into it while it was empty. Only they build in it (#542).
   * It is not the host: the host seat goes to a guest when the host's tab has been hidden for
   * HOST_AWAY_MS, and nobody may win somebody's base by waiting for that. While they are away nobody
   * builds. They are known again by their id while they hold a place, and afterwards by the tab's
   * rejoin secret or the browser's anonymous id, neither of which any other player is ever sent.
   */
  private builder: BuilderRecord | null = null
  /** Once established, a vacant Alpine address still denotes the same world version. */
  private establishedWorld = false
  /** The far rooms' clocks as last asked for, for everybody at the rings (tellArchClocks). */
  private archClocks?: { recipe: string | null; at: number; clocks: Promise<[next: unknown, previous: unknown]> }
  private readonly askClock: RoomOptions['askClock']
  private readonly publicPlanet: PlanetRecipe | undefined
  private readonly createdWorld?: CreatedPublicWorld
  /** See RoomOptions.creatorKeySha256 and server/creator.ts. */
  private readonly creatorHash: string | null
  private readonly devOpenPortalCreator: boolean
  private readonly reserved: string[]
  private readonly keyFailures = new KeyFailures()

  constructor(name: string, opts: RoomOptions = {}) {
    this.name = name
    this.createdWorld = opts.createdWorld
    this.publicPlanet = planetById(publicRecipeOf(name.split('#')[0]))
    this.tag = roomTag(name)
    this.worldChannel = opts.channel ?? 'production'
    this.now = opts.now ?? Date.now
    this.later = opts.later ?? ((ms, run) => { setTimeout(run, ms) })
    this.banished = new BanishList(opts.banishes, this.now)
    this.onBanishes = opts.onBanishes
    this.onBuildStore = opts.onBuildStore
    this.analytics = opts.analytics
    this.trackTask = opts.track
    this.askClock = opts.askClock
    this.voice = new RoomVoice(opts.voice ?? null, () => this.paramBool(voiceOn.def), this.now, this.tag, opts.track, msg => this.broadcast(msg),
      (a, b) => this.voiceDistance(a as Player, b as Player))
    this.reportSender = opts.reportPlayer ?? null
    this.reportRoomBucket = new ChatBucket(REPORT_ROOM_BURST, REPORT_ROOM_REFILL_S, this.now())
    this.maxPlayers = opts.maxPlayers ?? MAX_ROOM_PLAYERS
    this.onPersist = opts.onPersist
    this.creatorHash = cleanKeyHash(opts.creatorKeySha256)
    this.devOpenPortalCreator = opts.devOpenPortalCreator === true && opts.creatorKeySha256 === undefined
    this.reserved = this.creatorHash ? parseReservedNames(opts.reservedNames) : []
    this.setDefaults()
    this.activeAt = this.now()
    this.startedAt = this.now()
  }

  /** Advance time based rules. Called on every message; transports may also call it on a timer. */
  tick(): void {
    this.tickSilent(this.now())
    this.expireBots()
    for (const bot of this.bots.values()) {
      if (!bot.lastState || bot.lastState.paused || this.now() - bot.lastStateAt > RESPONDING_MS) this.dropCord(bot)
    }
    // Bungee switched off: refreshes are refused from now on, so say the live cords are off
    // rather than leave them to each client's copy of the setting.
    if (!this.paramBool(bungeeAllowed.def)) for (const p of [...this.players.values(), ...this.bots.values()]) this.dropCord(p)
    if (!this.paramBool(portalAllowed.def)) this.clearAllPortals(true)
    this.tickCords(this.now())
    this.tickYoink(this.now())
    this.tickHeld(this.now())
    this.tickHorns(this.now())
    this.tickIdle(this.now())
    this.tickTag(this.now())
    this.tickHost(this.now())
    this.tickKoth(this.now())
    this.tickRace()
    this.sendOwedClouds()
    this.tickBuild(this.now())
  }

  /**
   * True while a time based rule is in play (King of the Hill with a zone or a win pause, a
   * race) and someone connected is playing: the transport then calls tick() every CLOCK_MS
   * on its own clock, whatever the clients send. Otherwise it schedules nothing, so an idle
   * or Explore room, one where everyone is paused or hidden, or one with only held places
   * can hibernate.
   */
  get needsClock(): boolean {
    // Edits not stored yet: the room must not sleep on them (tickBuild).
    if (this.unsavedHalves.size) return true
    const timed = (this.mode === MODE_KOTH && (this.koth.zone !== null || this.koth.resetAt > 0)) || this.race !== null
    if (!timed) return false
    for (const p of this.players.values()) if (!p.heldUntil && p.lastState && !p.lastState.paused) return true
    return false
  }

  /**
   * Authoritative current world, not the first hello or the mutable global registry.
   * `players`: connected (held places excluded). `active`: those of them not paused, the
   * count the lobby shows. Paused is the latest state's FLAG_PAUSED, sent at once and then
   * every second while the pause screen is up or the page is hidden (src/net/PausedHeartbeat.ts).
   * A player who has not sent a state yet, or an older client that never flags a pause,
   * counts as active. A paused player keeps their seat: the cap counts `players.size`.
   */
  presence(includePopulation = false) {
    const value = (id: string) => this.values.get(id) ?? this.paramDefault(id)
    let active = 0
    const populationKeys = includePopulation ? new Set<string>() : undefined
    const searchNames = includePopulation && publicRoomAddress(this.name) ? [] as string[] : undefined
    const now = searchNames ? this.now() : 0
    for (const [peer, p] of this.players) {
      if (p.heldUntil || this.isPaused(p)) continue
      active++
      if (searchNames) {
        const name = this.publicSearchName(p, now)
        if (name) searchNames.push(foldPublicSearch(name))
      }
      // Automated pages are not players for the lobby's counts (#759), live or daily.
      if (populationKeys && !p.info.bot && !p.automated && !this.automatedPeers.has(peer)) {
        const today = this.todayKeys.get(peer)
        if (today) p.populationKey = today
        else if (!p.populationKey) {
          const aid = p.aid ?? p.session?.facts.aid
          const session = p.session
            ? `${this.name}:${p.info.id}:${p.session.start}`
            : `${this.name}:${p.info.id}:${p.joinedAt}`
          p.populationKey = sha256Hex(aid ? `lobby-browser:${aid}` : `lobby-session:${session}`)
        }
        populationKeys.add(p.populationKey)
      }
    }
    // Its day, for the picture of this world in an arch elsewhere (#993). Only a public room is listed.
    const clock = searchNames && worldClock(value)
    return { players: this.playerCount - this.heldCount, active, held: this.heldCount,
      recipeId: recipeIdForLook(value('terrain.look')), seed: value('world.seed') ?? null,
      ...(populationKeys ? { populationKeys: [...populationKeys].sort() } : {}),
      ...(searchNames ? { searchPrefixes: this.publicSearchHints(searchNames) } : {}),
      ...(clock ? { clock } : {}) }
  }

  /**
   * The clock a driver of this group would find on coming through a ring into this private world (#993), or null where they
   * would start a new one: nobody is here, and no place is kept for anybody. A world without rings of its own tells nobody.
   * Changes nothing.
   */
  archClock(recipe: string): PublicRoomClock | null {
    const value = (id: string) => this.values.get(id) ?? this.paramDefault(id)
    const now = this.now(), rejoin = this.rejoinOn()
    if (this.vacant) return null
    for (const p of this.players.values()) if (!p.heldUntil || (rejoin && now < p.heldUntil)) return ringClock(value, recipe)
    return null
  }

  /**
   * Tell a player at the rings the hour in the two worlds they lead to. Only in a private world with rings: the public
   * ones are in the directory. Which rooms those are is worked out here, by the rule the page crosses by.
   */
  private tellArchClocks(peer: Peer, player: Player): void {
    const now = this.now(), ask = this.askClock
    if (!ask || !this.paramBool(worldArch.def) || this.kind() === 'public' || now - (player.clocksAskedAt ?? -Infinity) < ARCH_CLOCKS_GAP_MS) return
    const recipe = recipeIdForLook(this.values.get('terrain.look') ?? this.paramDefault('terrain.look'))
    if (!this.archClocks || now - this.archClocks.at >= ARCH_CLOCKS_GAP_MS) {
      const ends = recipe === null ? [] : archDestinations(recipe, null, archGroupRecipe(this.name) ?? recipe)
      // A room that is empty, unknown, late or broken gives one and the same answer.
      const clockOf = async (to?: { recipe: string }): Promise<unknown> => {
        const far = recipe !== null && to ? archDestinationRoom(this.name, recipe, to.recipe) : null
        // A private name like public-alpine__21 leads to a public room, and those tell their hour in the directory only.
        if (!to || far?.shared !== 'private' || moderationRoomKind(far.room) === 'public') return null
        try {
          return publicRoomClock(await ask(far.room, to.recipe)) ?? null
        } catch {
          return null
        }
      }
      this.archClocks = { recipe, at: now, clocks: Promise.all([clockOf(ends[0]), clockOf(ends[1])]) }
    } else if (this.archClocks.recipe !== recipe) return // Those are the hours of other worlds. The page asks again.
    player.clocksAskedAt = now
    const told = this.archClocks.clocks.then(clocks => {
      if (this.players.get(peer) === player) this.sendTo(peer, { type: 'arch-clocks', clocks })
    })
    this.trackTask?.(told)
  }

  private searchSnapshot: { names: string[]; hints: string[] } = { names: [], hints: [] }

  private publicSearchHints(names: string[]): readonly string[] {
    names.sort()
    const previous = this.searchSnapshot
    if (names.length === previous.names.length && names.every((name, i) => name === previous.names[i])) return previous.hints
    const hints = [...new Set(names.flatMap(playerSearchHints))].sort()
    this.searchSnapshot = { names, hints }
    return hints
  }

  private publicSearchName(player: Player, now: number): string | null {
    if (player.heldUntil || player.info.bot || !player.lastState || player.lastState.paused ||
        now < player.lastStateAt || now - player.lastStateAt >= ACTIVE_STATE_MS) return null
    const name = player.info.name
    const folded = foldPublicSearch(name)
    // The automatically assigned fallback embeds the room's numerical player ID.
    return publicPlayerQuery(folded) && !/^player \d+(?: \d+)?$/u.test(folded) ? name : null
  }

  /** Inspect only this live room, and return only names that still match. */
  matchPublicSearch(query: string): string[] {
    if (!publicRoomAddress(this.name) || !publicPlayerQuery(query)) return []
    const now = this.now()
    const names = new Set<string>()
    for (const player of this.players.values()) {
      const name = this.publicSearchName(player, now)
      if (name && foldPublicSearch(name).startsWith(query)) names.add(name)
      if (names.size >= PUBLIC_SEARCH_LIMIT) break
    }
    return [...names]
  }

  get worldNameSeed(): number | boolean {
    return this.values.get('world.nameSeed') ?? 0
  }

  get playerCount(): number {
    return this.players.size
  }

  get channel(): Channel {
    return this.worldChannel
  }

  /** Players plus connections that have not said hello yet. Held places (game.rejoin) count:
   * a transport must keep the room and its storage while someone may still come back. */
  get connectionCount(): number {
    return this.players.size + this.pending.size
  }

  // -------------------------------------------------------------------------------------
  // Transport hooks
  // -------------------------------------------------------------------------------------

  connect(peer: Peer, channel = this.worldChannel): void {
    const cap = Math.max(32, this.maxPlayers * 2)
    if (this.pending.size >= cap) {
      peer.close(CLOSE_BUSY, 'busy')
      return
    }
    this.peerChannels.set(peer, channel)
    this.pending.set(peer, this.now())
  }

  receive(peer: Peer, data: string | ArrayBuffer | Uint8Array, requireOccupied = false): void {
    // Before the tick, which closes connections that have gone silent: this one just spoke.
    const heard = this.players.get(peer)
    if (heard) heard.lastHeardAt = this.now()
    if (this.pending.has(peer)) this.pending.set(peer, this.now())
    this.tick()
    const isPending = this.pending.has(peer)
    if (typeof data !== 'string') {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
      const player = this.players.get(peer)
      // By first byte: an ice floe's record (#1019), or a vehicle's or bot's state.
      if (player && bytes.byteLength > 0 && bytes[0] === BIN_FLOE_STATE) {
        if (!this.onFloeState(player, bytes)) this.malformed(peer, 'state', bytes.byteLength)
      } else if (player && !this.onState(player, bytes)) this.malformed(peer, 'state', bytes.byteLength)
      else if (isPending) {
        this.pending.delete(peer)
        peer.close(4002, 'expected hello')
      }
      return
    }
    const msg = parseJson<ClientMessage>(data, isPending ? 'hello' : undefined)
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      this.malformed(peer, 'json', data.length)
      if (isPending) {
        this.pending.delete(peer)
        peer.close(4002, 'expected hello')
      }
      return
    }
    const player = this.players.get(peer)
    if (!player) {
      if (msg.type === 'hello' && isPending) this.onHello(peer, msg, requireOccupied)
      else if (isPending) {
        this.pending.delete(peer)
        peer.close(4002, 'expected hello')
      }
      return
    }
    // A saturated JSON budget must never delay leaving the world or voice.
    if (msg.type === 'leave') {
      this.leave(peer, player)
      peer.close(1000, 'left world')
      return
    }
    if (msg.type === 'voice-leave') {
      this.voice.leave(player)
      return
    }
    // Nor asking to join voice, which is always answered and has a limit of its own (server/voice.ts join).
    if (msg.type === 'voice-join') {
      this.voice.join(peer, player, msg.listen)
      return
    }
    // Nor the two descriptions that finish what a join began: one lost to a busy moment would leave
    // the player unheard until voice gives up. Voice refuses any it did not ask for.
    if (msg.type === 'voice-publish') {
      this.voice.publish(player, msg.gen, msg.sdp, msg.mid)
      return
    }
    if (msg.type === 'voice-answer') {
      this.voice.answer(player, msg.gen, msg.sdp)
      return
    }
    // Nor saying that a microphone closed (server/voice.ts setMic gathers what it sends on).
    if (msg.type === 'voice-mic') {
      this.voice.setMic(player, msg.open)
      return
    }
    // Nor whom this player wants to hear: a lost unmute or a lost wider range would keep someone
    // silent. Voice has its own limit on changes, and a repeat changes nothing.
    if (msg.type === 'voice-mutes') {
      this.voice.setMutes(player, msg.ids)
      return
    }
    if (msg.type === 'voice-range') {
      this.voice.setRange(player, msg.m)
      return
    }
    // A busy frame must never swallow sign-out. New proofs use the normal JSON budget.
    if (msg.type === 'creator-key') {
      if (!this.budget(player, 'json') && (msg.creator !== undefined || !player.info.role)) return
      const role = this.roleFor(msg.creator)
      if (this.updateCreator(player, role)) {
        player.profileVersion++
        this.broadcast({ type: 'profile', player: player.info }, peer)
        this.persist()
      }
      if (Number.isSafeInteger(msg.request)) {
        this.sendTo(peer, { type: 'profile', player: player.info, creatorRequest: msg.request })
      }
      return
    }
    if (!this.budget(player, 'json')) return
    switch (msg.type) {
      case 'ping':
        if (typeof msg.t === 'number' && Number.isFinite(msg.t)) this.sendTo(peer, { type: 'pong', t: msg.t, serverTime: this.now() / 1000 })
        break
      case 'arch-clocks':
        this.tellArchClocks(peer, player)
        break
      case 'race-ready':
        if (typeof msg.driving === 'boolean') {
          if (player.raceDriving !== msg.driving || player.inLobby === msg.driving) player.profileVersion++
          player.raceDriving = msg.driving
          player.inLobby = !msg.driving
          if (!msg.driving) this.withdrawRace(player.info.id)
        }
        break
      case 'race': {
        const before = this.race
        this.onRace(player, msg.race)
        // A rejected proposal still needs an acknowledgment, including a null snapshot.
        if (this.race === before) this.sendTo(peer, { type: 'race', race: this.raceView() })
        break
      }
      case 'race-leave':
        if (msg.id === this.race?.id) this.withdrawRace(player.info.id)
        break
      case 'param':
        this.onParam(player, msg.id, msg.value)
        break
      case 'params':
        this.onParams(player, msg.values)
        break
      case 'fire': {
        const actor = this.gearActor(player, msg.bot)
        if (actor) this.onFire(peer, actor, msg.shot)
        break
      }
      case 'hit':
        this.onHit(player, msg.shooter, msg.shot, msg.victim)
        break
      case 'detonate':
        this.onDetonate(player, msg.shooter, msg.shot, msg.at, msg.cause, msg.victim)
        break
      case 'profile':
        this.onProfile(player, msg.kind, msg.colors, msg.name, msg.play, msg.vcfg, msg.trim, msg.skin)
        if (typeof msg.shareLocation === 'boolean') this.onShareLocation(peer, player, msg.shareLocation)
        break
      case 'mute':
        this.onMute(player, msg.id, msg.muted)
        break
      case 'eject':
        this.onEject(peer, player, msg.id, msg.banish)
        break
      case 'report':
        this.onReport(peer, player, msg.id, msg.reason, msg.note)
        break
      case 'bot-traits':
        this.onBotTraits(player, msg.bot, msg.traits)
        break
      case 'bot-kind':
        this.onBotKindChange(player, msg.bot, msg.kind)
        break
      case 'bot-play':
        this.onBotPlay(player, msg.player, msg)
        break
      case 'banishes':
        if (this.mayModerateHere(player)) this.sendTo(peer, { type: 'banishes', list: this.banished.list() })
        break
      case 'unbanish':
        if (this.mayModerateHere(player) && this.banished.lift(msg.ref)) { this.saveBanishes(); this.sendTo(peer, { type: 'banishes', list: this.banished.list() }) }
        break
      case 'unhook': {
        // The grabbed player asks a cord's owner to let go. Only a cord the room last relayed as
        // tied to the sender counts; anything else is ignored quietly, and an owner on an older
        // build that never answers is not an error (its cord's stretch snap still applies).
        // Explore only: in the games a cord on you is part of the play (the hill's holder pulled
        // off), and the counter there is the gear sever rule, not a free cut.
        const owner = typeof msg.from === 'number' ? this.byId(msg.from) : undefined
        if (this.mode !== MODE_EXPLORE || !owner || owner === player || !owner.cordOn || owner.cordTo !== player.info.id) break
        const host = owner.info.bot ? this.byId(this.host) : owner
        const to = host ? this.peerOf(host) : undefined
        if (to) this.sendTo(to, { type: 'unhook', by: player.info.id, owner: owner.info.id })
        break
      }
      case 'ram':
        if (msg.bot === undefined) this.onRam(player, msg.other, msg.push)
        else {
          // A host's bot against another of its bots: only the host can see that contact, and
          // only for two live bots. A bot against a person is reported by the person's client.
          const actor = this.gearActor(player, msg.bot)
          const other = typeof msg.other === 'number' ? this.byId(msg.other) : undefined
          if (actor && actor.info.bot && other?.info.bot) this.onRam(actor, msg.other)
        }
        break
      case 'lock':
        this.onLock(player, msg.locked)
        break
      case 'zone':
        this.onZone(player, msg.zone)
        break
      case 'build':
        this.onBuild(peer, player, msg)
        break
      case 'build-edit':
        this.onBuildEdit(peer, player, msg, data.length)
        break
      case 'reset':
        // Same permission as moving a shared slider.
        if (this.createdWorld && this.players.size > 1) break
        // It takes the ground from under whatever is built here: then only whoever started the world may (#542).
        if (this.buildStands && player.info.id !== this.builderId()) break
        if (!this.locked || player.info.id === this.host) this.resetWorld('host', player.info.id)
        break
      case 'bot':
        this.onBot(player, msg.id, msg.kind, msg.traits, msg.vcfg)
        break
      case 'bot-leave':
        this.onBotLeave(player, msg.bot)
        break
      case 'cord': {
        const actor = this.gearActor(player, msg.bot)
        if (actor) this.onCord(peer, actor, msg.cord)
        break
      }
      case 'yoink': {
        const actor = this.gearActor(player, msg.bot)
        if (actor) this.onYoink(peer, actor, msg.y)
        break
      }
      case 'portal': {
        this.onPortal(peer, player, msg.portal)
        break
      }
      case 'charge': {
        const actor = this.gearActor(player, msg.bot)
        if (actor) this.onCharge(peer, actor, msg.c)
        break
      }
      case 'horn':
        this.onHorn(peer, player, msg)
        break
      case 'creature': {
        const e = decodeCreatureEvent(msg.e)
        if (e && !this.acceptCreature(player, e)) this.sendTo(peer, { type: 'creature-refused', e: encodeCreatureEvent(e) })
        break
      }
      case 'tune':
        this.onTune(player, msg.e)
        break
      case 'voice-ice':
        this.voice.refreshIce(player, msg.gen)
        break
      case 'voice-channel':
        this.voice.setChannel(peer, player, msg.channel)
        break
      case 'chat':
        this.onChat(peer, player, msg.text, msg.bot)
        break
      case 'stuck':
      case 'died': // the name older bundles send
        if (typeof msg.bot === 'number') {
          // Only the host simulates bots, so only the host can say one is stuck.
          const bot = this.bots.get(msg.bot)
          if (bot && player.info.id === this.host) this.onStuck(bot)
        } else {
          this.onStuck(player, msg.type === 'stuck' && msg.held === true)
        }
        break
      case 'freed':
        if (this.koth.out[player.info.id]) {
          logEvent('lava_freed', { room: this.tag, player: player.info.id })
          delete this.koth.out[player.info.id]
          this.broadcastGame(undefined)
        }
        break
      case 'rescued': {
        // Always a bug: a vehicle left the world or its position stopped being a number.
        const now = this.now()
        const rec = this.rescuedAt.get(peer)
        if (rec && now - rec.at < RESCUED_LOG_MS) {
          rec.suppressed++
          break
        }
        const suppressed = rec?.suppressed ?? 0
        this.rescuedAt.set(peer, { at: now, suppressed: 0 })
        console.error(JSON.stringify({
          event: 'rescued',
          room: this.tag,
          player: player.info.id,
          cause: ['fell', 'outside', 'nonfinite', 'underground'].includes(msg.cause) ? msg.cause : 'other',
          ...(suppressed > 0 ? { suppressed } : {}),
        }))
        break
      }
      default:
        if ((msg as { type: string }).type !== 'hello') this.malformed(peer, 'type', data.length)
    }
  }

  /**
   * A message the room cannot read. Logged without its content (it may hold typed text), at
   * most once per connection per MALFORMED_LOG_MS, so a flood costs one line a minute.
   */
  private malformed(peer: Peer, kind: 'state' | 'json' | 'type', bytes: number): void {
    const now = this.now()
    const last = this.malformedAt.get(peer)
    if (last !== undefined && now - last < MALFORMED_LOG_MS) return
    this.malformedAt.set(peer, now)
    console.error(JSON.stringify({ event: 'malformed', room: this.tag, player: this.players.get(peer)?.info.id ?? null, kind, bytes }))
  }

  disconnect(peer: Peer): void {
    this.pending.delete(peer)
    const player = this.players.get(peer)
    if (!player) return
    this.voice.leave(player)
    if (this.rejoinOn() && player.token && !player.heldUntil) {
      this.hold(peer, player)
      return
    }
    this.leave(peer, player)
  }

  // -------------------------------------------------------------------------------------
  // Rejoining as the same player (game.rejoin)
  // -------------------------------------------------------------------------------------
  //
  // A dropped player is not removed at once. Its place is held: it stays in the room, in the
  // list and in every rule exactly as a player whose states have stopped (it cannot be rammed
  // or hold the hill, and "it" moves on after eight seconds), keeping its id, score and host
  // role. If the same tab says hello again with its secret before the hold runs out, it takes
  // the place back and nobody is told anything: to the others it was "not responding" for a
  // moment. If not, it leaves in the ordinary way.

  private rejoinOn(): boolean {
    return this.paramBool(gameRejoin.def)
  }

  /** Keep a dropped player's place. The map key is a stand-in peer that goes nowhere. */
  private hold(peer: Peer, player: Player, until = this.now() + REJOIN_GRACE * 1000): void {
    const wasActive = this.isActive(player, this.now())
    player.heldUntil = until
    player.droppedAt = this.now()
    if (player.session) sessionPaused(player.session, this.now(), true)
    logEvent('place_held', { room: this.tag, player: player.info.id, forMs: until - this.now() })
    player.raceDriving = false
    if (player.info.id === this.host) this.cancelRace('Host disconnected')
    else this.withdrawRace(player.info.id)
    this.rekey(peer, { send() {}, close() {} }, player)
    // Its owner is not there to let go of it: a held place holds no cord, carries nobody and sounds no horn.
    this.dropCord(player)
    this.endHorn(player)
    this.endCarry(player)
    this.clearPortals(player, true)
    // Nor is it there to be pulled or carried: its vehicle is frozen where it was last seen.
    this.releaseTiesTo(player.info.id)
    this.releaseCreatures(player.info.id)
    if (player.info.id === this.host) this.clearBots()
    if ((wasActive && !this.anyActive(this.now())) || (this.rotatingPublic && this.players.size === this.heldCount)) {
      this.activeLeft = true
      this.activeAt = this.now()
    }
    this.persist()
  }

  /**
   * Put a player under another connection without moving it in the room's order: players are
   * kept in join order, which decides who becomes host next. A player not yet in the room is
   * added at the end.
   */
  private rekey(from: Peer, to: Peer, player: Player): void {
    const entries = [...this.players]
    this.players.clear()
    let placed = false
    for (const [peer, p] of entries) {
      if (peer === from) {
        this.players.set(to, player)
        placed = true
      } else this.players.set(peer, p)
    }
    if (!placed) this.players.set(to, player)
  }

  /** A player-created address keeps its own planet even when everyone leaves. */
  private get rotatingPublic(): boolean { return !!this.publicPlanet && !this.createdWorld }

  get publicEmptyUntil(): number {
    return this.rotatingPublic && this.establishedWorld && this.activeLeft && !this.vacant && this.players.size === this.heldCount
      ? this.activeAt + LEFT_RESET_MS : 0
  }

  /** Places whose hold has run out leave for real. Turning the rule off releases them all. */
  private tickHeld(now: number): void {
    const until = this.publicEmptyUntil
    const on = this.rejoinOn()
    for (const [key, p] of [...this.players]) {
      if (p.heldUntil && (!on || now >= p.heldUntil || (until && now >= until))) {
        logEvent('place_expired', { room: this.tag, player: p.info.id, rejoinOn: on })
        this.leave(key, p)
      }
    }
  }

  /** Places being held for dropped players. They count as connections: see connectionCount. */
  get heldCount(): number {
    let n = 0
    for (const p of this.players.values()) if (p.heldUntil) n++
    return n
  }

  /** Latest server ms when any held place expires, or 0 when none are held (#462). */
  get holdDeadline(): number {
    let latest = 0
    for (const p of this.players.values()) if (p.heldUntil > latest) latest = p.heldUntil
    return latest
  }

  /** The held or duplicate-free player this secret belongs to, if any. */
  private heldFor(token: string | null): [Peer, Player] | undefined {
    if (!token) return undefined
    for (const entry of this.players) if (entry[1].token === token && entry[1].heldUntil) return entry
    return undefined
  }

  /**
   * A connected place with this secret whose connection is dead but whose close has not reached
   * us yet: the same page load reconnecting (it knows its old socket is gone), or a place that
   * has said nothing for longer than RESPONDING_MS. A live place reached from another page (a
   * duplicated tab, which shares the secret) is not returned, so two tabs never trade a place.
   */
  private quietFor(token: string | null, page: string | null): [Peer, Player] | undefined {
    if (!token) return undefined
    const now = this.now()
    for (const entry of this.players) {
      const p = entry[1]
      if (p.token !== token || p.heldUntil || p.info.bot) continue
      if ((page && p.page === page) || now - p.lastHeardAt > RESPONDING_MS) return entry
    }
    return undefined
  }

  /** The rejoin secret of a connected player, so a transport can store it with the socket. */
  token(peer: Peer): string | null {
    return this.players.get(peer)?.token ?? null
  }

  pageOf(peer: Peer): string | null {
    return this.players.get(peer)?.page ?? null
  }

  private leave(peer: Peer, player: Player): void {
    this.dropFloeClaims(player.info.id)
    this.endSession(player)
    this.voice.leave(player)
    if (player.info.id === this.host) this.cancelRace('Host disconnected')
    else this.withdrawRace(player.info.id)
    const wasActive = this.isActive(player, this.now())
    const built = this.builderId()
    this.dropCord(player)
    this.endCarry(player)
    this.endHorn(player)
    this.clearPortals(player, true)
    this.players.delete(peer)
    // Ids are handed out again in time, so one that has left stops meaning the builder.
    if (this.builder?.id === player.info.id) this.builder.id = 0
    this.releaseTiesTo(player.info.id)
    this.releaseCreatures(player.info.id)
    if ((wasActive && !this.anyActive(this.now())) || (this.rotatingPublic && !player.heldUntil && this.players.size === this.heldCount)) {
      this.activeLeft = true
      this.activeAt = this.now()
    }
    const id = player.info.id
    delete this.scores[id]
    delete this.koth.out[id]
    this.holdFrac.delete(id)
    this.lastContact.delete(id)
    this.botPlay.delete(id)
    for (const other of this.players.values()) {
      other.shoved.delete(id)
      other.gusted.delete(id)
    }
    if (this.players.size === 0) {
      this.roomMuted.clear()
      this.holdFrac.clear()
      this.lastContact.clear()
      this.botPlay.clear()
      this.koth.out = {}
      // The last player's build leaves with them (#542): whoever comes next must not find a
      // stranger's base, or save it as their own. Its maker keeps it, and brings it back.
      this.dropBuild()
      this.builder = null
    }
    this.broadcast({ type: 'leave', id })
    const now = this.now()
    const hostLeft = this.host === id
    // Players are kept in join order. Prefer the longest-present actively playing human over a
    // held disconnected seat, paused tab, or lobby spectator so a locked room and its bots do not
    // stall behind someone who is away.
    const next = hostLeft ? this.nextHost(now) : undefined
    const nextId = next ? next.info.id : 0
    if (hostLeft) {
      this.host = nextId
      this.hostPausedSince = 0
      this.clearBots()
      if (!next) this.locked = false
    }
    // "It" is a tag role: announce its move only in tag. Prefer an active remaining player over
    // a held, paused, or lobby spectator so Tag does not hand "it" to someone away.
    const wasIt = this.it === id
    const nextIt = wasIt ? this.nextItHolder(now) : 0
    if (wasIt) this.it = nextIt
    if (wasIt && this.mode === MODE_TAG) this.setIt(nextIt, 'leave')
    // Whoever started this world has left for good with nothing built in it: there is no work of theirs
    // to keep safe, so the host starts it afresh. With anything standing, nobody wins it by waiting.
    if (built === id && !this.builderId() && !this.buildStands) this.passToHost()
    // Nobody builds until whoever started this world is back: news of its own only where a new host's does not carry it.
    if (!(hostLeft && next) && this.players.size > 0 && this.builderId() !== built) this.broadcast({ type: 'game', game: this.gameState(), actor: 0 })
    if (hostLeft && next) this.broadcastGame('host', nextId, undefined, { from: id, reason: this.leaving ?? 'left' })
    else if (!wasIt || this.mode !== MODE_TAG) this.persist()
  }

  // -------------------------------------------------------------------------------------
  // Persistence (Durable Object hibernation)
  // -------------------------------------------------------------------------------------

  snapshot(): RoomSnapshot {
    const chime = this.creatures.get(CHIME_KEY)
    const botPlay = this.persistedBotPlay()
    return {
      ...(chime?.e.chimeVehicle && chime.e.end > this.now() / 1000 ? {
        chime: { e: encodeCreatureEvent(chime.e), vehicle: chime.e.chimeVehicle, blocking: chime.blocking },
      } : {}),
      channel: this.worldChannel,
      ...(this.createdWorld ? { createdWorld: this.createdWorld } : {}),
      params: Object.fromEntries(this.values), it: this.it, scores: { ...this.scores }, nextId: this.nextId,
      host: this.host, locked: this.locked, ...(this.builder ? { builder: { ...this.builder } } : {}), ...(this.botTraits.size ? { botTraits: Object.fromEntries(this.botTraits) } : {}), ...(this.botKindOverrides.size ? { botKinds: Object.fromEntries(this.botKindOverrides) } : {}), ...(botPlay ? { botPlay } : {}), zone: this.koth.zone, activeAt: this.activeAt, ...(this.publicEmptyUntil ? { publicEmptyUntil: this.publicEmptyUntil } : {}), vacant: this.vacant, ...(this.clouds ? { clouds: this.clouds } : {}), modes: 2, days: 2, tag: this.tag,
      ...(this.rejoinOn() ? { roster: this.roster() } : {}),
      race: { state: this.race, deadline: this.raceDeadline, cooldownUntil: this.raceCooldownUntil, lastId: this.lastRaceId },
    }
  }

  private roster(): NonNullable<RoomSnapshot['roster']> {
    const at = this.now()
    return [...this.players.values()].filter((p) => p.token).map((p) => ({
      token: p.token!, info: { ...p.info }, at: p.heldUntil ? p.heldUntil - REJOIN_GRACE * 1000 : at, ...(this.isPaused(p) ? { paused: true } : {}),
      ...(p.lastState ? { state: toBase64(encodeStored(p)) } : {}),
      ...(p.session ? { session: sessionSnapshot(p.session, p.droppedAt ?? at) } : {}),
      ...(p.alpineRelief4 ? { alpineRelief4: true as const } : {}),
      ...(p.terrainRevision ? { terrainRevision: p.terrainRevision } : {}),
    }))
  }

  // -------------------------------------------------------------------------------------
  // Launch analytics (server/analytics.ts). Rows only at a session's start and end and at a
  // refusal; the transport's writer bounds them per minute. Which endings write session_end:
  //  - a player leaving, or their held place expiring (leave): written, as of when they left;
  //  - a socket closed as silent (SILENT_MS): it is disconnected, so the same as above;
  //  - a hibernation wake: the session rides in the socket attachment (adopt), so a later
  //    ending writes it;
  //  - a release or reset of the object: the session is in the room's roster (written with the
  //    room, at most PAUSE_PERSIST_MS or ACTIVE_PERSIST_MS behind), so a rejoin continues it
  //    and an expired hold ends it, even after an eviction (endRosterSessions);
  //  - a crash of the object before its roster was ever saved: lost, the session_start stands.
  // -------------------------------------------------------------------------------------

  /** Where a peer came from (the Worker's request.cf codes), before its hello. */
  setGeo(peer: Peer, geo: Geo): void {
    this.geo.set(peer, geo)
  }

  /**
   * The Players today digest the Worker derived from this socket's browser cookie (#759), at
   * connection and again after a wake. It is the player's population key whenever present, so the
   * same browser is one player across reconnects, tabs and Mira's public hosts.
   */
  setPlayersTodayKey(peer: Peer, key: string | null | undefined, automated = false): void {
    if (key) this.todayKeys.set(peer, key)
    if (automated) this.automatedPeers.add(peer)
  }

  /** Whether the page on this socket reported browser automation, for its attachment (#759). */
  automatedOf(peer: Peer): boolean {
    return this.players.get(peer)?.automated === true || this.automatedPeers.has(peer)
  }

  private track(event: EventName, common: Common, extra?: Extra): void {
    try { this.analytics?.(event, common, extra) } catch { /* analytics never affects play */ }
  }

  private beginSession(peer: Peer, player: Player, hello: object): void {
    if (!this.analytics) return
    try {
      const facts = cleanFacts(hello)
      const now = this.now()
      player.session = startSession(now, this.presence().recipeId ?? '', roomKind(this.name), facts, this.geo.get(peer) ?? NO_GEO, player.info.kind)
      this.track('session_start', commonOf(player.session), { quality: facts.quality, ref: facts.ref })
      // One device row per session (shared/gpu.ts, server/analytics.ts cleanDevice), when sent.
      const device = cleanDevice((hello as { dev?: unknown }).dev)
      if (device) this.track('device', commonOf(player.session), device)
    } catch { player.session = null }
  }

  private endSession(player: Player): void {
    const s = player.session
    player.session = null
    if (!s) return
    try { for (const row of endRows(s, player.droppedAt ?? this.now())) this.track(row.event, row.common, row.extra) } catch { /* never affects play */ }
  }

  /** The session's version for a peer (cheap: no copy), or -1 with no session. */
  sessionVersionOf(peer: Peer): number {
    const p = this.players.get(peer)
    return p?.session ? p.sessionVersion ?? 0 : -1
  }

  /** The session a transport keeps with the socket, banked to now (a copy: call only to store it). */
  sessionOf(peer: Peer): { session: SessionRecord; version: number } | null {
    const p = this.players.get(peer)
    return p?.session ? { session: sessionSnapshot(p.session, this.now()), version: p.sessionVersion ?? 0 } : null
  }

  /** Paused: the latest state says so, or before any state since a rebuild, it last did. */
  private isPaused(p: Player): boolean {
    return p.lastState ? Boolean(p.lastState.paused) : Boolean(p.pausedBefore)
  }

  /** Whether this peer's player is paused, for a transport to keep with the socket (adopt). */
  pausedOf(peer: Peer): boolean {
    const p = this.players.get(peer)
    return p ? this.isPaused(p) : false
  }

  /**
   * What a transport keeps with the socket beside `info` so a wake forgets nothing the player
   * changed since hello (#946): a version that moves whenever `info` or the driving word does,
   * and that word itself (undefined until the client has said either way). -1 for no player.
   */
  profileVersionOf(peer: Peer): number {
    return this.players.get(peer)?.profileVersion ?? -1
  }
  drivingOf(peer: Peer): boolean | undefined {
    const p = this.players.get(peer)
    return !p ? undefined : p.raceDriving ? true : p.inLobby ? false : undefined
  }

  /** Base64-encoded last binary vehicle state for hibernation recovery (adopt). */
  stateOf(peer: Peer): string | undefined {
    const p = this.players.get(peer)
    return p?.lastState ? toBase64(encodeStored(p)) : undefined
  }

  /** Client world-generation capabilities for hibernation recovery (adopt). */
  capabilitiesOf(peer: Peer): { alpineRelief4?: true; terrainRevision?: number; buildSync?: true } {
    const p = this.players.get(peer)
    if (!p) return {}
    return {
      ...(p.alpineRelief4 ? { alpineRelief4: true as const } : {}),
      ...(p.terrainRevision ? { terrainRevision: p.terrainRevision } : {}),
      ...(this.buildCapable.get(p) ? { buildSync: true as const } : {}),
    }
  }

  restore(s: RoomSnapshot, storedBuild?: Readonly<Record<string, unknown>>): void {
    this.establishedWorld = true
    if (s.channel === 'beta' || s.channel === 'production') this.worldChannel = s.channel
    this.resetParamValues()
    if (s.chime) {
      const e = agreedCreatureEvent(s.chime.e, s.chime.vehicle)
      const now = this.now() / 1000
      // The final syllable still belongs to the same visit even if too short for a new one.
      if (e?.chimeVehicle && !isBotId(e.who) && e.end > now && e.start <= now + CREATURE_EVENT_WINDOW && creatureTripFits(e)) {
        this.creatures.set(CHIME_KEY, { e, chain: [e], blocking: s.chime.blocking === true })
        this.cooldowns.set(CHIME_KEY, { who: e.who, kind: e.kind, until: e.end + CREATURE_TRIP_LIMITS[e.kind].cooldown })
      }
    }
    // Bots' trait and vehicle overrides live in the room, so they outlast a host change and hibernation.
    for (const [id, traits] of Object.entries(s.botTraits ?? {})) {
      const botId = Number(id)
      if (Number.isInteger(botId) && isBotId(botId) && botId < BOT_ID_BASE + MAX_BOTS && traits && typeof traits === 'object') {
        const cleaned = cleanTraits(traits)
        if (Object.keys(cleaned).length) this.botTraits.set(botId, cleaned)
      }
    }
    for (const [id, rawKind] of Object.entries(s.botKinds ?? {})) {
      const botId = Number(id), kind = cleanBotKind(rawKind)
      if (Number.isInteger(botId) && isBotId(botId) && botId < BOT_ID_BASE + MAX_BOTS && kind) this.botKindOverrides.set(botId, kind)
    }
    this.botPlay.clear()
    if (s.botPlay && typeof s.botPlay === 'object') {
      const nowSec = this.now() / 1000
      for (const [rawId, rawEntry] of Object.entries(s.botPlay)) {
        if (this.botPlay.size >= BOT_PLAY_MAX_ENTRIES) break
        const id = Number(rawId)
        if (!Number.isInteger(id) || id <= 0 || isBotId(id) || !rawEntry || typeof rawEntry !== 'object') continue
        const entry = rawEntry as Partial<StoredBotPlay>
        const stopped = entry.stopped === true
        const played = entry.played === true
        const breaks = typeof entry.breaks === 'number' && Number.isInteger(entry.breaks) ? Math.max(0, Math.min(BOT_PLAY_MAX_BREAKS, entry.breaks)) : 0
        const cooldownUntil = typeof entry.cooldownUntil === 'number' && Number.isFinite(entry.cooldownUntil) && entry.cooldownUntil > nowSec
          ? Math.min(nowSec + BOT_PLAY_COOLDOWN_S, entry.cooldownUntil)
          : undefined
        if (!stopped && !played && !breaks && cooldownUntil === undefined) continue
        this.botPlay.set(id, {
          ...(stopped ? { stopped: true as const } : {}),
          ...(cooldownUntil !== undefined ? { cooldownUntil } : {}),
          ...(played ? { played: true as const } : {}),
          ...(breaks > 0 ? { breaks } : {}),
        })
      }
    }
    if (s.params && typeof s.params === 'object') {
      for (const id in s.params) {
        if (Object.hasOwn(s.params, id)) this.storeParam(id, s.params[id])
      }
    }
    // Older public rooms persisted the generic reset, sometimes with the default look omitted.
    // Preserve other saved worlds, including a host's deliberate edits.
    if (s.params && typeof s.params === 'object' && (s.params['terrain.look'] ?? 0) === 0 && s.params['world.seed'] === 1 && s.params['world.nameSeed'] === 0) {
      this.applyPublicPlanet()
      const storedGravity = s.params[worldGravity.def.id]
      // A generic reset used the registry default, even in a Moon room.
      if (typeof storedGravity === 'number' && Number.isFinite(storedGravity) && storedGravity !== worldGravity.def.default) {
        this.storeParam(worldGravity.def.id, storedGravity)
      }
    }
    // See RoomSnapshot.modes: an old room's Tag was the default, not a choice.
    if (s.modes !== 2 && this.values.get(gameMode.def.id) === MODE_TAG) this.values.set(gameMode.def.id, MODE_EXPLORE)
    // See RoomSnapshot.days: an old room's stopped clock was the default, not a choice.
    if (s.days !== 2 && this.values.get(sunDayLength.def.id) === 0) this.values.delete(sunDayLength.def.id)
    // A record of other sliders than the room's own cannot be this sky's.
    const clouds = cleanCloudRecord(s.clouds, this.now() / 1000), law = this.cloudLaw()
    this.clouds = clouds && law && sameCloudLaw(clouds, law) ? clouds : null
    this.it = typeof s.it === 'number' && Number.isInteger(s.it) && s.it >= 0 ? s.it : 0
    this.scores = {}
    if (s.scores && typeof s.scores === 'object') {
      for (const [rawId, rawScore] of Object.entries(s.scores)) {
        const scoreId = Number(rawId)
        if (Number.isInteger(scoreId) && scoreId > 0 && typeof rawScore === 'number' && Number.isFinite(rawScore) && rawScore >= 0) {
          this.scores[scoreId] = rawScore
        }
      }
    }
    if (typeof s.nextId === 'number' && Number.isInteger(s.nextId) && s.nextId >= 1 && s.nextId <= MAX_PLAYER_ID) {
      this.nextId = Math.max(this.nextId, s.nextId)
    }
    this.host = s.host ?? 0
    this.locked = Boolean(s.locked)
    this.builder = s.builder && Number.isInteger(s.builder.id) && s.builder.id >= 0 && s.builder.id <= MAX_PLAYER_ID ? {
      id: s.builder.id, token: isToken(s.builder.token) ? s.builder.token : null, aid: cleanFacts({ aid: s.builder.aid }).aid || null,
      at: typeof s.builder.at === 'number' && Number.isFinite(s.builder.at) && s.builder.at > 0 ? s.builder.at : 0,
      ...(typeof s.builder.due === 'number' && s.builder.due >= 0 ? { due: s.builder.due } : {}),
    } : null
    this.restoreBuild(storedBuild)
    this.mode = this.paramNumber(gameMode.def)
    this.koth.zone = s.zone ? cleanZone(s.zone) : null
    if (this.mode === MODE_EXPLORE) this.resetRound()
    // A snapshot from before activity was recorded counts as long idle.
    this.activeAt = typeof s.activeAt === 'number' ? s.activeAt : 0
    this.vacant = Boolean(s.vacant)
    // The room was rebuilt from storage with nobody connected: hold a place for everyone who
    // was in it recently, so they come back as themselves and the host and scores stand.
    if (this.rejoinOn() && Array.isArray(s.roster)) {
      const now = this.now()
      for (const entry of s.roster) {
        if (!entry || !isToken(entry.token) || !entry.info || typeof entry.info.id !== 'number') continue
        if (this.byId(entry.info.id)) continue
        if (now - entry.at > REJOIN_GRACE * 1000) {
          // Too old to hold: the player is gone. Its session ends as of the room's last save.
          const ended = cleanSession(entry.session)
          if (ended && this.analytics) try { for (const row of endRows(ended, entry.at)) this.track(row.event, row.common, row.extra) } catch { /* never affects play */ }
          continue
        }
        const player = this.newPlayer({
          ...withoutVcfg(entry.info), role: cleanRole(entry.info.role), score: this.scores[entry.info.id] ?? 0,
          ...vcfgOf(entry.info.vcfg),
          kind: cleanKind(entry.info.kind) ?? 'buggy', colors: cleanColors(entry.info.colors) ?? [...DEFAULT_COLORS],
          trim: cleanTrim(entry.info.trim),
          skin: cleanSkin(entry.info.skin),
        })
        player.token = entry.token
        player.joinedAt = 0
        if (entry.alpineRelief4 === true) player.alpineRelief4 = true
        player.terrainRevision = cleanRevision(entry.terrainRevision)
        if (entry.paused === true) player.pausedBefore = true
        const restoredState = typeof entry.state === 'string' ? decodeStoredBase64(entry.state, entry.info.id) : null
        if (restoredState) {
          player.lastState = restoredState
          player.lastStateAt = entry.at
        }
        // Its session carries on if it rejoins; if not, it ends as of when the room last saved it.
        player.session = cleanSession(entry.session)
        if (player.session) sessionPaused(player.session, entry.at, true)
        this.advanceNextId(entry.info.id)
        this.hold({ send() {}, close() {} }, player, entry.at + REJOIN_GRACE * 1000)
        player.droppedAt = entry.at
      }
    }
    // Rebuilding held players above must not restart the empty countdown.
    if (this.rotatingPublic && s.publicEmptyUntil) {
      this.activeAt = s.publicEmptyUntil - LEFT_RESET_MS
      this.activeLeft = true
    }
    if (s.race) {
      this.race = s.race.state && { ...s.race.state,
        participants: s.race.state.participants.map(p => ({ ...p, name: this.allowedName(p.name, p.id, this.byId(p.id)?.info.role) })),
        winnerName: s.race.state.winnerName ? filterName(s.race.state.winnerName) : null,
      }
      this.raceDeadline = s.race.deadline
      this.raceCooldownUntil = s.race.cooldownUntil
      this.lastRaceId = s.race.lastId
      // Host simulation cannot be reconstructed from a room snapshot.
      this.cancelRace('Room restarted')
      if (this.race && this.raceDeadline <= this.now()) this.race = null
    }
  }

  /** Re-attach a peer that was already joined before the process hibernated. No broadcast. */
  adopt(peer: Peer, info: PlayerInfo, token?: string | null, paused?: boolean, session?: unknown,
    wasInVoice = false, state?: string | null, channel = this.worldChannel, page?: string | null,
    caps?: { alpineRelief4?: boolean; terrainRevision?: number; buildSync?: boolean; heardAt?: number }, driving?: boolean, infoCurrent = false): void {
    this.peerChannels.set(peer, channel)
    const now = this.now()
    // Restore the real last-heard time kept with the socket (#997), falling back to `now` for
    // sockets attached before this release so rolling upgrades never close live connections.
    const heardAt = typeof caps?.heardAt === 'number' && Number.isFinite(caps.heardAt) ? Math.min(now, caps.heardAt) : now
    // After hibernation the room is restored from storage first, which holds a place for
    // everyone on its roster, and then the sockets that are still connected are adopted. A
    // connected player is not absent: it takes its held place, it is not added beside it.
    const adoptedState = typeof state === 'string' ? decodeStoredBase64(state, info.id) : null
    for (const [key, held] of this.players) {
      if (!held.heldUntil || held.info.id !== info.id) continue
      this.rekey(key, peer, held)
      held.heldUntil = 0
      held.lastHeardAt = heardAt
      this.voice.restoreState(peer, held, wasInVoice)
      if (isToken(token)) held.token = token
      held.page = isToken(page) ? page : null
      if (caps?.alpineRelief4) held.alpineRelief4 = true
      if (caps?.buildSync) this.buildCapable.set(held, true)
      if (caps?.terrainRevision !== undefined) held.terrainRevision = cleanRevision(caps.terrainRevision)
      if (paused !== undefined) held.pausedBefore = paused
      if (adoptedState && (!held.lastState || adoptedState.t >= held.lastState.t)) {
        held.lastState = adoptedState
        held.lastStateAt = heardAt
      }
      held.droppedAt = undefined
      // The socket's copy is written with the very message that changed it; the roster only at
      // the room's next save. What the player set themselves comes from the socket (#946), but
      // only from a socket known to be kept current (`infoCurrent`: its attachment carries a
      // profile version). One written before that was kept is as old as the hello, and must
      // not undo a vehicle swap the roster saved.
      if (infoCurrent) {
        held.info.kind = cleanKind(info.kind) ?? held.info.kind
        const heldVcfg = vcfgOf(info.vcfg).vcfg
        if (heldVcfg) held.info.vcfg = heldVcfg; else delete held.info.vcfg
        held.info.colors = cleanColors(info.colors) ?? held.info.colors
        const heldSkin = cleanSkin(info.skin)
        if (heldSkin) held.info.skin = heldSkin; else delete held.info.skin
        const heldTrim = cleanTrim(info.trim)
        if (heldTrim) held.info.trim = heldTrim; else delete held.info.trim
        if (this.nameAllowed(info.name, held.info.role)) held.info.name = info.name
        if (info.play === false) held.info.play = false; else delete held.info.play
      }
      if (driving !== undefined) { held.raceDriving = driving; held.inLobby = !driving }
      const kept = cleanSession(session)
      if (kept) held.session = kept
      else if (held.session) sessionPaused(held.session, now, this.isPaused(held))
      return
    }
    const full: PlayerInfo = {
      ...withoutVcfg(info), role: cleanRole(info.role), score: this.scores[info.id] ?? info.score ?? 0,
      ...vcfgOf(info.vcfg),
      kind: cleanKind(info.kind) ?? 'buggy', colors: cleanColors(info.colors) ?? [...DEFAULT_COLORS],
      trim: cleanTrim(info.trim),
      skin: cleanSkin(info.skin),
    }
    const player = this.newPlayer(full)
    // Not a new arrival: waking from hibernation must not make a parked room look active.
    player.joinedAt = 0
    player.lastHeardAt = heardAt
    if (caps?.alpineRelief4) player.alpineRelief4 = true
    if (caps?.buildSync) this.buildCapable.set(player, true)
    if (caps?.terrainRevision !== undefined) player.terrainRevision = cleanRevision(caps.terrainRevision)
    this.voice.restoreState(peer, player, wasInVoice)
    player.token = isToken(token) ? token : null
    player.page = isToken(page) ? page : null
    player.pausedBefore = paused === true
    // Said before the sleep and kept with the socket: the client says it again only on a change.
    if (driving !== undefined) { player.raceDriving = driving; player.inLobby = !driving }
    if (adoptedState) {
      player.lastState = adoptedState
      player.lastStateAt = heardAt
    }
    // The session kept with the socket (a hibernation wake); none from an older attachment.
    player.session = cleanSession(session)
    this.players.set(peer, player)
    this.advanceNextId(info.id)
  }

  /** Player info for a peer, so a transport can store it alongside the socket. */
  info(peer: Peer): PlayerInfo | undefined {
    return this.players.get(peer)?.info
  }

  // -------------------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------------------

  private onHello(peer: Peer, msg: Extract<ClientMessage, { type: 'hello' }>, requireOccupied: boolean): void {
    if (msg.v !== PROTOCOL_VERSION) {
      this.sendTo(peer, { type: 'error', message: `protocol ${msg.v} not supported, server speaks ${PROTOCOL_VERSION}` })
      this.pending.delete(peer)
      peer.close(4000, 'protocol')
      return
    }
    // A clean departure has no held player. Its world still belongs to the room until tickIdle.
    const bringsWorld = this.rotatingPublic
      ? this.players.size === 0 && !this.publicEmptyUntil
      : this.players.size === 0 || this.vacant
    const alpinePublic = this.publicPlanet?.id === 'alpine'
    const establishedAlpine = alpinePublic && this.establishedWorld
    const reliefId = 'terrain.alpineRelief', sierraRelief = ALPINE_SIERRA_SETTINGS[reliefId]
    const currentVersion = this.alpineVersion(id => this.values.get(id))
    const currentSierra = currentVersion === sierraRelief
    const proposal = msg.alpineCreation
    const namedProposal = !this.publicPlanet && this.kind() !== 'public' && proposal && typeof proposal === 'object' ? proposal : null
    const namedSierra = namedProposal && this.alpineVersion(id => this.validateParam(id, namedProposal[id])) === sierraRelief ? namedProposal : null
    const incoming = namedSierra ?? (msg.params && typeof msg.params === 'object' ? msg.params : null)
    const supplied = (id: string) => incoming && Object.hasOwn(incoming, id) ? this.validateParam(id, incoming[id]) : undefined
    const requestedRelief = supplied(reliefId)
    const freshSierra = alpinePublic && !this.establishedWorld
      && (requestedRelief === undefined || requestedRelief === sierraRelief)
    const peerChannel = this.peerChannels.get(peer) ?? this.worldChannel
    const freshChannel = bringsWorld && peerChannel !== this.worldChannel
    const sparse = freshChannel || msg.sparseWorld === true
    const alpine = establishedAlpine ? this.alpinePublicSettings() : null
    const planet = this.publicPlanet
    const look = supplied('terrain.look')
    const wrongPlanet = planet && look !== undefined && look !== planet.values['terrain.look']
    const seed = supplied('world.seed'), nameSeed = supplied('world.nameSeed')
    // The first visitor proposes only the pair. The room still owns the biome and Alpine revision.
    const preview = planet && this.rotatingPublic && !wrongPlanet && typeof seed === 'number'
      && typeof nameSeed === 'number' && nameSeed > 0
      && !(seed === canonicalSeed(planet.id) && nameSeed === canonicalNameSeed(planet.id))
      ? { seed, nameSeed } : undefined
    const acceptsIncoming = (id: string) => {
      const identity = id === 'world.seed' || id === 'world.nameSeed' || recipeKeys.has(id)
      if (planet && (id === 'world.seed' || id === 'world.nameSeed')) return false
      // A world starts closed: only its builder's own word, once it is theirs, opens it to everyone (onParam).
      return !BUILDER_PARAMS.has(id) && !((this.createdWorld || freshSierra) && (identity || id === 'terrain.look'))
        && !(alpine && Object.hasOwn(alpine, id)) && !(wrongPlanet && identity)
    }
    const proposedVersion = this.alpineVersion(id => {
      if (freshSierra && Object.hasOwn(ALPINE_SIERRA_SETTINGS, id)) return ALPINE_SIERRA_SETTINGS[id]
      if (alpine && Object.hasOwn(alpine, id)) return this.validateParam(id, alpine[id])
      const value = acceptsIncoming(id) ? supplied(id) : undefined
      return value ?? (sparse ? planet?.values[id] ?? this.paramDefault(id) : this.values.get(id))
    })
    // Idle rooms can still have parked players. A join reset would give an older
    // client different ground, so welcome the visitor into the existing world.
    const keepTerrain = (this.establishedWorld && (currentVersion > 0 || namedProposal !== null))
      || (bringsWorld && proposedVersion === sierraRelief && !this.allPlayersSupportSierra())
    // A dropped player coming back for its held place: the same player carries on. So does
    // one whose hello beats the server's notice of its old connection closing (common on the
    // public address): that place is still "connected" but has gone quiet, and is taken over.
    const token = isToken(msg.resume) ? msg.resume : null
    const page = isToken(msg.page) ? msg.page : null
    // A person banished from this world (server/banish.ts) is told so and turned away.
    const aid = cleanFacts(msg).aid || undefined
    const ban = this.banished.find(aid, token)
    if (ban) {
      this.sendTo(peer, { type: 'ejected', by: 0, banish: ban.choice ?? (ban.until === null ? 'permanent' : '24h'), seconds: ban.until === null ? null : Math.ceil((ban.until - this.now()) / 1000) })
      this.pending.delete(peer)
      peer.close(CLOSE_EJECTED, 'ejected')
      return
    }
    const held = this.rejoinOn() ? this.heldFor(token) ?? this.quietFor(token, page) : undefined
    if (!held && requireOccupied && this.players.size === this.heldCount) {
      this.pending.delete(peer)
      peer.close(CLOSE_ROOM_UNAVAILABLE, 'room unavailable')
      return
    }
    const wouldBringSierra = !held && bringsWorld && !keepTerrain && proposedVersion === sierraRelief
    if (msg.alpineRelief4 !== true && (currentSierra || wouldBringSierra)) {
      this.sendTo(peer, { type: 'error', message: 'protocol update required for Alpine relief 4' })
      this.pending.delete(peer)
      peer.close(4000, 'protocol')
      return
    }
    // A world built at a later terrain revision than this client knows would give it different ground and
    // scenery. A world this join creates afresh is stamped at the client's revision instead (stampRevision).
    const clientRevision = terrainRevisionOf(msg)
    const keepsStoredWorld = !(bringsWorld && !keepTerrain && (incoming || freshChannel || this.createdWorld || freshSierra))
    if (keepsStoredWorld && clientRevision < this.storedRevision()) {
      this.sendTo(peer, { type: 'error', message: 'protocol update required for this terrain revision' })
      this.pending.delete(peer)
      peer.close(4000, 'protocol')
      return
    }
    // Proved afresh on every hello, a rejoin included: a held place does not pass the role on.
    const role = this.roleFor(msg.creator)
    if (held) {
      const [key, player] = held
      player.alpineRelief4 = msg.alpineRelief4 === true ? true : undefined
      player.terrainRevision = clientRevision
      if (aid && !player.populationKey) player.populationKey = sha256Hex(`lobby-browser:${aid}`)
      player.automated = (msg as { auto?: unknown }).auto === 1
      this.pending.delete(peer)
      this.voice.leave(player)
      // A new page load numbers its shots from 1 again; the same page's reconnect counts on.
      if (!page || player.page !== page) this.forgetShots(player)
      this.rekey(key, peer, player)
      // The replaced connection, if it was still open, is closed. Its close arrives with a
      // peer that no longer has a place, so it does nothing: no hold, no leave, no new host.
      if (!player.heldUntil) key.close(CLOSE_REPLACED, 'replaced')
      // What the client saw when its previous socket died (shared/protocol.ts DropReport): a
      // handful of numbers and short enums, cleaned, so a quiet rejoin can be explained.
      const drop = cleanDropReport((msg as { drop?: unknown }).drop)
      logEvent('rejoin', { room: this.tag, player: player.info.id, from: player.heldUntil ? 'held' : 'quiet', ...(drop ? Object.fromEntries(Object.entries(drop).map(([k, v]) => [`drop${k[0].toUpperCase()}${k.slice(1)}`, v])) : {}) })
      player.heldUntil = 0
      if (this.rotatingPublic) this.activeLeft = false
      player.droppedAt = undefined
      if (player.session) {
        player.session.rejoins++
        // The drop stopped the active clock; restart it from the player's actual pause state
        // (a state equal to the last one before the drop would never restart it).
        sessionPaused(player.session, this.now(), this.isPaused(player))
        player.sessionVersion = (player.sessionVersion ?? 0) + 1
      }
      if (msg.play === false) player.info.play = false
      else delete player.info.play
      player.profileVersion++
      player.page = page
      if (this.updateCreator(player, role)) {
        this.broadcast({ type: 'profile', player: player.info }, peer)
      }
      player.lastHeardAt = this.now()
      player.joinedAt = this.now()
      player.windowStart = this.now()
      player.stateCount = player.jsonCount = 0
      this.buildCapable.set(player, msg.buildSync === 1)
      this.buildInbox.delete(player)
      this.welcome(peer, player, msg.largeWelcome === true, msg.sparseWorld === true)
      this.persist()
      return
    }
    if (this.players.size >= this.maxPlayers) {
      // Launch analytics: a refusal is a handoff into a parallel universe for current clients.
      this.track('room_full', { ...commonOfHello(msg, this.geo.get(peer) ?? NO_GEO), recipe: this.presence().recipeId ?? '', roomKind: roomKind(this.name) })
      // An overflow public room ("lobby#2" or "public-alpine#2") names itself, for a client's one retry (full=).
      this.sendTo(peer, { type: 'error', message: 'room is full', ...(this.name.includes('#') ? { room: this.name } : {}) })
      this.pending.delete(peer)
      peer.close(CLOSE_FULL, 'full')
      return
    }
    this.pending.delete(peer)

    const firstPublic = this.rotatingPublic && bringsWorld
    const adoptPreview = () => {
      if (!firstPublic || !preview) return
      this.storeParam('world.seed', preview.seed)
      this.storeParam('world.nameSeed', preview.nameSeed)
    }
    // The first player into an empty room brings the world, as the host did in the original.
    // So does the first into a room reset for idleness; parked players there are told.
    let startsWorld = this.players.size === 0
    if (bringsWorld && !keepTerrain && (incoming || freshChannel || this.createdWorld || freshSierra)) {
      const prevValues = this.players.size > 0 ? new Map(this.values) : null
      this.worldChannel = peerChannel
      if (sparse) {
        // A created address retains the room's gravity and name when a first socket joins after restore.
        const own = this.createdWorld ? [worldGravity.def.id, 'world.nameSeed'].map(id => [id, this.values.get(id)] as const) : []
        this.resetParamValues()
        this.applyPublicPlanet()
        for (const [id, value] of own) if (value !== undefined) this.storeParam(id, value)
      }
      for (const id in incoming ?? {}) {
        if (!incoming || !Object.hasOwn(incoming, id) || !acceptsIncoming(id)) continue
        if (id === voiceOn.def.id && this.players.size > 0) continue
        // Frozen protocol-2 clients send Tag as a default, not an explicit choice.
        // They can still choose Tag later through the existing param message.
        const value = incoming?.[id]
        if (id === gameMode.def.id && msg.modes !== 2 && value === MODE_TAG) continue
        this.storeParam(id, value)
      }
      adoptPreview()
      if (alpine || freshSierra) {
        const values = alpine ?? { ...ALPINE_SIERRA_SETTINGS, [sunDayLength.def.id]: this.paramDefault(sunDayLength.def.id) }
        for (const [id, value] of Object.entries(values)) this.storeParam(id, value)
      }
      // A world created by this join is stamped no later than the creating client (and any parked players) can build.
      if (!alpine) this.stampRevision(Math.min(clientRevision, this.lowestRevision()))
      const mode = this.paramNumber(gameMode.def)
      if (mode !== this.mode) {
        this.mode = mode
        this.resetRound()
        logEvent('mode', { room: this.tag, mode, by: 0, via: 'join' })
      }
      this.vacant = false
      startsWorld = true
      if (this.players.size > 0) this.broadcastReset('join', 0, prevValues)
    } else if (bringsWorld && incoming && !namedSierra && this.establishedWorld && currentVersion > 0) {
      // A versioned Alpine room keeps its own ground, so the block above is skipped whole. But
      // the first player into it still brings everything that is not ground, as on every other
      // planet: an idle reset put gravity, sea, sky, weather and game settings at their defaults,
      // and a host returning from a slow reload offers theirs back (#973). The seed, the
      // terrain settings and the name stay the room's.
      const prevValues = this.players.size > 0 ? new Map(this.values) : null
      adoptPreview()
      let changed = !!(firstPublic && preview)
      const accepts = (id: string) => {
        const identity = id === 'world.seed' || id === 'world.nameSeed' || recipeKeys.has(id)
        return !BUILDER_PARAMS.has(id) && !(this.createdWorld && (identity || id === 'terrain.look'))
          && !(wrongPlanet && identity)
          && !(alpine && (!this.vacant || wrongPlanet) && Object.hasOwn(alpine, id))
      }
      if (sparse && this.vacant && !this.createdWorld && !wrongPlanet && supplied('terrain.kind') === KIND_ALPINE) {
        for (const p of registry.all()) {
          const id = p.def.id
          if (p.def.scope !== 'world' || TERRAIN_PARAM_IDS.has(id) || id === 'world.nameSeed' || !accepts(id)) continue
          if (id === voiceOn.def.id && this.players.size > 0) continue
          if (id === gameMode.def.id && msg.modes !== 2) continue
          if (Object.hasOwn(incoming, id)) continue
          const fallback = defaultForChannel(p.def, this.worldChannel)
          if (this.values.get(id) !== fallback) {
            this.values.set(id, fallback)
            changed = true
          }
        }
      }
      for (const id in incoming) {
        if (!Object.hasOwn(incoming, id) || TERRAIN_PARAM_IDS.has(id) || id === 'world.nameSeed' || !accepts(id)) continue
        if (id === voiceOn.def.id && this.players.size > 0) continue
        const value = incoming[id]
        if (id === gameMode.def.id && msg.modes !== 2 && value === MODE_TAG) continue
        const before = this.values.get(id)
        this.storeParam(id, value)
        if (this.values.get(id) !== before) changed = true
      }
      if (changed) {
        const mode = this.paramNumber(gameMode.def)
        if (mode !== this.mode) {
          this.mode = mode
          this.resetRound()
          logEvent('mode', { room: this.tag, mode, by: 0, via: 'join' })
        }
        if (this.players.size > 0) this.broadcastReset('join', 0, prevValues)
      }
    }
    if (keepTerrain || this.rotatingPublic) this.vacant = false
    if (this.rotatingPublic) {
      this.activeLeft = false
      this.activeAt = this.now()
    }
    this.establishedWorld = true

    const used = new Set([...this.players.values()].map((p) => p.info.slot))
    let slot = 0
    while (used.has(slot)) slot++
    const id = this.allocatePlayerId()
    const info: PlayerInfo = {
      id, name: this.uniqueName(this.allowedName(cleanName(msg.name, id), id, role)), slot, score: 0,
      ...(role ? { role } : {}),
      kind: cleanKind(msg.kind) ?? 'buggy',
      ...vcfgOf(msg.vcfg),
      colors: cleanColors(msg.colors) ?? [...DEFAULT_COLORS],
      // The trim colour only when chosen (issue 529): absent is gloss black, for every client.
      ...(cleanSkin(msg.skin) ? { skin: cleanSkin(msg.skin) } : {}),
      ...(cleanTrim(msg.trim) ? { trim: cleanTrim(msg.trim) } : {}),
      // Only a deliberate no is carried: absent means the bots may play.
      ...(msg.play === false ? { play: false } : {}),
      ...deviceOf(msg),
      ...(msg.shareLocation !== false ? locationOf(this.geo.get(peer)) : {}),
    }
    const player = this.newPlayer(info)
    player.alpineRelief4 = msg.alpineRelief4 === true ? true : undefined
    player.terrainRevision = clientRevision
    player.aid = aid
    if ((msg as { auto?: unknown }).auto === 1) player.automated = true
    player.shareLocation = msg.shareLocation !== false
    // Two connections must never share a secret (a duplicated tab copies it): the second is
    // an ordinary new player with none.
    player.token = token && ![...this.players.values()].some((p) => p.token === token) ? token : null
    player.page = player.token ? page : null
    // Muted for everyone earlier in this room's life: a reload or a fresh tab does not lift it.
    if (this.mutedKeys(player).some(k => this.roomMuted.has(k))) player.info.muted = true
    // Humans take priority over bots: keep total vehicles (players + bots) within maxPlayers.
    this.trimBotsToCap(this.players.size + 1)
    const builderBefore = this.builderId()
    this.players.set(peer, player)
    this.scores[info.id] = 0
    this.beginSession(peer, player, msg)
    const theirs = { id: info.id, token: player.token, aid: aid ?? null, at: this.now() }
    if (startsWorld) {
      // Closed again, whoever opened it before: a room keeps its settings for a while after the last player leaves.
      for (const id of BUILDER_PARAMS) this.storeParam(id, this.paramDefault(id))
      this.builder = msg.startedWorld === false ? { id: 0, token: null, aid: null, at: this.now(), due: this.now() + BUILDER_RETURN_MS } : theirs
      this.dropBuild()
    } else if (msg.startedWorld === true && this.builder?.due !== undefined && !this.buildStands) this.builder = theirs
    // Their word on who else may build was given in the room they were dropped from, and holds here.
    const said = msg.startedWorld === true && this.builderId() === info.id
      ? [...BUILDER_PARAMS].filter(id => supplied(id) !== undefined && supplied(id) !== this.values.get(id)) : []
    for (const id of said) this.storeParam(id, supplied(id))
    // Whoever builds here may have changed with this arrival: the player who started the world is
    // back in a new tab, or this join starts a world afresh. The newcomer's welcome says so; the
    // others are told below, once they know the newcomer.
    const builderNow = this.builderId()

    if (!this.it || !this.byId(this.it)) this.it = info.id
    if (!this.host || !this.byId(this.host)) {
      // The stored host is not here: the room was rebuilt from storage with nobody connected
      // (a deploy or a restart reset it). Whoever returns first becomes host, and a lock the
      // old host set does not carry over to them: the old host may be seconds behind.
      if (this.host) this.locked = false
      this.host = info.id
    }
    // Scores for players who are no longer in the room (the same rebuild) are not kept.
    for (const old in this.scores) if (!this.byId(Number(old))) delete this.scores[old]

    this.buildCapable.set(player, msg.buildSync === 1)
    this.welcome(peer, player, msg.largeWelcome === true, msg.sparseWorld === true)
    logEvent('hello', { room: this.tag, player: info.id, bot: false, players: this.players.size, host: this.host === info.id })
    this.broadcast({ type: 'join', player: info }, peer)
    for (const id of said) this.broadcast({ type: 'param', id, value: this.values.get(id)!, from: info.id }, peer)
    if (builderNow !== builderBefore && this.players.size > 1) this.broadcast({ type: 'game', game: this.gameState(), actor: 0 }, peer)
    // Being "it" by default is news only while a game of tag is on.
    this.broadcast({ type: 'game', game: this.gameState(), event: this.mode === MODE_TAG && this.it === info.id ? 'default' : undefined, actor: this.mode === MODE_TAG ? this.it : 0 })
    this.persist()
  }

  /** Tell a player who it is and what the room holds, and where everyone else is. */
  private welcome(peer: Peer, player: Player, largeWelcome: boolean, sparseWorld: boolean): void {
    // Whoever comes into an empty room may have brought other weather with them.
    const law = this.cloudLaw()
    if (this.clouds && !(law && sameCloudLaw(this.clouds, law))) this.forgetClouds()
    const entries = sparseWorld ? [...this.values].filter(([id, value]) => {
      const def = registry.get(id)?.def
      return !def || defaultForChannel(def, this.worldChannel) !== value
    }) : this.values
    const welcome: Extract<ServerMessage, { type: 'welcome' }> = {
      type: 'welcome',
      v: PROTOCOL_VERSION,
      ...(player.alpineRelief4 ? { alpineRelief4: true as const } : {}),
      id: player.info.id,
      slot: player.info.slot,
      room: this.name,
      players: this.playerList(),
      params: Object.fromEntries(entries),
      game: this.gameState(),
      serverTime: this.now() / 1000,
      clouds: this.clouds,
      race: this.raceView(),
      botRams: true,
      chargeAim: true,
      paramBatch: true,
      creatorSync: this.devOpenPortalCreator ? 'local' : 'strict',
      horn: true,
      ...(this.askClock && this.kind() !== 'public' ? { archClocks: true as const } : {}),
      tunes: true,
      creatures: this.liveCreatures(),
      chimeVehicle: this.creatures.get(CHIME_KEY)?.e.chimeVehicle,
      portalSync: true,
      portals: this.livePortals(),
      floes: true,
      roomKind: this.kind(),
      ...(this.botTraits.size ? { botTraits: Object.fromEntries(this.botTraits) } : {}),
      ...(this.botKindOverrides.size ? { botKinds: Object.fromEntries(this.botKindOverrides) } : {}),
      botPlay: this.liveBotPlay(),
      ...(this.voice.configured ? { voice: true as const } : {}),
      ...(this.reportSender ? { canReport: true as const } : {}),
      ...(this.buildCapable.get(player) ? { buildSync: true as const, ...(this.build ? { buildWorld: this.build.w } : {}) } : {}),
    }
    const text = JSON.stringify(welcome)
    if (largeWelcome || text.length <= MAX_JSON_BYTES) peer.send(text)
    else {
      // Frozen clients discard a whole welcome above 8192 characters. Deliver the
      // local seat first, followed by the remaining state using messages they know.
      // Only current clients read animals' trips, and they all take the large welcome.
      const savedPortals = welcome.portals ?? []
      delete welcome.creatures
      delete welcome.chimeVehicle
      delete welcome.portals
      delete welcome.botPlay
      delete welcome.clouds
      const others = welcome.players.filter(p => p.id !== welcome.id)
      welcome.players = [player.info]
      const settings = welcome.params
      const sendSettings = JSON.stringify(welcome).length > MAX_JSON_BYTES
      if (sendSettings) welcome.params = {}
      const race = welcome.race
      const sendRace = JSON.stringify(welcome).length > MAX_JSON_BYTES
      if (sendRace) welcome.race = null
      this.sendTo(peer, welcome)
      if (sendSettings) for (const [id, value] of Object.entries(settings)) this.sendTo(peer, { type: 'param', id, value, from: this.host })
      for (const p of others) this.sendTo(peer, { type: 'profile', player: p })
      if (sendRace) this.sendTo(peer, { type: 'race', race: race ?? null })
      for (const e of savedPortals) this.sendTo(peer, { type: 'portal', from: e.from, portal: { slot: e.slot, p: e.p, n: e.n, up: e.up } })
    }
    this.sendBuild(peer, player)
    this.voice.welcome(peer)
    // Show the newcomer where everyone already is, even players and bots standing still.
    for (const other of this.players.values()) {
      if (other !== player && other.lastState) peer.send(encodeStored(other))
    }
    for (const bot of this.bots.values()) {
      if (bot.lastState) peer.send(encodeStored(bot))
    }
    // And how every floe somebody is standing on rides and leans (#1019).
    for (const bytes of this.liveFloes()) peer.send(bytes)
  }

  // -------------------------------------------------------------------------------------
  // Ice floes (#1019)
  // -------------------------------------------------------------------------------------
  //
  // A loaded floe is simulated by one client, its claimant: the first to send its record. The
  // room relays the claimant's records to everyone else and drops anyone else's, so two clients
  // can never both drive one floe. A claim ends when its claimant leaves, drops (a held place
  // counts as gone), says nothing for FLOE_CLAIM_MS, or sends the floe level and still. The next
  // client with a vehicle on that floe then claims it and carries on from the state everyone
  // already holds, so nothing jumps. The room keeps no terrain and judges no physics: it clamps
  // (decodeFloe), limits the rate, and remembers the latest record for late joiners.

  /** Live claims by floe: who simulates it, when it last spoke, its latest record, and its rate window. */
  private readonly floeClaims = new Map<number, { by: number; at: number; bytes: Uint8Array; windowStart: number; count: number }>()
  /** Records taken from each player this second, across all floes. */
  private readonly floeBudgets = new Map<number, { windowStart: number; count: number }>()

  /** True while `id` is a present, connected player: a held place cannot hold a floe. */
  private floeClaimantPresent(id: number): boolean {
    for (const p of this.players.values()) if (p.info.id === id) return !p.heldUntil
    return false
  }

  /** False only for a record the room cannot read. */
  private onFloeState(player: Player, bytes: Uint8Array): boolean {
    if (bytes.byteLength !== FLOE_BYTES) return false
    const record = decodeFloe(bytes)
    if (!record) return false
    if (player.heldUntil) return true
    const now = this.now(), id = player.info.id
    // One player's share of the room's work, whatever floes it names.
    let budget = this.floeBudgets.get(id)
    if (!budget) this.floeBudgets.set(id, budget = { windowStart: now, count: 0 })
    if (now - budget.windowStart >= 1000) { budget.windowStart = now; budget.count = 0 }
    if (++budget.count > FLOE_STATES_PER_PLAYER) return true
    if (Math.abs(record.t * 1000 - now) > FLOE_CLOCK_OFF_MS) return true
    let claim = this.floeClaims.get(record.floe)
    if (claim && claim.by !== id && now - claim.at < FLOE_CLAIM_MS && this.floeClaimantPresent(claim.by)) return true
    if (!claim || claim.by !== id) {
      claim = { by: id, at: now, bytes: new Uint8Array(FLOE_BYTES), windowStart: now, count: 0 }
      this.floeClaims.set(record.floe, claim)
    }
    if (now - claim.windowStart >= 1000) { claim.windowStart = now; claim.count = 0 }
    if (++claim.count > FLOE_STATES_PER_SECOND) return true
    claim.at = now
    // Re-encoded from the cleaned record with the sender's id: what is relayed is what was clamped.
    record.id = id
    encodeFloe(record, claim.bytes)
    const out = claim.bytes.slice()
    for (const [peer, other] of this.players) if (other !== player) peer.send(out)
    // Level and still: the floe is let go, and nobody new needs to be told about it.
    if (record.s.every(v => Math.abs(v) < 1e-3)) this.floeClaims.delete(record.floe)
    return true
  }

  /** Forget every floe `id` was simulating (it left, or its place is only held). */
  private dropFloeClaims(id: number): void {
    for (const [floe, claim] of this.floeClaims) if (claim.by === id) this.floeClaims.delete(floe)
    this.floeBudgets.delete(id)
  }

  /** The latest record of every floe with a live claim, for a newcomer. Stale claims are dropped here. */
  private liveFloes(): Uint8Array[] {
    const now = this.now(), out: Uint8Array[] = []
    for (const [floe, claim] of this.floeClaims) {
      if (now - claim.at >= FLOE_CLAIM_MS || !this.floeClaimantPresent(claim.by)) this.floeClaims.delete(floe)
      else out.push(claim.bytes.slice())
    }
    return out
  }

  /** False only for a state the room cannot read (wrong size, undecodable). */
  private onState(player: Player, bytes: Uint8Array): boolean {
    if (bytes.byteLength !== STATE_BYTES) return false
    const state = decodeState(bytes)
    if (!state) return false
    if (state.bot) {
      this.onBotState(player, state, bytes)
      return true
    }
    if (!this.budget(player, 'state')) return true
    state.id = player.info.id
    const wasPaused = this.isPaused(player)
    player.lastState = state
    player.lastStateAt = this.now()
    this.voice.moved()
    // Pausing or resuming is kept with the room's roster, so a rebuilt room counts this player
    // right before their next state (see pausedOf); written lazily, see PAUSE_PERSIST_MS.
    if (Boolean(state.paused) !== wasPaused && player.token && this.rejoinOn()) this.pauseUnsaved = true
    if (Boolean(state.paused) !== wasPaused && player.session) {
      sessionPaused(player.session, this.now(), Boolean(state.paused))
      player.sessionVersion = (player.sessionVersion ?? 0) + 1
    }
    if (this.pauseUnsaved && this.now() - this.activePersistedAt >= PAUSE_PERSIST_MS) this.persist()
    // Sessions (launch analytics) ride in the roster: keep it at most ACTIVE_PERSIST_MS behind
    // while anyone plays, in every mode (tickIdle's write runs only on a room's clock).
    // Cost, new write load: an Explore room with one player for an hour writes its snapshot
    // at most 120 times (one per ACTIVE_PERSIST_MS, sharing that clock with the pause and
    // activity writes, so never more than two a minute in all). Each write is one storage put
    // of the snapshot: about 4 to 5 KB (some 150 world settings at about 23 bytes each, plus
    // about 600 bytes per roster entry with its session), so roughly 0.5 to 0.6 MB an hour.
    else if (this.analytics && this.rejoinOn() && this.now() - this.activePersistedAt >= ACTIVE_PERSIST_MS) this.persist()
    const speed = leewaySpeed(state.v)
    if (speed >= player.fast || player.lastStateAt - player.fastAt > SHOVE_SPEED_MEMORY_MS) {
      player.fast = speed
      player.fastAt = player.lastStateAt
    }
    // Copy before stamping: the transport may reuse its buffer.
    const out = bytes.slice()
    stampStateId(out, player.info.id)
    for (const [peer, other] of this.players) if (other !== player) peer.send(out)
    return true
  }

  private maxBotsAllowed(players = this.players.size): number {
    return Math.max(0, this.maxPlayers - players)
  }

  private trimBotsToCap(players = this.players.size): void {
    const allowed = this.maxBotsAllowed(players)
    while (this.bots.size > allowed) {
      let highest = -1
      for (const id of this.bots.keys()) if (id > highest) highest = id
      const bot = this.bots.get(highest)
      if (!bot) break
      this.removeBot(highest, bot)
      this.botKinds.delete(highest)
    }
  }

  /** Only the host simulates bots, so only the host may speak for them. */
  private onBotState(sender: Player, state: WireState, bytes: Uint8Array): void {
    if (sender.info.id !== this.host || !isBotId(state.id)) return
    let bot = this.bots.get(state.id)
    if (!bot) {
      if (this.bots.size >= this.maxBotsAllowed()) return
      const n = state.id - BOT_ID_BASE
      bot = this.newPlayer({ id: state.id, name: `Bot ${n + 1}`, slot: -1, score: 0, ...this.botBuild(state.id), colors: ['#3a3f47', '#ffb000'], bot: true, ...this.effectiveTraits(state.id) })
      // Bots appear and vanish with a slider; they do not get a newcomer's grace period.
      bot.lastTag = -Infinity
      this.bots.set(state.id, bot)
      this.scores[state.id] ??= 0
      this.broadcast({ type: 'join', player: bot.info })
    }
    // Twenty Hz per simulated vehicle, with jitter headroom. The finite host-only bot
    // slots cannot consume the human's budget, or mint an unlimited number of budgets.
    if (!this.budget(bot, 'state', 30)) return
    bot.lastState = state
    bot.lastStateAt = this.now()
    const out = bytes.slice()
    for (const [peer, other] of this.players) if (other !== sender) peer.send(out)
  }

  /** Vehicle kinds the host has announced for its bots, by bot id; a bot not named is a buggy. */
  private readonly botKinds = new Map<number, { kind: WireVehicleKind; vcfg?: number }>()
  private botBuild(id: number): { kind: WireVehicleKind; vcfg?: number } {
    const override = this.botKindOverrides.get(id)
    return override ? { kind: override } : this.botKinds.get(id) ?? { kind: 'buggy' }
  }
  /** Persistent host vehicle overrides per bot id; kept across host changes and hibernation. */
  private readonly botKindOverrides = new Map<number, BotVehicleKind>()

  /**
   * The host announces a bot's vehicle kind and personality nature. Updates `botKinds` / `botBase`
   * and, when a live roster entry already exists at `id`, atomically syncs its effective kind,
   * traits, and nature in a single `profile` broadcast (so shifted slots after an eject converge
   * cleanly without intermediate mismatched profiles, #976).
   */
  private onBot(sender: Player, id: unknown, kind: unknown, rawTraits: unknown, config: unknown): void {
    if (sender.info.id !== this.host || typeof id !== 'number' || !Number.isInteger(id) || !isBotId(id) || id >= BOT_ID_BASE + MAX_BOTS) return
    const clean = cleanKind(kind)
    if (clean && clean !== 'rey') this.botKinds.set(id, { kind: clean, ...vcfgOf(clean === 'cyber' ? config : 0) })
    if (rawTraits && typeof rawTraits === 'object' && !Array.isArray(rawTraits)) this.botBase.set(id, cleanTraits(rawTraits))
    const bot = this.bots.get(id)
    if (!bot) return
    let changed = false
    const { kind: effectiveKind, vcfg } = this.botBuild(id)
    if (bot.info.vcfg !== vcfg) {
      if (vcfg) bot.info.vcfg = vcfg
      else delete bot.info.vcfg
      changed = true
    }
    if (bot.info.kind !== effectiveKind) { bot.info.kind = effectiveKind; changed = true }
    const { traits: next, nature } = this.effectiveTraits(id)
    if (JSON.stringify([next, nature]) !== JSON.stringify([bot.info.traits, bot.info.nature])) {
      if (next) bot.info.traits = next; else delete bot.info.traits
      if (nature) bot.info.nature = nature; else delete bot.info.nature
      changed = true
    }
    if (changed) this.broadcast({ type: 'profile', player: bot.info })
  }

  /**
   * The host says it stopped simulating a bot: drop it now. Only the host, which alone
   * simulates bots, may; a bot that comes back with the same id is a new one (its next state
   * makes it again, with a join). BOT_EXPIRY_MS stays the fallback for a host that vanishes.
   */
  private onBotLeave(sender: Player, id: unknown): void {
    if (sender.info.id !== this.host || typeof id !== 'number' || !Number.isInteger(id) || !isBotId(id)) return
    const bot = this.bots.get(id)
    if (!bot) return
    this.removeBot(id, bot)
    this.botKinds.delete(id)
    // A bot the host let go: whoever takes its place later starts with its own nature.
    this.botTraits.delete(id); this.botKindOverrides.delete(id); this.botBase.delete(id)
  }

  private expireBots(): void {
    const now = this.now()
    const host = this.host ? this.byId(this.host) : undefined
    // Keep the host's bots standing still while the host has actively user-paused within grace.
    const hostUserPaused = Boolean(
      host && !host.heldUntil && host.lastState?.paused && host.lastState.userPaused
      && now - host.lastStateAt <= BOT_EXPIRY_MS
      && (!this.hostPausedSince || now - this.hostPausedSince <= HOST_USER_PAUSE_MS),
    )
    if (hostUserPaused) return
    for (const [id, bot] of this.bots) {
      if (now - bot.lastStateAt < BOT_EXPIRY_MS) continue
      this.removeBot(id, bot)
      this.botKinds.delete(id)
      this.botBase.delete(id)
    }
  }

  /** Bot simulations belong to this host connection, never to its successor or held place. */
  private clearBots(): void {
    for (const [id, bot] of this.bots) this.removeBot(id, bot)
    this.botKinds.clear()
    this.botBase.clear()
  }

  private removeBot(id: number, bot: Player): void {
    this.withdrawRace(id)
    this.dropCord(bot)
    this.endCarry(bot)
    this.releaseTiesTo(id)
    this.releaseCreatures(id)
    this.bots.delete(id)
    delete this.scores[id]
    delete this.koth.out[id]
    this.holdFrac.delete(id)
    this.lastContact.delete(id)
    for (const other of this.players.values()) {
      other.shoved.delete(id)
      other.gusted.delete(id)
    }
    this.broadcast({ type: 'leave', id })
    if (this.it === id) {
      const nextIt = this.nextItHolder(this.now())
      if (this.mode === MODE_TAG) this.setIt(nextIt, 'leave')
      else this.it = nextIt
    }
  }

  // -------------------------------------------------------------------------------------
  // Chat (shared/chat.ts)
  // -------------------------------------------------------------------------------------
  //
  // The room cleans, filters and rate limits every line and names the speaker itself. Lines
  // are relayed and forgotten: no history for newcomers, nothing stored, only a count kept.

  /** Lines relayed since this room was made. A count, never the text. */
  chatLines = 0
  /** The bot simulator's allowance, shared by every bot it speaks for. */
  private botChat: ChatBucket | null = null

  private onChat(peer: Peer, player: Player, raw: unknown, botId: unknown): void {
    const now = this.now()
    // Muted for everyone (onMute): nothing of theirs is relayed, and they are told why.
    if (botId === undefined && player.info.muted) { this.sendTo(peer, { type: 'chat-refused', reason: 'muted' }); return }
    let speaker = player
    if (botId !== undefined) {
      // Only the host simulates bots, so only the host may speak for one, and only while
      // it is here and the room has bot chatter on. Refusals are silent: the host paces itself.
      if (player.info.id !== this.host || player.heldUntil || typeof botId !== 'number' || !Number.isInteger(botId) || !isBotId(botId)) return
      const bot = this.bots.get(botId)
      if (!bot || bot.info.muted || !this.paramBool(botChatter.def)) return
      const text = cleanChatText(raw)
      if (!text) return
      this.botChat ??= new ChatBucket(BOT_CHAT_BURST, BOT_CHAT_REFILL_S, now)
      if (!this.botChat.take(now)) return
      speaker = bot
      this.relayChat(speaker, text, now)
      return
    }
    if (!this.paramBool(chatOn.def)) { this.sendTo(peer, { type: 'chat-refused', reason: 'off' }); return }
    const text = cleanChatText(raw)
    if (!text) return
    player.chat ??= new ChatBucket(CHAT_BURST, CHAT_REFILL_S, now)
    if (!player.chat.take(now)) {
      this.sendTo(peer, { type: 'chat-refused', reason: 'rate', wait: Math.round(player.chat.wait(now) * 10) / 10 })
      return
    }
    this.relayChat(speaker, text, now)
  }

  private relayChat(speaker: Player, text: string, now: number): void {
    this.chatLines++
    this.broadcast({ type: 'chat', from: speaker.info.id, text: filterChat(text), t: now / 1000 })
  }

  /** Keep the connection's budget, but use the actor's own positions and gear limits. */
  private gearActor(sender: Player, botId: unknown): Player | undefined {
    if (botId === undefined) return sender
    if (sender.info.id !== this.host || sender.heldUntil || typeof botId !== 'number' || !Number.isInteger(botId) || !isBotId(botId)) return
    const bot = this.bots.get(botId)
    if (!bot?.lastState || bot.lastState.paused || this.now() - bot.lastStateAt > RESPONDING_MS) return
    return bot
  }

  private onProfile(player: Player, kind: unknown, colors: unknown, name: unknown, play?: unknown, vcfg?: unknown, trim?: unknown, skin?: unknown): void {
    const k = kind === undefined ? player.info.kind : cleanKind(kind)
    // A configuration belongs to its kind: a new kind sent without one starts at the standard build.
    const config = vcfg === undefined ? (k === player.info.kind ? player.info.vcfg ?? 0 : 0) : cleanVehicleConfig(vcfg)
    const c = colors === undefined ? player.info.colors : cleanColors(colors)
    if (!k || !c) return
    const n = name === undefined ? player.info.name : this.rename(player, name)
    const mayPlay = play === undefined ? player.info.play !== false : play !== false
    // A profile without `trim` (an older client) keeps the trim it has; one with it sets it, the default clearing it.
    const tone = skin === undefined ? player.info.skin : cleanSkin(skin)
    const t = trim === undefined ? player.info.trim : cleanTrim(trim)
    if (k === player.info.kind && config === (player.info.vcfg ?? 0) && c[0] === player.info.colors[0] && c[1] === player.info.colors[1] && t === player.info.trim && tone === player.info.skin && n === player.info.name && mayPlay === (player.info.play !== false)) return
    if (k !== player.info.kind && player.session) {
      sessionKind(player.session, this.now(), k)
      player.sessionVersion = (player.sessionVersion ?? 0) + 1
    }
    player.info.kind = k
    if (config) player.info.vcfg = config
    else delete player.info.vcfg
    player.info.colors = c
    if (t) player.info.trim = t
    else delete player.info.trim
    if (tone) player.info.skin = tone
    else delete player.info.skin
    player.info.name = n
    const wasPlayOff = player.info.play === false
    if (mayPlay) delete player.info.play
    else player.info.play = false
    player.profileVersion++
    this.broadcast({ type: 'profile', player: player.info })
    // Toggling "Bots may play with me" off and back on clears any session stop, even across host gaps (#978).
    if (wasPlayOff && mayPlay) {
      const existing = this.botPlay.get(player.info.id)
      if (existing && (existing.stopped || existing.breaks)) {
        const nowSec = this.now() / 1000
        const cooldownUntil = existing.cooldownUntil !== undefined && existing.cooldownUntil > nowSec ? existing.cooldownUntil : undefined
        const next: StoredBotPlay = {
          ...(cooldownUntil !== undefined ? { cooldownUntil } : {}),
          ...(existing.played ? { played: true as const } : {}),
        }
        const wire = this.wireBotPlay(next, nowSec)
        if (wire) this.botPlay.set(player.info.id, next)
        else this.botPlay.delete(player.info.id)
        this.broadcast({ type: 'bot-play', player: player.info.id, state: wire })
        this.persist()
      }
    }
  }

  /**
   * The name a rename asks for, cleaned and de-duplicated as at hello, or the current name
   * when it is too soon after the last rename. A rename touches nothing but the name: id,
   * host role, score and rejoin secret stay as they are.
   */
  private rename(player: Player, raw: unknown): string {
    const cleaned = this.allowedName(cleanName(raw, player.info.id), player.info.id, player.info.role)
    if (cleaned === player.info.name) return cleaned
    const now = this.now()
    if (player.renamedAt !== undefined && now - player.renamedAt < RENAME_INTERVAL_MS) {
      // Ignored: tell the sender the name it still has, so its own view does not drift.
      const peer = this.peerOf(player)
      if (peer) this.sendTo(peer, { type: 'profile', player: player.info })
      return player.info.name
    }
    player.renamedAt = now
    const name = this.uniqueName(cleaned, player)
    // A race in progress shows the new name too.
    for (const p of this.race?.participants ?? []) if (p.id === player.info.id) p.name = name
    return name
  }

  /**
   * Several settings from one action, each handled exactly as a `param` and in order: the
   * same checks, the same snap back for one that is refused, the same broadcast. The room is
   * saved once at the end, not once per setting. Anything past MAX_PARAM_BATCH is not taken;
   * a current client never sends more in one message.
   */
  private onParams(player: Player, values: unknown): void {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return
    const entries = Object.entries(values as Record<string, unknown>).slice(0, MAX_PARAM_BATCH)
    player.jsonCount += Math.floor(Math.max(0, entries.length - 1) / PARAM_BATCH_PER_JSON)
    this.persistHeld = true
    try {
      for (const [id, raw] of entries) this.onParam(player, id, raw)
    } finally {
      this.persistHeld = false
      if (this.persistDue) this.persist()
    }
  }

  private onParam(player: Player, id: unknown, raw: unknown): void {
    if (typeof id !== 'string') return
    const hostOnly = id === voiceOn.def.id || HOST_ONLY_PARAMS.has(id) || Boolean(this.createdWorld && id === 'world.nameSeed')
    const pinned = this.createdWorld && (id === 'world.seed' || id === 'terrain.look'
      || (id === 'world.nameSeed' && (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 999999999)))
    const changesVersion = id === 'terrain.kind' || id === 'terrain.alpineAscent' || id === 'terrain.alpineRelief'
    const next = changesVersion ? this.validateParam(id, raw) : undefined
    const prospective = changesVersion ? this.alpineVersion(key => key === id ? next : this.values.get(key)) : 0
    // Even with Ascent off, a live Alpine relief edit is broadcast to everyone.
    // Older sliders would clamp 4 to 3 and disagree with the saved room.
    const sierra = ALPINE_SIERRA_SETTINGS['terrain.alpineRelief']
    const writesSierra = id === 'terrain.alpineRelief' && next === sierra && this.values.get('terrain.kind') === KIND_ALPINE
    // Nobody may raise the terrain revision past what every player here can build.
    const revisionTooHigh = id === REVISION_ID && Number(this.validateParam(id, raw) ?? 0) > this.lowestRevision()
    const incompatible = ((writesSierra || prospective === sierra) && !this.allPlayersSupportSierra()) || revisionTooHigh
    // Who may build is for whoever started the world to say, host seat or not, lock or not (#542).
    const builders = BUILDER_PARAMS.has(id)
    if (pinned || incompatible || (builders ? player.info.id !== this.builderId() : (this.locked || hostOnly) && player.info.id !== this.host)) {
      // Snap the sender's slider back to the room's value.
      const current = this.values.get(id) ?? (hostOnly || builders ? this.paramDefault(id) : undefined)
      const peer = this.peerOf(player)
      if (current !== undefined && peer) this.sendTo(peer, { type: 'param', id, value: current, from: 0 })
      return
    }
    const previous = this.values.get(id), sky = this.cloudLaw()
    const value = this.storeParam(id, raw)
    if (value === null) return
    this.moveClouds(sky)
    if (value !== previous && (TERRAIN_PARAM_IDS.has(id) || ['world.lavaAltitude', 'world.seaKind', 'world.gravity'].includes(id))) this.cancelRace('World changed')
    // A new terrain seed or shape moves the summit: drop any cached hill zone so re-entering
    // King of the Hill waits for the host's new zone instead of serving the old world's coordinates.
    if (value !== previous && TERRAIN_PARAM_IDS.has(id)) {
      this.clearAllPortals(true)
      if (this.koth.zone !== null) {
        this.koth.zone = null
        if (this.mode === MODE_KOTH) this.broadcastGame(undefined)
      }
    }
    // Everyone, including the sender, gets the stored value: if the server clamped it, the
    // sender's slider snaps to what the room actually uses.
    this.broadcast({ type: 'param', id, value, from: player.info.id })
    if (id === voiceOn.def.id && value === false) this.voice.disableAll()
    if (id === portalAllowed.def.id && value === false) this.clearAllPortals(true)
    this.persist()
    if (id === raceAuto.def.id && value === false) this.cancelRace('Automatic races disabled')
    if (id === gameMode.def.id && value !== this.mode) {
      this.mode = value as number
      this.resetRound()
      logEvent('mode', { room: this.tag, mode: this.mode, by: player.info.id, via: 'param' })
      this.broadcastGame('mode', player.info.id)
    }
  }

  // -------------------------------------------------------------------------------------
  // Where the clouds are (#871, shared/cloudMotion.ts)
  // -------------------------------------------------------------------------------------

  /** What moves the clouds by the room's settings, or null with weather.shared off: then each player's own clock does. */
  private cloudLaw(): CloudLaw | null {
    if (!(this.paramNumber(weatherShared.def) > 0)) return null
    // Settings this server knows by name only: it stores whatever number it was sent, so the range is held here.
    const slider = (s: typeof CLOUD_SLIDERS[keyof typeof CLOUD_SLIDERS]) => {
      const v = this.values.get(s.id)
      return typeof v === 'number' ? Math.min(s.max, Math.max(s.min, v)) : s.default
    }
    const seed = Number(this.values.get('world.seed') ?? this.paramDefault('world.seed') ?? 1) | 0
    return { seed, speed: slider(CLOUD_SLIDERS.speed), storminess: slider(CLOUD_SLIDERS.storminess), heading: windBaseHeading(seed, slider(CLOUD_SLIDERS.direction)) }
  }

  /** A setting has just been stored; `was` is what moved the clouds before it. Written in one step with it, so the last change taken wins for both. */
  private moveClouds(was: CloudLaw | null): void {
    const law = this.cloudLaw()
    // Another world, or clouds that leave or come to the room's clock: the formula, for everyone at once.
    if (!was || !law || was.seed !== law.seed) { this.forgetClouds(); return }
    if (sameCloudLaw(was, law)) return
    this.clouds = nextCloudRecord(this.clouds ?? was, law, this.now() / 1000)
    this.cloudsOwed = true
    this.sendOwedClouds()
    this.awaitCloudsTurn()
  }

  /** The last change of a drag has nothing after it to send it along, so a record held back gets a timer. */
  private awaitCloudsTurn(): void {
    if (!this.cloudsOwed || this.cloudsTimer) return
    this.cloudsTimer = true
    this.later(Math.max(1, this.cloudsSentAt + CLOUD_RECORD_MS - this.now()), () => {
      this.cloudsTimer = false
      this.sendOwedClouds()
      this.awaitCloudsTurn()
    })
  }

  /** The newest record, if one waits and the room's turn has come: ten a second at most, whoever is dragging. */
  private sendOwedClouds(): void {
    if (!this.cloudsOwed || !this.clouds || this.now() - this.cloudsSentAt < CLOUD_RECORD_MS) return
    this.cloudsOwed = false
    this.cloudsSentAt = this.now()
    this.broadcast({ type: 'clouds', record: this.clouds })
  }

  private forgetClouds(): void {
    this.clouds = null
    this.cloudsOwed = false
  }

  // -------------------------------------------------------------------------------------------
  // Player-built bases and hand-shaped ground (#542, shared/buildState.ts)

  /** The one build this room holds: every item with a number and an author (server/buildBook.ts). */
  private build: BuildBook | null = null
  /** Which players' clients said they read `build` messages. Older clients are never sent one. */
  private buildCapable = new WeakMap<Player, boolean>()
  /** What a player is sending: the parts of a whole half, and how fast. Forgotten when they connect again. */
  private buildInbox = new WeakMap<Player, { parts: BuildAssembler; sends: number[]; tokens: number; at: number; q: Partial<Record<BuildHalf, number>> }>()

  private inboxOf(player: Player) {
    let inbox = this.buildInbox.get(player)
    if (!inbox) this.buildInbox.set(player, inbox = { parts: new BuildAssembler(), sends: [], tokens: Infinity, at: this.now(), q: {} })
    return inbox
  }

  /**
   * A part of a whole half: how a world's build starts, and how much of it is replaced at once. Only
   * whoever started the world may, host or not (see builder), so nobody else can replace a half or
   * empty the build by naming another world; and not once somebody else has work in that half, which
   * a whole half would take away: then changes are edits. Everything is checked here.
   */
  private onBuild(peer: Peer, player: Player, msg: Extract<ClientMessage, { type: 'build' }>): void {
    const half = isBuildHalf(msg.h) ? msg.h : null
    const w = cleanBuildKey(msg.w)
    if (!half || !w || typeof msg.q !== 'number') return
    const inbox = this.inboxOf(player)
    const now = this.now()
    // Counted for a guest too: the real build goes back with each refusal, and one small message must not buy it without end.
    const tooOften = () => {
      inbox.sends = inbox.sends.filter(t => now - t < 10_000)
      return inbox.sends.length >= BUILD_SENDS_PER_10S || !inbox.sends.push(now)
    }
    if (player.info.id !== this.builderId()) {
      if (msg.i !== 0) return
      this.refuseBuild(peer, half, msg.q, 'closed')
      if (!tooOften()) this.sendBuild(peer, player)
      return
    }
    const raw = inbox.parts.add(half, w, msg.q, msg)
    if (!raw) return
    if (tooOften()) { this.refuseBuild(peer, half, msg.q, 'rate'); return }
    const held = this.build
    // Whoever started the world has taken the room to another. Friends' work in the old one is kept
    // on their device (BuildMode), and comes back with them.
    const other = !!held && held.w !== w
    const book = held && !other ? held : new BuildBook(w)
    // Numbers go on from the last world's, so nobody mistakes one world's item for another's.
    if (held && other) { book.next = held.next; book.reserved = held.reserved }
    const who = (Array.isArray(msg.who) ? msg.who : []).slice(0, MAX_BUILD_AUTHORS - 1).map(name => cleanName(name, 0))
    book.authors[0].name = player.info.name
    const done = book.replace(half, raw, who)
    if (typeof done === 'string') { this.refuseBuild(peer, half, msg.q, done); return }
    this.build = book
    book.reserve(0)
    if (other && this.buildStored) for (const h of BUILD_HALVES) if (h !== half) this.onBuildStore?.(buildHalfKey(h), null)
    this.unsavedHalves.add(half)
    this.saveBuild()
    this.sendTo(peer, { type: 'build-ok', h: half, w, q: msg.q, n: done.n, who: done.who })
    for (const [to, p] of this.players) {
      if (to === peer) continue
      this.sendBuildAuthors(to, p)
      this.sendBuildHalf(to, p, half)
    }
  }

  /**
   * One change to one half, from anybody who may build: whoever started the world, and everybody
   * while they have opened it (`build.everyone`), whether or not they are here. What passes gets the
   * next numbers and goes to everyone at once, its sender included; what does not is answered to its
   * sender alone, with the reason, and changes nothing.
   */
  private onBuildEdit(peer: Peer, player: Player, msg: Extract<ClientMessage, { type: 'build-edit' }>, chars: number): void {
    const half = isBuildHalf(msg.h) ? msg.h : null
    if (!half || typeof msg.q !== 'number' || !Number.isInteger(msg.q)) return
    const inbox = this.inboxOf(player)
    // Sent again because no answer came in time: it has been answered since.
    if (msg.q <= (inbox.q[half] ?? 0)) return
    const builder = player.info.id === this.builderId()
    const now = this.now()
    const rate = builder ? BUILD_EDIT_RATE.builder : BUILD_EDIT_RATE.guest
    inbox.tokens = Math.min(rate.burst, inbox.tokens + (now - inbox.at) / 1000 * rate.perSecond)
    inbox.at = now
    if (inbox.tokens < 1) { this.refuseBuild(peer, half, msg.q, 'rate'); return }
    inbox.tokens--
    inbox.q[half] = msg.q
    const book = this.build
    if (!builder && !this.paramBool(buildEveryone.def)) { this.refuseBuild(peer, half, msg.q, 'closed'); return }
    if (!book || book.w !== cleanBuildKey(msg.w)) { this.refuseBuild(peer, half, msg.q, 'world'); return }
    if (chars > BUILD_EDIT_CHARS) { this.refuseBuild(peer, half, msg.q, 'size'); return }
    const by = { key: builder ? BUILDER_KEY : this.buildAuthorKey(peer, player), name: player.info.name, builder }
    const vehicles: { x: number; z: number }[] = []
    if (!builder) for (const p of this.players.values()) if (p !== player && !p.info.bot && !p.heldUntil && p.lastState) vehicles.push({ x: p.lastState.p[0], z: p.lastState.p[2] })
    const done = book.edit(half, by, msg.add, msg.drop, {
      vehicles, clearance: this.paramNumber(buildClearance.def), brush: this.paramNumber(buildGuestBrush.def),
      sharePercent: this.paramNumber(buildGuestShare.def), size: this.wrapSize(),
    }, msg.lift)
    if (typeof done === 'string') { this.refuseBuild(peer, half, msg.q, done); return }
    if (book.reserve(0)) this.onBuildStore?.(BUILD_META_KEY, this.buildMeta(book))
    const changed = done.add.length > 0 || done.drop.length > 0 || done.lift.length > 0
    if (changed) this.buildChanged(half)
    // An edit that changed nothing (what it took away was already gone) is answered, not announced.
    this.sendBuildEdit(half, done, player.info.id, msg.q, done.a > 0 ? book.authors[done.a].name : undefined, changed ? undefined : peer)
  }

  private refuseBuild(peer: Peer, h: BuildHalf, q: number, why: BuildRefusal): void {
    this.sendTo(peer, { type: 'build-no', h, q, why })
  }

  private sendBuildEdit(h: BuildHalf, done: EditDone, from: number, q: number, name?: string, only?: Peer): void {
    const w = this.build!.w
    for (const [to, p] of this.players) if (this.buildCapable.get(p) && (!only || to === only)) this.sendTo(to, { type: 'build-edit', h, w, n: done.n, a: done.a, from, q, add: done.add, drop: done.drop, ...(done.as ? { as: done.as } : {}), ...(done.lift.length ? { lift: done.lift } : {}), ...(name ? { name } : {}) })
  }

  /**
   * What tells a guest again as the owner of what they made: the digest the Worker makes from their
   * browser's cookie, which a client cannot choose; without one (a local server) what the client says of itself.
   */
  private buildAuthorKey(peer: Peer, player: Player): string {
    const cookie = this.todayKeys.get(peer)
    return cookie ? `k:${cookie}` : player.aid ? `a:${player.aid}` : player.token ? `t:${player.token}` : `p:${player.info.id}`
  }

  /** Whoever hosts starts this world afresh, with nothing standing in it. False when nobody can. */
  private passToHost(due?: 0): boolean {
    const heir = this.byId(this.host)
    if (!heir || heir.info.bot) return false
    this.builder = { id: heir.info.id, token: heir.token, aid: heir.aid ?? null, at: this.now(), ...(due === 0 ? { due } : {}) }
    for (const [peer, p] of this.players) if (p === heir) this.sendBuildAuthors(peer, p)
    return true
  }

  /**
   * The id of whoever started this world, or 0 while they are away. Somebody with two tabs here
   * builds in one of them: the first that is connected.
   */
  private builderId(): number {
    const b = this.builder
    if (!b) return 0
    let held = 0
    for (const p of this.players.values()) {
      if (p.info.bot || !(p.info.id === b.id || (b.token && p.token === b.token) || (b.aid && p.aid === b.aid))) continue
      if (!p.heldUntil) return p.info.id
      held ||= p.info.id
    }
    return held
  }

  private sendBuildHalf(peer: Peer, player: Player, half: BuildHalf): void {
    const book = this.build
    if (!book || !this.buildCapable.get(player)) return
    const { d, ns, as } = book.stored(half)
    const parts = buildParts<unknown>(half, d)
    let at = 0
    parts.forEach((part, i) => {
      this.sendTo(peer, { type: 'build', h: half, w: book.w, rev: book.rev[half], i, n: parts.length, d: part, ns: ns.slice(at, at + part.length), as: as.slice(at, at + part.length) })
      at += part.length
    })
  }

  /** Who made what stands here, by name, and which of them this player is. */
  private sendBuildAuthors(peer: Peer, player: Player): void {
    const book = this.build
    if (!book || !this.buildCapable.get(player)) return
    const key = player.info.id === this.builderId() ? BUILDER_KEY : this.buildAuthorKey(peer, player)
    this.sendTo(peer, {
      type: 'build-authors', w: book.w, you: book.placeOf(key), lost: [book.lost[0], book.lost[1]],
      list: book.authors.map(({ key, name }, a) => ({ a, name, ...(key ? {} : { past: true as const }) })),
    })
  }

  // The build is stored apart from the room's snapshot: one entry for each half, and one that names
  // the world, the authors and the numbers set aside. A room that sleeps with people in it wakes with
  // only that. A whole half is stored as it is accepted. Edits wait for a pause, so a brush drawn
  // across a hill does not store the half thirty times.

  /** True while storage holds any part of a build. A room that never had one writes and deletes nothing when it empties. */
  private buildStored = false
  private readonly unsavedHalves = new Set<BuildHalf>()
  private firstUnsavedAt = 0
  private lastEditAt = 0

  private buildChanged(half: BuildHalf): void {
    this.lastEditAt = this.now()
    if (!this.unsavedHalves.size) this.firstUnsavedAt = this.lastEditAt
    this.unsavedHalves.add(half)
  }

  /** Store what edits have changed, once nobody has built for a moment, or often enough while somebody goes on. */
  private tickBuild(now: number): void {
    if (this.builder?.due && now >= this.builder.due && this.passToHost(0)) {
      this.broadcast({ type: 'game', game: this.gameState(), actor: 0 })
      this.persist()
    }
    if (this.unsavedHalves.size && (now - this.lastEditAt >= BUILD_SAVE_PAUSE_MS || now - this.firstUnsavedAt >= BUILD_SAVE_MOST_MS)) this.saveBuild()
  }

  private buildMeta(book: BuildBook) { return { ...book.meta(), at: this.builder?.at ?? 0 } }

  private saveBuild(): void {
    const book = this.build
    if (!book || !this.onBuildStore) { this.unsavedHalves.clear(); return }
    for (const half of this.unsavedHalves) this.onBuildStore(buildHalfKey(half), book.stored(half))
    this.unsavedHalves.clear()
    book.top = book.next
    this.onBuildStore(BUILD_META_KEY, this.buildMeta(book))
    this.buildStored = true
  }

  /** Whether anybody's work stands in this room. */
  private get buildStands(): boolean { return !!this.build && !this.build.empty }

  /** Forget the build, in memory and in storage: the last player left, or the world was started afresh or reset. */
  private dropBuild(): void {
    this.build = null
    this.unsavedHalves.clear()
    if (!this.buildStored) return
    this.buildStored = false
    for (const key of BUILD_STORE_KEYS) this.onBuildStore?.(key, null)
  }

  /**
   * Take back what storage held (restore). Every item goes through the same checks as one from a
   * client: storage may be older than this build of the room. A build with nobody recorded as
   * having started the world belongs to no one here, so it is forgotten, never handed on.
   */
  private restoreBuild(stored: Readonly<Record<string, unknown>> | undefined): void {
    this.build = null
    this.unsavedHalves.clear()
    this.buildStored = !!stored && BUILD_STORE_KEYS.some(key => stored[key] !== undefined && stored[key] !== null)
    if (!stored || !this.buildStored) return
    const meta = stored[BUILD_META_KEY] as { at?: unknown } | null | undefined
    const book = this.builder?.at && meta?.at === this.builder.at ? BuildBook.restore(meta, half => stored[buildHalfKey(half)]) : null
    if (!book) { this.dropBuild(); return }
    this.build = book
  }

  /** Everything the room holds, to one player: on joining, and to correct a refused send. */
  private sendBuild(peer: Peer, player: Player): void {
    this.sendBuildAuthors(peer, player)
    // What the ground is made with first, the pieces that stand on it last.
    for (const half of BUILD_HALVES) this.sendBuildHalf(peer, player, half)
  }

  /** New mode or new round: everyone back to zero. */
  private resetRound(): void {
    for (const id in this.scores) this.scores[id] = 0
    for (const p of [...this.players.values(), ...this.bots.values()]) p.info.score = 0
    this.holdFrac.clear()
    this.lastContact.clear()
    const zone = this.koth.zone
    this.koth = emptyKoth()
    this.koth.zone = zone
  }

  private onZone(player: Player, raw: unknown): void {
    if (player.info.id !== this.host) return
    const zone = cleanZone(raw)
    if (!zone) return
    const old = this.koth.zone
    if (old && Object.keys(zone).every((k) => Math.abs(zone[k as keyof HillZone] - old[k as keyof HillZone]) < 0.01)) return
    this.koth.zone = zone
    this.broadcastGame(undefined)
  }

  /**
   * A client says its vehicle is stuck in the lava, and whoever touched it last, within the
   * window, is credited with a dunk. It sits out of the hill count until it crawls free: a
   * `held` report lasts until the client's `freed` (players are never moved out of the lava),
   * with HELD_STUCK_S as a backstop against a lost message; an older bundle's report and a
   * bot's last the return delay, by when the old bundle or the host has lifted it to a pad.
   */
  private onStuck(player: Player, held = false): void {
    if (this.mode !== MODE_KOTH) return
    const id = player.info.id
    const now = this.now()
    if (this.koth.out[id] && this.koth.out[id] * 1000 > now) return
    this.koth.out[id] = (now + (held ? HELD_STUCK_S : this.paramNumber(kothRespawnDelay.def)) * 1000) / 1000
    // People only: the host's bots go in and out of lava far more often, and are not the record we need.
    if (!player.info.bot) logEvent('lava_stuck', { room: this.tag, player: id, held })
    const contact = this.lastContact.get(id)
    this.lastContact.delete(id)
    const by = contact && now - contact.at <= KNOCK_WINDOW * 1000 ? this.byId(contact.by) : undefined
    if (by && !by.info.bot && by.info.id !== id) {
      this.addScore(by.info.id, this.paramNumber(kothKnockBonus.def))
      this.broadcastGame('dunk', by.info.id, id)
      this.checkWin(by.info.id, now)
    } else {
      this.broadcastGame('stuck', id)
    }
  }

  private addScore(id: number, points: number): void {
    this.scores[id] = (this.scores[id] ?? 0) + points
    const p = this.byId(id)
    if (p) p.info.score = this.scores[id]
  }

  private checkWin(id: number, now: number): boolean {
    if (this.koth.resetAt || (this.scores[id] ?? 0) < this.paramNumber(kothTargetScore.def)) return false
    this.koth.winner = id
    this.koth.resetAt = now / 1000 + WIN_PAUSE
    logEvent('hill_win', { room: this.tag, player: id, score: this.scores[id] ?? 0 })
    this.koth.holder = 0
    this.koth.contested = false
    this.broadcastGame('win', id)
    return true
  }

  private tickKoth(now: number): void {
    // Room time since the last tick, whatever caused it (a message or the clock): ticks
    // partition the room's timeline, so interleaved messages and clock ticks never count
    // the same time twice.
    const dt = Math.min(HILL_STEP_MS, Math.max(0, now - (this.lastTick || now))) / 1000
    this.lastTick = now
    if (this.mode !== MODE_KOTH) return
    const k = this.koth
    for (const id in k.out) if (k.out[id] * 1000 <= now) delete k.out[id]
    if (k.resetAt) {
      if (now / 1000 < k.resetAt) return
      const winner = k.winner
      this.resetRound()
      this.broadcastGame('reset', winner)
      return
    }
    if (!k.zone) return
    const zone = k.zone
    const inside: Player[] = []
    for (const p of [...this.players.values(), ...this.bots.values()]) {
      const st = p.lastState
      const fresh = now - p.lastStateAt <= (p.info.bot ? BOT_EXPIRY_MS : HILL_FRESH_MS)
      const counts = !p.info.bot || (st !== null && Math.hypot(...st.v) > BOT_CONTEST_SPEED)
      if (!p.heldUntil && !p.inLobby && st && fresh && !st.paused && !k.out[p.info.id] && inZone(zone, st.p, this.wrapSize()) && counts) inside.push(p)
    }
    const holder = inside.length === 1 && !inside[0].info.bot ? inside[0].info.id : 0
    const contested = inside.length >= 2
    let event: TagEvent | undefined
    if (holder !== k.holder) event = holder ? 'capture' : contested ? 'contest' : 'free'
    if (event === 'capture') this.logCapture(holder, now)
    else if (contested !== k.contested) event = contested ? 'contest' : 'free'
    // Only time held at both ends of the step is credited: the step before a capture belonged
    // to somebody else, or to nobody.
    const kept = holder !== 0 && holder === k.holder
    k.holder = holder
    k.contested = contested
    let scored = false
    if (kept) {
      let frac = (this.holdFrac.get(holder) ?? 0) + dt
      while (frac >= 1) {
        frac -= 1
        this.addScore(holder, 1)
        scored = true
      }
      this.holdFrac.set(holder, frac)
      if (scored && this.checkWin(holder, now)) return
    }
    if (event || scored) this.broadcastGame(event, holder || undefined)
  }

  /** A hill capture, at most one line per CAPTURE_LOG_MS per room; see CAPTURE_LOG_MS. */
  private logCapture(holder: number, now: number): void {
    if (now - this.captureLoggedAt < CAPTURE_LOG_MS) {
      this.capturesUnlogged++
      return
    }
    logEvent('hill_capture', { room: this.tag, player: holder, unloggedBefore: this.capturesUnlogged })
    this.captureLoggedAt = now
    this.capturesUnlogged = 0
  }

  private onFire(peer: Peer, player: Player, shot: unknown): void {
    if (!isShot(shot)) return
    // A live id identifies one launch across all gear; reusing it would overwrite its target.
    if (player.shots.has(shot.id) || player.pesters.has(shot.id)) return
    if (shot.k === 'pester') { this.onPester(peer, player, shot); return }
    // Big Red (shot.k 'red') has its own switch and its own, slower rate; any other kind is refused.
    const red = shot.k === 'red'
    if (shot.k !== undefined && !red) return
    if (!this.paramBool(red ? bigRedAllowed.def : lasersAllowed.def)) return
    delete shot.to
    const now = this.now()
    // A little slack for jitter between the client's timer and arrival here.
    const interval = this.paramNumber(red ? bigRedCooldown.def : laserInterval.def) * 1000 * 0.8
    if (now - (red ? player.lastRedAt : player.lastFireAt) < interval) return
    const st = player.lastState
    if (!st || st.paused || now - player.lastStateAt > RESPONDING_MS) return
    const speed = leewaySpeed(st.v)
    if (this.dist(shot.o, st.p) > 8 + speed * 0.5) return
    if (shot.boost < 0 || shot.boost > Math.max(5, speed * 1.5)) return
    // Never let a client claim a firing time far from now: projectiles are replayed from it.
    const t = Math.min(now / 1000, Math.max(now / 1000 - 1, shot.t))
    const len = Math.hypot(...shot.d)
    const cleanShot: ShotInfo = {
      id: shot.id,
      o: [shot.o[0], shot.o[1], shot.o[2]],
      d: [shot.d[0] / len, shot.d[1] / len, shot.d[2] / len],
      boost: shot.boost,
      t,
      ...(red ? { k: 'red' as const } : {}),
    }
    if (red) player.lastRedAt = now
    else player.lastFireAt = now
    player.shots.set(cleanShot.id, now)
    if (red) { player.reds.set(cleanShot.id, cleanShot.boost); if (player.reds.size > 64) player.reds.delete(player.reds.keys().next().value as number) }
    if (player.shots.size > 64) player.shots.delete(player.shots.keys().next().value as number)
    this.broadcast({ type: 'fire', from: player.info.id, shot: cleanShot }, peer)
  }

  /**
   * A Pester launch (Gear lane): a shot of kind 'pester' chasing vehicle `to`. Its own
   * switch, its own rate, at most pester.max out per player, and a target that is in the room,
   * not the sender, and within range round the wrap. A catch is reported by the caught
   * player's own client as a hit, checked in onHit against the Pester's own lifetime.
   */
  private onPester(peer: Peer, player: Player, shot: ShotInfo): void {
    if (!this.paramBool(pesterAllowed.def)) return
    const now = this.now()
    if (now - player.lastPesterAt < this.paramNumber(pesterCooldown.def) * 1000 * 0.8) return
    const life = (this.paramNumber(pesterLife.def) + 1) * 1000
    for (const [id, at] of player.pesters) if (now - at > life) { player.pesters.delete(id); player.pesterTargets.delete(id) }
    if (player.pesters.size >= this.paramNumber(pesterMax.def)) return
    const st = player.lastState
    if (!st || st.paused || now - player.lastStateAt > RESPONDING_MS) return
    if (this.dist(shot.o, st.p) > 8 + leewaySpeed(st.v) * 0.5) return
    const target = typeof shot.to === 'number' ? this.byId(shot.to) : undefined
    if (!target || target === player || !target.lastState) return
    if (this.dist(target.lastState.p, st.p) > this.paramNumber(pesterRange.def) * 1.2 + 20) return
    shot.t = Math.min(now / 1000, Math.max(now / 1000 - 1, shot.t))
    const len = Math.hypot(...shot.d)
    shot.d = [shot.d[0] / len, shot.d[1] / len, shot.d[2] / len]
    shot.boost = 0
    player.lastPesterAt = now
    player.pesters.set(shot.id, now)
    player.pesterTargets.set(shot.id, target.info.id)
    player.shots.set(shot.id, now)
    if (player.shots.size > 64) player.shots.delete(player.shots.keys().next().value as number)
    this.broadcast({ type: 'fire', from: player.info.id, shot: { id: shot.id, o: [shot.o[0], shot.o[1], shot.o[2]], d: shot.d, boost: 0, t: shot.t, k: 'pester', to: target.info.id } }, peer)
  }

  /**
   * A reloaded page is the same player with a new shot counter (src/gear/Lasers.ts). Ids kept
   * from the page before would have its first shots refused as repeats, unseen by anyone else
   * (#983). The bots a host simulates draw from the same counter, so theirs go too.
   */
  private forgetShots(player: Player): void {
    for (const p of player.info.id === this.host ? [player, ...this.bots.values()] : [player]) {
      p.shots.clear()
      p.reds.clear()
      p.pesters.clear()
      p.pesterTargets.clear()
    }
  }

  /**
   * A player's Bungee cord (Gear lane). Checked and relayed; the room keeps no cord state,
   * since owners resend every two seconds while attached. A hook must leave from near the
   * sender, an anchor must be within the cord's reach, and a cord can tie only to a vehicle
   * that is in the room.
   */
  private onCord(peer: Peer, player: Player, raw: unknown): void {
    if (!this.paramBool(bungeeAllowed.def)) return
    const cord = cleanCord(raw)
    if (!cord) return
    const st = player.lastState
    const reach = this.paramNumber(bungeeLength.def) * this.paramNumber(bungeeSnap.def) + 10
    if (cord.s === 'hook') {
      if (!st || this.dist(cord.o, st.p) > 8 + leewaySpeed(st.v) * 0.5) return
      cord.t = Math.min(this.now() / 1000, Math.max(this.now() / 1000 - 1, cord.t))
    } else if (cord.s === 'on') {
      if (cord.r < 0 || cord.r > this.paramNumber(bungeeLength.def) + 1) return
      // Where the cord is tied: a vehicle in the room, or a point on the ground. Either must
      // be within the cord's reach of the sender, measured round the wrap. A tie to a vehicle
      // matters most: that vehicle's own client is what pulls it, so an unchecked tie would
      // let anyone drag anyone from across the world.
      const other = cord.to !== undefined ? this.byId(cord.to) : undefined
      if (cord.to !== undefined && (!this.paramBool(bungeeVehicles.def) || cord.to === player.info.id)) return
      // A vehicle that left, or whose place is held, has no anchor: its copy is a frozen ghost.
      const anchor = cord.to === undefined ? cord.at : other && !other.heldUntil ? other.lastState?.p : undefined
      if (!st || !anchor || this.dist(anchor, st.p) > reach) {
        // Out of reach (or not yet placed). If this was the refresh of a cord the room has
        // already relayed, the others must not keep pulling on it: tell them it is off.
        if (player.cordOn) this.dropCord(player, player.info.bot ? undefined : peer)
        return
      }
    }
    player.cordOn = cord.s === 'on'
    player.cordTo = cord.s === 'on' ? cord.to ?? null : null
    this.broadcast({ type: 'cord', from: player.info.id, cord, t: this.now() / 1000 }, peer)
  }

  /**
   * Yoink (Gear lane): grab a vehicle and carry it, fling it, or shove it with a gust.
   *
   * The vehicle acted on is moved by its own client, on the word of the message relayed
   * here, so these checks are all that stand between a modified client and everyone else:
   *  - the two must be in the room, placed, playing (not parked or silent) and within reach,
   *    round the wrap;
   *  - a carry is the room's to end. The game's own carry time limit runs on the holder's
   *    client, which a modified one ignores; the room remembers who carries whom and drops
   *    the carry itself when the time is up, the two drift out of reach, or the holder goes
   *    quiet or leaves (tickYoink, endCarry);
   *  - one vehicle is carried by one player at a time, and a player carries one;
   *  - flings and gusts are rationed per sender and target by the recharge time, so they
   *    cannot be stacked into one enormous shove;
   *  - a fling is no faster than the room's sliders allow plus the sender's own speed, and
   *    that speed is the sender's word, so only a sensible amount of it counts.
   */
  private onYoink(peer: Peer, player: Player, raw: unknown): void {
    if (!this.paramBool(yoinkAllowed.def)) return
    const y = cleanYoink(raw)
    if (!y) return
    const now = this.now()
    const other = this.byId(y.to)
    const mine = player.lastState
    const theirs = other?.lastState
    if (!other || other === player || !theirs || !mine) return
    if (mine.paused || theirs.paused || now - player.lastStateAt > RESPONDING_MS) return
    if (other.heldUntil || now - other.lastStateAt > (other.info.bot ? BOT_EXPIRY_MS : RESPONDING_MS)) return
    if (this.dist(theirs.p, mine.p) > this.yoinkReach()) return
    const carrying = player.carry?.to === y.to
    // The recharge between uses, with a little slack for timing; never less than a quarter second.
    const recharge = Math.max(250, this.paramNumber(yoinkCooldown.def) * 1000 * 0.8)

    if (y.s === 'drop') {
      if (carrying) this.endCarry(player, peer)
      return
    }
    if (y.s === 'grab') {
      if (carrying || now - player.yoinkAt < recharge) return
      for (const p of [...this.players.values(), ...this.bots.values()]) if (p !== player && p.carry?.to === y.to) return
      if (player.carry) this.endCarry(player)
      player.carry = { to: y.to, at: now }
      player.yoinkAt = now
      this.broadcast({ type: 'yoink', from: player.info.id, y }, peer)
      this.sever(other, player.info.id)
      return
    }
    // A fling: the end of a carry, or a gust on a vehicle in reach.
    const own = Math.min(YOINK_OWN_SPEED, Math.hypot(...mine.v))
    const most = Math.max(this.paramNumber(yoinkFling.def), this.paramNumber(yoinkPunt.def) * 1.3) * 1.25 + own + 5
    if (Math.hypot(...y.v) > most) return
    if (carrying) {
      player.carry = null
    } else {
      if (now - (player.gusted.get(y.to) ?? -Infinity) < recharge) return
      if (player.gusted.size >= 32) {
        for (const [k, at] of player.gusted) if (now - at >= recharge) player.gusted.delete(k)
      }
      player.gusted.set(y.to, now)
    }
    player.yoinkAt = now
    this.broadcast({ type: 'yoink', from: player.info.id, y }, peer)
    this.sever(other, player.info.id)
  }

  /**
   * The sever rule (the owner's, 19 November 2026): hitting a player who is grappling you with
   * other gear severs their cord. `target` was just hit by `by` (a hit accepted here, or a
   * Yoink grab or fling); if its cord is tied to `by`, drop it, telling everyone, its owner
   * included. Every client already obeys a cord 'off', old ones too. A hit from anyone else, and
   * a cord on the ground, are left alone. In every mode: in the games it is the only counter.
   */
  private sever(target: Player, by: number): void {
    if (target.cordOn && target.cordTo === by) this.dropCord(target)
  }

  /** How far apart a Yoink's two vehicles may be, metres: the game's reaches with slack. */
  private yoinkReach(): number {
    return Math.max(this.paramNumber(yoinkRange.def), this.paramNumber(yoinkPuntRange.def), this.paramNumber(yoinkHoldDistance.def) * 2) * 1.5 + 10
  }

  /** The room ends a carry: everyone, the carried vehicle's client above all, is told "drop". */
  private livePortals(): PortalEntryWire[] {
    if (!this.paramBool(portalAllowed.def)) return []
    const out: PortalEntryWire[] = []
    for (const p of this.players.values()) {
      if (p.heldUntil) continue
      if (p.portals[0]) out.push(p.portals[0])
      if (p.portals[1]) out.push(p.portals[1])
    }
    return out
  }

  private clearPortals(player: Player, announce: boolean, except?: Peer): void {
    if (!player.portals[0] && !player.portals[1]) return
    player.portals[0] = null
    player.portals[1] = null
    if (announce) this.broadcast({ type: 'portal', from: player.info.id, portal: { slot: 'clear' } }, except)
  }

  private clearAllPortals(announce: boolean): void {
    for (const p of this.players.values()) this.clearPortals(p, announce)
  }

  /**
   * Could the owner's own tool have placed a portal at `p`? Its reach is the room's setting, measured
   * round the wrap from their last state, plus what they can have travelled since it. A player the
   * room has not seen anywhere yet reaches nothing.
   */
  private portalInReach(owner: Player, p: readonly number[], now: number): boolean {
    const st = owner.lastState
    if (!st) return false
    const since = Math.min(RESPONDING_MS, Math.max(0, now - owner.lastStateAt)) / 1000
    const travelled = leewaySpeed(st.v) * (since + PORTAL_PLACE_SLACK_S)
    return this.dist(p, st.p) <= portalReach(this.paramNumber(portalRange.def)) + PORTAL_PLACE_SLACK_M + travelled
  }

  /** Validate and relay a player's Portal Gun update (#37); strictly 1 A/B pair per connected player. */
  private onPortal(peer: Peer, player: Player, raw: PortalWire): void {
    if (!raw || typeof raw !== 'object' || player.heldUntil) return
    if (raw.slot === 'clear') {
      this.clearPortals(player, true, peer)
      return
    }
    if (!this.paramBool(portalAllowed.def)) return
    if (raw.slot !== 0 && raw.slot !== 1) return
    const isVec = (v: unknown): v is [number, number, number] =>
      Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])
    if (!isVec(raw.p) || !isVec(raw.n) || !isVec(raw.up)) return
    if (Math.abs(raw.p[0]) > 60000 || Math.abs(raw.p[2]) > 60000 || raw.p[1] < -500 || raw.p[1] > 50000) return
    const nLen = Math.hypot(raw.n[0], raw.n[1], raw.n[2])
    const uLen = Math.hypot(raw.up[0], raw.up[1], raw.up[2])
    if (!(nLen >= 0.5 && nLen <= 1.5) || !(uLen >= 0.5 && uLen <= 1.5)) return
    const n: [number, number, number] = [raw.n[0] / nLen, raw.n[1] / nLen, raw.n[2] / nLen]
    const up: [number, number, number] = [raw.up[0] / uLen, raw.up[1] / uLen, raw.up[2] / uLen]
    // Reject degenerate collinear frames where cross(up, n) collapses to zero on receivers.
    if (Math.abs(n[0] * up[0] + n[1] * up[1] + n[2] * up[2]) > 0.99) return
    const p: [number, number, number] = [raw.p[0], raw.p[1], raw.p[2]]
    const now = this.now()
    if (now - player.lastPortalAt < 150 || !this.portalInReach(player, p, now)) {
      // The owner's client opened it as it was placed. Tell it, or it stays open for them alone.
      const held = player.portals[raw.slot]
      this.sendTo(peer, { type: 'portal-refused', slot: raw.slot, p, held: held && { p: held.p, n: held.n, up: held.up } })
      return
    }
    const entry: PortalEntryWire = { from: player.info.id, slot: raw.slot, p, n, up }
    player.portals[raw.slot] = entry
    player.lastPortalAt = now
    this.broadcast({ type: 'portal', from: player.info.id, portal: { slot: raw.slot, p, n, up } }, peer)
  }

  private endCarry(holder: Player, except?: Peer): void {
    const carry = holder.carry
    if (!carry) return
    holder.carry = null
    this.broadcast({ type: 'yoink', from: holder.info.id, y: { s: 'drop', to: carry.to } }, except)
  }

  /**
   * Let go of vehicles held by the cord of someone who is not there (CORD_AWAY_MS). A cord to the
   * ground holds only its owner and stays, as does a host's on its own bot, which stops with it.
   * Bots' own cords are ended in tick().
   */
  private tickCords(now: number): void {
    for (const owner of this.players.values()) {
      const st = owner.lastState
      const holds = owner.cordOn && owner.cordTo !== null && !(isBotId(owner.cordTo) && owner.info.id === this.host)
      if (!holds || (st && !st.paused && now - owner.lastStateAt <= RESPONDING_MS)) owner.cordAwaySince = undefined
      else if (now - (owner.cordAwaySince ??= now) >= CORD_AWAY_MS) this.dropCord(owner)
    }
  }

  /** Carries that have run their time, lost their holder or stretched out of reach are ended. */
  private tickYoink(now: number): void {
    const limit = this.paramNumber(yoinkHoldTime.def)
    // "No limit" on the slider still ends: nobody is carried for more than YOINK_MAX_CARRY_MS.
    const most = Math.min(YOINK_MAX_CARRY_MS, limit > 0 ? limit * 1000 + YOINK_CARRY_SLACK_MS : YOINK_MAX_CARRY_MS)
    const on = this.paramBool(yoinkAllowed.def)
    for (const holder of [...this.players.values(), ...this.bots.values()]) {
      const carry = holder.carry
      if (!carry) continue
      const other = this.byId(carry.to)
      const gone = !other || !other.lastState || !holder.lastState || holder.lastState.paused || now - holder.lastStateAt > RESPONDING_MS
      if (!on || gone || now - carry.at > most || this.dist(other.lastState!.p, holder.lastState!.p) > this.yoinkReach()) this.endCarry(holder)
    }
  }

  /**
   * Plasma Thunder's charge and where it is aimed (shared/chargeAim.ts). Only what others draw:
   * nothing in the room depends on it, and the shot itself is still checked by onFire. Refused
   * with Thunder switched off or from a vehicle that is not reporting; an end is always passed on.
   */
  private onCharge(peer: Peer, player: Player, raw: unknown): void {
    const c = cleanChargeAim(raw)
    if (c === null) return
    const now = this.now()
    if (c === CHARGE_OFF) {
      if (!player.charging) return
      player.charging = false
    } else {
      if (!this.paramBool(bigRedAllowed.def)) return
      const st = player.lastState
      if (!st || st.paused || now - player.lastStateAt > RESPONDING_MS) return
      if (player.charging && now - (player.chargeAt ?? -Infinity) < CHARGE_RELAY_MS) return
      player.charging = true
      player.chargeAt = now
    }
    this.broadcast({ type: 'charge', from: player.info.id, c }, peer)
  }

  /**
   * A player's horn (#847), passed to everyone else to hear from that vehicle. Nothing in the
   * room depends on it. Dropped without a word when the pitch is not a number, the vehicle is
   * not reporting or is paused, the player is muted here, or they have honked too much of the
   * last minute. A held one (`hold`, #1039) is ended for the others by the player letting go, or
   * by the room: see `tickHorns`.
   */
  private onHorn(peer: Peer, player: Player, msg: { hz?: unknown; hold?: unknown; end?: unknown }): void {
    if (msg.end !== undefined) return this.endHorn(player, cleanHornMs(msg.end))
    const hz = cleanHornHz(msg.hz)
    if (hz === null || player.info.muted || player.heldUntil) return
    const now = this.now()
    const st = player.lastState
    if (!st || st.paused || now - player.lastStateAt > RESPONDING_MS) return
    // A new press with the last one still sounding: its release was lost.
    this.endHorn(player)
    const horns = player.horns ??= []
    while (horns.length && now - horns[0].at >= 60_000) horns.shift()
    if (horns.length >= this.paramNumber(hornsPerMinute.def) || hornMs(horns) + HORN_TOOT_MS > this.paramNumber(hornSecondsPerMinute.def) * 1000) return
    if (horns.length && now - horns[horns.length - 1].at < HORN_RELAY_MS) return
    horns.push({ at: now, ms: HORN_TOOT_MS })
    const hold = msg.hold === true
    if (hold) this.hornsHeld.add(player)
    this.broadcast({ type: 'horn', from: player.info.id, hz, ...(hold ? { hold } : {}) }, peer)
  }
  /** Who is holding a horn the room has relayed. */
  private readonly hornsHeld = new Set<Player>()
  /**
   * Tell the others a held horn is over, `ms` after it began: as its player says, or as long as
   * the room heard it. The minute is charged the longer of the two, so claiming less buys nothing.
   */
  private endHorn(player: Player, ms: number | null = null): void {
    if (!this.hornsHeld.delete(player)) return
    const horns = player.horns!, horn = horns[horns.length - 1]
    const longest = hornLongest(horns, this.paramNumber(hornSecondsPerMinute.def) * 1000), heard = this.now() - horn.at
    const end = Math.min(longest, ms ?? heard)
    horn.ms = Math.min(longest, Math.max(HORN_TOOT_MS, end, heard))
    this.broadcast({ type: 'horn', from: player.info.id, end }, this.peerOf(player))
  }
  /**
   * End the horns their players cannot or should not go on holding (#1039): held for as long as
   * the room passes on, out of their minute's share, muted, paused, or gone silent.
   */
  private tickHorns(now: number): void {
    if (!this.hornsHeld.size) return
    const minuteMs = this.paramNumber(hornSecondsPerMinute.def) * 1000
    for (const player of this.hornsHeld) {
      const horns = player.horns!, st = player.lastState
      if (now - horns[horns.length - 1].at >= hornLongest(horns, minuteMs) || player.info.muted || !st || st.paused || now - player.lastStateAt > RESPONDING_MS) this.endHorn(player)
    }
  }

  /**
   * The host's bots start a tune on their horns (shared/botTune.ts, #1023). Accepted only from
   * the host, for bots that are here, with a start near the room's clock and none in the last
   * TUNE_ROOM_GAP seconds; then relayed to everyone, the host included, which is its signal to
   * play. Bots the host has muted sit out. Anything else is dropped without a word.
   */
  private onTune(player: Player, raw: unknown): void {
    const e = decodeHornTune(raw)
    if (!e || player.heldUntil || player.info.id !== this.host || !e.band.every(id => this.bots.has(id))) return
    const now = this.now() / 1000
    if (Math.abs(e.start - now) > TUNE_WINDOW || now - this.tunedAt < TUNE_ROOM_GAP) return
    const band = e.band.filter(id => !this.bots.get(id)!.info.muted)
    if (!band.length) return
    this.tunedAt = now
    this.broadcast({ type: 'tune', e: encodeHornTune({ ...e, band }) })
  }
  /** Room seconds the last tune was relayed at. */
  private tunedAt = -Infinity

  /**
   * An animal's trip (shared/creatureEvents.ts). Accepted only from the client of the person it
   * concerns, or from the host for a bot it drives, while that person or bot is here, with a
   * start near the room's clock and the animal free; then relayed to everyone, the sender
   * included. A refusal goes only to the sender.
   */
  private acceptCreature(player: Player, e: CreatureEvent): boolean {
    if (player.heldUntil) return false
    if (isBotId(e.who) ? player.info.id !== this.host || !this.bots.has(e.who) : e.who !== player.info.id) return false
    const now = this.now() / 1000
    if (Math.abs(e.start - now) > CREATURE_EVENT_WINDOW || !creatureTripFits(e, now)) return false
    if (!this.creatureWithin(e)) return false
    for (const [key, live] of this.creatures) if (live.e.end <= now) this.creatures.delete(key)
    const key = creatureKey(e)
    const previous = this.creatures.get(key)
    const chain = e.after ? previous?.chain : undefined
    if (e.after ? !creatureFollows(chain ?? [], e) : previous?.blocking) return false
    let mine = 0
    for (const live of this.creatures.values()) if (live !== previous && live.blocking && live.e.who === e.who) mine++
    if (mine >= CREATURE_LIVE_PER_PERSON) return false
    const held = this.cooldowns.get(key)
    // Bypass the rest only between steps. Switching to a visit could otherwise
    // keep the same animal unavailable to another player for two full trips.
    // A moving detour includes the whole walk home. Its chain has a separate
    // time and length bound, and a fresh chain must respect the rest.
    if (!chain && held && held.who === e.who && held.until > now &&
      (e.from || held.kind !== CREATURE_ASIDE || e.kind !== CREATURE_ASIDE)) return false
    if (e.kind === CREATURE_ASIDE && !e.from) {
      // The room reserves the animal now, including the lead before it moves. Occupancy
      // can only increase during this reservation, so check the window ending at its end.
      const recent = (this.asides.get(key) ?? []).filter(step => step.end > now - ASIDE_WINDOW)
      const since = e.end - ASIDE_WINDOW
      let used = e.end - now
      for (const step of recent) {
        if (step.who === e.who && step.end > since) used += step.end - Math.max(since, step.start)
      }
      if (used > ASIDE_BUDGET) return false
      recent.push({ who: e.who, start: now, end: e.end })
      this.asides.set(key, recent)
    }
    // Read the room's vehicle now, never a claimed kind or the driver's next vehicle.
    if (key === CHIME_KEY && e.kind === CREATURE_VISIT) e.chimeVehicle = player.info.kind
    this.cooldowns.set(key, { who: e.who, kind: e.kind, until: e.end + creatureCooldown(e) })
    this.creatures.set(key, { e, blocking: true, chain: [...chain ?? [], e] })
    if (e.chimeVehicle || previous?.e.chimeVehicle) this.persist()
    this.broadcast({ type: 'creature', e: encodeCreatureEvent(e), chimeVehicle: e.chimeVehicle })
    return true
  }

  /**
   * The person or bot a trip concerns is reporting now, from where a trip to this target could
   * have started (`creatureTripReach`); a visitor is waiting quietly, and a bot is never a
   * visitor. This refuses claims whose target is far from the claimant.
   *
   * Known limit: position and speed are the claimant's own report, and the room compares the
   * trip's target with the claimant, never with the animal, whose seat the room does not know.
   * So a player anywhere can mark a deer busy by naming a target beside itself. Clients will not
   * play such a trip (it does not rebuild from the animal's real seat), but the deer is blocked
   * for synced trips for up to one trip length, and each driver's ordinary steps aside for that animal are bounded by
   * ASIDE_BUDGET in ASIDE_WINDOW. Closing the rest needs the room to know animal seats.
   */
  private creatureWithin(e: CreatureEvent): boolean {
    const actor = isBotId(e.who) ? this.bots.get(e.who) : this.byId(e.who)
    const st = actor?.lastState
    if (!actor || !st || st.paused || this.now() - actor.lastStateAt > RESPONDING_MS) return false
    // Self-reported, so held to the room's trusted speed: a huge one must not stretch the reach.
    const speed = Math.min(TRUSTED_SPEED, Math.hypot(st.v[0], st.v[2]))
    if (e.kind === CREATURE_VISIT && (isBotId(e.who) || speed > VISIT_STILL_SPEED)) return false
    const size = this.wrapSize(), x = e.x / 4, z = e.z / 4
    const gap = size > 0 ? wrapDistance(st.p[0], st.p[2], x, z, size) : Math.hypot(x - st.p[0], z - st.p[2])
    return gap <= creatureTripReach(e, speed)
  }

  /** Trips still playing, for a newcomer's welcome. */
  private liveCreatures() {
    const now = this.now() / 1000
    const out = []
    for (const [key, live] of this.creatures) {
      if (live.e.end <= now) this.creatures.delete(key)
      else out.push(...live.chain.map(encodeCreatureEvent))
    }
    return out
  }

  /** Person or bot `id` is gone: its animals are free for anyone else's trip at once. */
  private releaseCreatures(id: number): void {
    for (const live of this.creatures.values()) if (live.e.who === id) live.blocking = false
  }

  /** Tell everyone a player's cord is gone: it stretched out of reach, or its owner dropped out. */
  private dropCord(player: Player, except?: Peer): void {
    if (!player.cordOn) return
    player.cordOn = false
    player.cordTo = null
    this.broadcast({ type: 'cord', from: player.info.id, cord: { s: 'off' }, t: this.now() / 1000 }, except)
  }

  /**
   * A vehicle left, was held for a rejoin or was removed: end every cord tied to it and every
   * carry of it, telling everyone, owners included, so nobody keeps pulling on its last copy.
   */
  private releaseTiesTo(id: number): void {
    for (const p of [...this.players.values(), ...this.bots.values()]) {
      if (p.cordTo === id) this.dropCord(p)
      if (p.carry?.to === id) this.endCarry(p)
    }
  }

  /** The victim reports a hit on itself. The room checks the shot really happened. */
  private onHit(reporter: Player, shooterId: unknown, shotId: unknown, victimId?: unknown): void {
    if (typeof shooterId !== 'number' || typeof shotId !== 'number') return
    let victim = reporter
    if (typeof victimId === 'number' && victimId !== reporter.info.id) {
      // Only the host judges hits on bots, as it is the one simulating them.
      const bot = this.bots.get(victimId)
      if (!bot || reporter.info.id !== this.host) return
      victim = bot
    }
    const shooter = this.byId(shooterId)
    if (!shooter || shooter === victim) return
    const firedAt = shooter.shots.get(shotId)
    if (firedAt === undefined) return
    const now = this.now()
    const pester = shooter.pesters.has(shotId)
    // A shot's life counts only its time above water; under water it drifts slowly (#733), so the
    // longest it can spend there is added, or a fair slow hit under water would be refused.
    const lifetime = pester ? this.paramNumber(pesterLife.def) : laserLifetime(this.paramNumber(laserSpeed.def)) + this.underwaterSeconds()
    if (now - firedAt > (lifetime + 1) * 1000) return
    // A Pester catches only the vehicle it was sent after.
    if (pester && shooter.pesterTargets.get(shotId) !== victim.info.id) return
    shooter.shots.delete(shotId)
    shooter.pesters.delete(shotId)
    shooter.pesterTargets.delete(shotId)
    shooter.reds.delete(shotId)
    this.applyHit(shooter, victim, shotId, now)
  }

  /**
   * A Plasma Thunder detonation (src/gear/thunderRules.ts). One authority: the room takes the
   * first valid report for a shot and ignores the rest, as for hits. Contact counts as a hit
   * (tags in Tag, contact on the hill); a fuse is a knock (contact on the hill, never a tag);
   * an end catches nobody. Every client bursts where this says.
   */
  private onDetonate(reporter: Player, shooterId: unknown, shotId: unknown, at: unknown, cause: unknown, victimId?: unknown): void {
    if (typeof shooterId !== 'number' || typeof shotId !== 'number') return
    if (cause !== 'contact' && cause !== 'fuse' && cause !== 'end') return
    if (!Array.isArray(at) || at.length !== 3 || !at.every(v => typeof v === 'number' && Number.isFinite(v))) return
    const shooter = this.byId(shooterId)
    const boost = shooter?.reds.get(shotId)
    if (!shooter || boost === undefined) return
    // The farthest a bolt flies before its airburst: one fired upward from a peak or a climbing jet bursts high.
    const reach = (this.paramNumber(bigRedSpeed.def) + boost) * thunderLife(laserLifetime(this.paramNumber(laserSpeed.def)), this.paramNumber(thunderLifeParam.def))
    if (!burstPointPlausible(at as [number, number, number], this.wrapSize(), this.paramNumber(thunderFlareHeight.def), reach)) return
    const firedAt = shooter.shots.get(shotId)
    if (firedAt === undefined) return
    const now = this.now()
    if (now - firedAt > (laserLifetime(this.paramNumber(laserSpeed.def)) + this.underwaterSeconds() + 1) * 1000) return
    let victim: Player | undefined
    if (cause !== 'end') {
      victim = typeof victimId === 'number' && victimId !== reporter.info.id ? this.bots.get(victimId) : reporter
      if (!victim) return
    }
    if (!mayReport(cause, reporter.info.id, shooter.info.id, victim?.info.id, this.host, isBotId)) return
    // The fuse arms after a moment of flight; the fire message itself took a little while to
    // come, so allow a fifth of a second for that.
    if (cause === 'fuse' && !fuseArmed((now - firedAt) / 1000 + 0.2, this.paramNumber(thunderFuseArm.def))) return
    shooter.shots.delete(shotId)
    shooter.reds.delete(shotId)
    const point = at as [number, number, number]
    this.broadcast({ type: 'detonated', shooter: shooter.info.id, shot: shotId, at: point, cause, ...(victim ? { victim: victim.info.id } : {}) })
    if (!victim) return
    const effect = detonationEffect(cause)
    if (effect.tag) this.applyHit(shooter, victim, shotId, now)
    else if (effect.contact && this.mode !== MODE_TAG) this.lastContact.set(victim.info.id, { by: shooter.info.id, at: now })
  }

  /** A hit the room has accepted: tell everyone, then the mode's rule (a tag, or contact on the hill). */
  private applyHit(shooter: Player, victim: Player, shotId: number, now: number): void {
    this.broadcast({ type: 'hit', shooter: shooter.info.id, victim: victim.info.id, shot: shotId })
    this.sever(victim, shooter.info.id)
    if (this.mode !== MODE_TAG) {
      // On the hill a tag beam is a shove, and counts as contact for dunks.
      this.lastContact.set(victim.info.id, { by: shooter.info.id, at: now })
      return
    }

    // Tag rules from Rocket.js 91-96.
    const cooldown = this.paramNumber(tagCooldown.def) * 1000
    if (this.it === shooter.info.id && now - victim.lastTag >= cooldown) {
      // "it" tagged someone: a point for "it".
      victim.lastTag = now
      this.scores[shooter.info.id] = (this.scores[shooter.info.id] ?? 0) + 1
      shooter.info.score = this.scores[shooter.info.id]
      this.broadcast({ type: 'game', game: this.gameState(), event: 'score', actor: shooter.info.id, target: victim.info.id })
      this.persist()
    } else if (this.it === victim.info.id && now - victim.lastTag >= cooldown && now - shooter.lastTag >= cooldown) {
      // Shooting "it" takes the role.
      shooter.lastTag = victim.lastTag = now
      this.setIt(shooter.info.id, 'laser', victim.info.id)
    }
  }

  /** A client says its vehicle touched another. Contact between "it" and anyone passes it on. */
  private onRam(reporter: Player, otherId: unknown, push?: unknown): void {
    if (typeof otherId !== 'number') return
    const other = this.byId(otherId)
    if (!other || other === reporter || reporter.heldUntil || other.heldUntil) return
    const now = this.now()
    const a = reporter.lastState
    const b = other.lastState
    if (!a || !b || a.paused || b.paused || now - reporter.lastStateAt > RESPONDING_MS || now - other.lastStateAt > RESPONDING_MS) return
    // Both states are slightly old, so allow for how far fast vehicles travel meanwhile.
    const reach = this.paramNumber(tagRamReach.def) + (leewaySpeed(a.v) + leewaySpeed(b.v)) * 0.3
    if (this.dist(a.p, b.p) > reach) return
    // Pass the rammer's push on to the rammed player, whose client applies it if its own
    // physics missed the hit. Bots are simulated by the host, where the rammer's copy already
    // pushes them, so they get none.
    const to = other.info.bot ? undefined : this.peerOf(other)
    const shove = to ? this.boundedShove(reporter, other, push, now) : null
    if (shove && to) this.sendTo(to, { type: 'shove', from: reporter.info.id, push: shove })
    // Remember the contact both ways: whoever falls in next may have been pushed.
    this.lastContact.set(other.info.id, { by: reporter.info.id, at: now })
    this.lastContact.set(reporter.info.id, { by: other.info.id, at: now })
    if (this.mode !== MODE_TAG) return
    if (this.it !== reporter.info.id && this.it !== other.info.id) return
    const cooldown = this.paramNumber(tagCooldown.def) * 1000
    if (now - reporter.lastTag < cooldown || now - other.lastTag < cooldown) return
    reporter.lastTag = other.lastTag = now
    const wasIt = this.it
    const newIt = wasIt === reporter.info.id ? other.info.id : reporter.info.id
    this.setIt(newIt, 'ram', wasIt)
  }

  /**
   * Side of the world's tile in metres. Every world wraps; there is no switch. Positions arrive
   * canonical, inside one tile, so two vehicles a few metres apart across the seam are a
   * whole tile apart in plain coordinates: every range check here measures around the wrap.
   * The room does not register the terrain's parameters; it reads the stored values.
   */
  private wrapSize(): number {
    return tileSize(this.values.get('terrain.planetSize') ?? 1)
  }

  /** Metres between two players for voice earshot (server/voice.ts), or null when either has sent no usable position yet. */
  private voiceDistance(a: Player, b: Player): number | null {
    const pa = a.lastState?.p, pb = b.lastState?.p
    if (!pa || !pb) return null
    const metres = this.dist(pa, pb)
    return Number.isFinite(metres) ? metres : null
  }

  /** Distance between two positions, the short way round on a wrapping world. */
  private dist(a: readonly number[], b: readonly number[]): number {
    if (!isWorldVec3(a) || !isWorldVec3(b)) return Infinity
    const size = this.wrapSize()
    if (!(size > 0)) return dist(a, b)
    return Math.hypot(wrapDistance(a[0], a[2], b[0], b[2], size), a[1] - b[1])
  }

  /**
   * The rammer's push, made safe for a room of strangers: well formed, no stronger than the
   * two vehicles' speeds allow (so a client cannot fling someone from a standstill), and at
   * most one per pair every SHOVE_REPEAT_MS. Null if nothing should be relayed.
   */
  private boundedShove(reporter: Player, other: Player, push: unknown, now: number): [number, number, number] | null {
    const clean = cleanShove(push)
    if (!clean || !other.lastState) return null
    if (now - (reporter.shoved.get(other.info.id) ?? -Infinity) < SHOVE_REPEAT_MS) return null
    // The most they can have been closing at: the rammer's recent best plus the other's speed.
    const closing = reporter.fast + leewaySpeed(other.lastState.v)
    const limit = closing * SHOVE_SHARE
    if (limit < MIN_CLOSING * SHOVE_SHARE) return null
    const len = Math.hypot(...clean)
    const k = len > limit ? limit / len : 1
    if (reporter.shoved.size >= 32) {
      for (const [id, at] of reporter.shoved) if (now - at >= SHOVE_REPEAT_MS) reporter.shoved.delete(id)
    }
    reporter.shoved.set(other.info.id, now)
    return [clean[0] * k, clean[1] * k, clean[2] * k]
  }

  private onLock(player: Player, locked: unknown): void {
    if (typeof locked !== 'boolean' || player.info.id !== this.host || locked === this.locked) return
    this.locked = locked
    this.broadcastGame('lock', player.info.id)
  }

  // -------------------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------------------

  private setIt(id: number, event: TagEvent, target?: number): void {
    this.it = id
    this.broadcastGame(event, id, target)
  }

  // -------------------------------------------------------------------------------------
  // Moderation: room mute, eject and banish, bot traits (shared/moderation.ts decides who)
  // -------------------------------------------------------------------------------------

  private kind(): RoomKind { return moderationRoomKind(this.name) }
  private moderator(p: Player): Moderator {
    return { id: p.info.id, host: p.info.id === this.host, ...(p.info.role === 'creator' ? { role: 'creator' as const } : {}), ...(p.info.bot ? { bot: true } : {}), ...(p.info.id === this.builderId() ? { builder: true } : {}) }
  }
  /** May this player moderate anyone here (for the banish list): the rule against a plain stand-in. */
  private mayModerateHere(p: Player): boolean {
    return canModerate(this.moderator(p), { id: -1, host: false }, this.kind()).ok
  }
  /** A creator moderating a public world: one line, no names, so misuse of a leaked key shows. */
  private noteCreator(action: 'mute' | 'eject' | 'bot-traits' | 'bot-kind', actor: Player): void {
    if (actor.info.role === 'creator' && this.kind() === 'public') logEvent('moderation', { room: this.tag, action, actorRole: 'creator', roomKind: 'public' })
  }
  private saveBanishes(): void { this.onBanishes?.(this.banished.save()) }

  private onShareLocation(peer: Peer, player: Player, share: boolean): void {
    if ((player.shareLocation !== false) === share) return
    player.shareLocation = share
    delete player.info.country; delete player.info.region
    if (share) Object.assign(player.info, locationOf(this.geo.get(peer)))
    player.profileVersion++
    this.broadcast({ type: 'profile', player: player.info })
    this.persist()
  }

  /**
   * Who is muted for everyone, by anonymous id and rejoin secret, so a reload (with or without a
   * held place) or a fresh tab comes back muted. In memory for the room's life only, never
   * stored: an emptied, hibernated or released room starts with nobody muted.
   */
  private readonly roomMuted = new Set<string>()
  private static readonly MAX_ROOM_MUTED = 256
  private mutedKeys(p: Player): string[] {
    if (p.info.bot) return []
    return [...(p.aid ? [`a:${p.aid}`] : []), ...(p.token ? [`t:${p.token}`] : [])]
  }

  private onMute(actor: Player, id: unknown, muted: unknown): void {
    const target = typeof id === 'number' ? this.byId(id) ?? this.bots.get(id) : undefined
    if (!target || typeof muted !== 'boolean' || !canModerate(this.moderator(actor), this.moderator(target), this.kind()).ok) return
    if (Boolean(target.info.muted) === muted) return
    if (muted) target.info.muted = true; else delete target.info.muted
    target.profileVersion++
    for (const key of this.mutedKeys(target)) {
      if (muted) {
        this.roomMuted.delete(key)
        this.roomMuted.add(key)
        while (this.roomMuted.size > Room.MAX_ROOM_MUTED) {
          const oldest = this.roomMuted.values().next().value
          if (oldest !== undefined) this.roomMuted.delete(oldest)
          else break
        }
      } else {
        this.roomMuted.delete(key)
      }
    }
    this.noteCreator('mute', actor)
    this.voice.muteChanged(target)
    this.broadcast({ type: 'profile', player: target.info })
    this.broadcastGame('mute', actor.info.id, target.info.id, { muted })
  }

  private onEject(peer: Peer, actor: Player, id: unknown, banish: unknown): void {
    const target = typeof id === 'number' ? this.byId(id) ?? this.bots.get(id) : undefined
    if (!target) return
    const permission = target.info.bot ? botManagement(actor.info.id === this.host) : canModerate(this.moderator(actor), this.moderator(target), this.kind())
    if (!permission.ok) return
    this.noteCreator('eject', actor)
    if (target.info.bot) {
      // A bot: gone from the room, one fewer asked for (so the host does not refill it), and the
      // host's simulation drops that very bot when it sees the event (src/net/index.ts). Every
      // later bot shifts down one wire id, so shift the override/kind/base tables in step now;
      // leave live higher-id entries in `this.bots` untouched until the host's next `sendBots()`
      // drops the vacated top slot and re-announces the shifted slots atomically (#976).
      const botId = target.info.id
      shiftBotOverrides(this.botTraits, botId)
      shiftBotOverrides(this.botKindOverrides, botId)
      shiftBotOverrides(this.botBase, botId)
      shiftBotOverrides(this.botKinds, botId)
      this.broadcastGame('eject', actor.info.id, botId)
      const gone = this.bots.get(botId)
      if (gone) this.removeBot(botId, gone)
      const count = this.values.get('bots.count')
      if (typeof count === 'number' && count > 0) { this.storeParam('bots.count', count - 1); this.broadcast({ type: 'param', id: 'bots.count', value: count - 1, from: actor.info.id }) }
      this.persist()
      return
    }
    const choice = isBanishChoice(banish) ? banish : 'none'
    const ms = BANISH_MS[choice]
    if (ms > 0 && (target.aid || target.token)) {
      const added = this.banished.add({ ...(target.aid ? { aid: target.aid } : {}), ...(target.token ? { token: target.token } : {}), name: target.info.name, until: ms === Infinity ? null : this.now() + ms, choice })
      if (added === 'full') { this.sendTo(peer, { type: 'banish-refused', reason: 'full' }); return }
      if (added) this.saveBanishes()
    }
    const targetPeer = this.peerOf(target)
    this.broadcastGame('eject', actor.info.id, target.info.id)
    if (targetPeer) this.sendTo(targetPeer, { type: 'ejected', by: actor.info.id, banish: choice, seconds: ms === Infinity ? null : Math.ceil(ms / 1000) })
    // Gone now, with no seat held for a rejoin; its socket's close finds no place and does nothing.
    this.leaving = 'ejected'
    try { if (targetPeer) this.leave(targetPeer, target) } finally { this.leaving = null }
    targetPeer?.close(CLOSE_EJECTED, 'ejected')
  }

  private reportSenderBucket(actor: Player, now: number): ChatBucket {
    const key = actor.aid ? `a:${actor.aid}` : actor.token ? `t:${actor.token}` : `id:${actor.info.id}`
    const existing = this.reportSenderBuckets.get(key)
    if (existing) { existing.at = now; return existing.bucket }
    if (this.reportSenderBuckets.size >= 128) {
      const staleMs = REPORT_SENDER_BURST * REPORT_SENDER_REFILL_S * 1000
      for (const [k, entry] of this.reportSenderBuckets) {
        if (now - entry.at >= staleMs) this.reportSenderBuckets.delete(k)
      }
      if (this.reportSenderBuckets.size >= 128) {
        const oldest = this.reportSenderBuckets.keys().next().value
        if (oldest !== undefined) this.reportSenderBuckets.delete(oldest)
      }
    }
    const bucket = new ChatBucket(REPORT_SENDER_BURST, REPORT_SENDER_REFILL_S, now)
    this.reportSenderBuckets.set(key, { bucket, at: now })
    return bucket
  }

  /**
   * Player report (#249 Part 2): dark-gated on `this.reportSender`. Validates target and reason,
   * enforces both per-sender and per-room rate limits before consuming either bucket, and emails
   * only display names, room, UTC time, and sanitized short reason.
   */
  private onReport(peer: Peer, actor: Player, id: unknown, rawReason: unknown, rawNote: unknown): void {
    const targetId = typeof id === 'number' && Number.isInteger(id) ? id : 0
    if (!this.reportSender) {
      this.sendTo(peer, { type: 'report-result', id: targetId, ok: false, status: 'unavailable' })
      return
    }
    if (actor.info.bot || targetId <= 0 || targetId === actor.info.id || isBotId(targetId)) {
      this.sendTo(peer, { type: 'report-result', id: targetId, ok: false, status: 'invalid' })
      return
    }
    const target = this.byId(targetId)
    if (!target || target.info.bot) {
      this.sendTo(peer, { type: 'report-result', id: targetId, ok: false, status: 'invalid' })
      return
    }
    const cleaned = cleanReportReason(rawReason, rawNote)
    if (!cleaned) {
      this.sendTo(peer, { type: 'report-result', id: targetId, ok: false, status: 'invalid' })
      return
    }
    const now = this.now()
    const senderBucket = this.reportSenderBucket(actor, now)
    const senderWait = senderBucket.wait(now)
    const roomWait = this.reportRoomBucket.wait(now)
    if (senderWait > 0 || roomWait > 0) {
      this.sendTo(peer, {
        type: 'report-result', id: targetId, ok: false, status: 'rate',
        wait: Math.max(1, Math.ceil(Math.max(senderWait, roomWait))),
      })
      return
    }
    senderBucket.take(now)
    this.reportRoomBucket.take(now)
    const payload: PlayerReportPayload = {
      reporterName: actor.info.name,
      reportedName: target.info.name,
      room: this.name,
      atMs: now,
      reason: cleaned.summary,
    }
    const sender = this.reportSender
    const task = Promise.resolve()
      .then(() => sender(payload))
      .then(() => {
        logEvent('player_report', { room: this.tag, actor: actor.info.id, target: targetId, reason: cleaned.id, ok: true })
        if (this.players.has(peer)) this.sendTo(peer, { type: 'report-result', id: targetId, ok: true, status: 'sent' })
      })
      .catch((error) => {
        logError('error', error, { where: 'player_report', room: this.tag })
        if (this.players.has(peer)) this.sendTo(peer, { type: 'report-result', id: targetId, ok: false, status: 'failed' })
      })
    this.trackTask?.(task)
  }

  /** The host's own values for a bot's personality, as it announces the bot (each 0..1). */
  private readonly botBase = new Map<number, BotTraits>()
  private effectiveTraits(id: number): { traits?: BotTraits; nature?: BotTraits } {
    const nature = this.botBase.get(id), t = { ...nature, ...this.botTraits.get(id) }
    return { ...(Object.keys(t).length ? { traits: t } : {}), ...(nature && Object.keys(nature).length ? { nature } : {}) }
  }
  /** Put a bot's effective traits on its roster entry, and tell everyone when they changed. */
  private refreshBotTraits(id: number): void {
    const bot = this.bots.get(id)
    if (!bot) return
    const { traits: next, nature } = this.effectiveTraits(id)
    if (JSON.stringify([next, nature]) === JSON.stringify([bot.info.traits, bot.info.nature])) return
    if (next) bot.info.traits = next; else delete bot.info.traits
    if (nature) bot.info.nature = nature; else delete bot.info.nature
    this.broadcast({ type: 'profile', player: bot.info })
  }
  private onBotTraits(actor: Player, botId: unknown, raw: unknown): void {
    const bot = typeof botId === 'number' ? this.bots.get(botId) : undefined
    if (!bot || !raw || typeof raw !== 'object' || !botManagement(actor.info.id === this.host).ok) return
    const traits: BotTraits = { ...this.botTraits.get(bot.info.id), ...cleanTraits(raw) }
    // null drops that override: the trait goes back to the bot's nature.
    for (const key of BOT_TRAITS) if ((raw as Record<string, unknown>)[key] === null) delete traits[key]
    if (JSON.stringify(traits) === JSON.stringify(this.botTraits.get(bot.info.id) ?? {})) return
    if (Object.keys(traits).length) this.botTraits.set(bot.info.id, traits); else this.botTraits.delete(bot.info.id)
    this.noteCreator('bot-traits', actor)
    this.broadcast({ type: 'bot-traits', bot: bot.info.id, traits })
    this.refreshBotTraits(bot.info.id)
    this.persist()
  }

  private onBotKindChange(actor: Player, botId: unknown, rawKind: unknown): void {
    const bot = typeof botId === 'number' && Number.isInteger(botId) && isBotId(botId) && botId < BOT_ID_BASE + MAX_BOTS ? this.bots.get(botId) : undefined
    if (!bot || !botManagement(actor.info.id === this.host).ok) return
    const clean = cleanBotKind(rawKind)
    if (!clean) return
    if (this.botKindOverrides.get(bot.info.id) === clean && bot.info.kind === clean) return
    this.botKindOverrides.set(bot.info.id, clean)
    this.botKinds.set(bot.info.id, { kind: clean })
    delete bot.info.vcfg
    bot.info.kind = clean
    this.noteCreator('bot-kind', actor)
    this.broadcast({ type: 'bot-kind', bot: bot.info.id, kind: clean })
    this.broadcast({ type: 'profile', player: bot.info })
    this.persist()
  }

  private onBotPlay(actor: Player, targetId: unknown, raw: { stopped?: unknown; cooldown?: unknown; played?: unknown; breaks?: unknown }): void {
    if (actor.info.id !== this.host || actor.heldUntil) return
    if (typeof targetId !== 'number' || !Number.isInteger(targetId) || targetId <= 0 || isBotId(targetId)) return
    const target = this.byId(targetId)
    if (!target || target.info.bot) return
    const nowSec = this.now() / 1000
    const stopped = raw.stopped === true
    const played = raw.played === true
    const breaks = typeof raw.breaks === 'number' && Number.isInteger(raw.breaks) ? Math.max(0, Math.min(BOT_PLAY_MAX_BREAKS, raw.breaks)) : 0
    const cooldown = typeof raw.cooldown === 'number' && Number.isFinite(raw.cooldown) ? Math.max(0, Math.min(BOT_PLAY_COOLDOWN_S, raw.cooldown)) : 0
    const cooldownUntil = cooldown > 0 ? nowSec + cooldown : undefined
    const entry: StoredBotPlay = {
      ...(stopped ? { stopped: true as const } : {}),
      ...(cooldownUntil !== undefined ? { cooldownUntil } : {}),
      ...(played ? { played: true as const } : {}),
      ...(breaks > 0 ? { breaks } : {}),
    }
    const wire = this.wireBotPlay(entry, nowSec)
    if (wire) this.botPlay.set(targetId, entry)
    else this.botPlay.delete(targetId)
    this.broadcast({ type: 'bot-play', player: targetId, state: wire })
    this.persist()
  }

  private wireBotPlay(entry: StoredBotPlay, nowSec: number): BotPlayState | null {
    const cooldown = entry.cooldownUntil !== undefined && entry.cooldownUntil > nowSec
      ? Math.max(0, Math.round((entry.cooldownUntil - nowSec) * 10) / 10)
      : 0
    const state: BotPlayState = {
      ...(entry.stopped ? { stopped: true } : {}),
      ...(cooldown > 0 ? { cooldown } : {}),
      ...(entry.played ? { played: true } : {}),
      ...(entry.breaks && entry.breaks > 0 ? { breaks: entry.breaks } : {}),
    }
    return state.stopped || state.cooldown || state.played || state.breaks ? state : null
  }

  private liveBotPlay(): Record<number, BotPlayState> {
    const nowSec = this.now() / 1000
    const out: Record<number, BotPlayState> = {}
    for (const [id, entry] of [...this.botPlay]) {
      const target = this.byId(id)
      if (!target || target.info.bot) continue
      const wire = this.wireBotPlay(entry, nowSec)
      if (wire) out[id] = wire
      else this.botPlay.delete(id)
    }
    return out
  }

  private persistedBotPlay(): Record<number, StoredBotPlay> | undefined {
    const nowSec = this.now() / 1000
    const out: Record<number, StoredBotPlay> = {}
    let count = 0
    for (const [id, entry] of this.botPlay) {
      const target = this.byId(id)
      if (!target || target.info.bot) continue
      const cooldownUntil = entry.cooldownUntil !== undefined && entry.cooldownUntil > nowSec ? entry.cooldownUntil : undefined
      if (!entry.stopped && !entry.played && !(entry.breaks && entry.breaks > 0) && cooldownUntil === undefined) continue
      out[id] = {
        ...(entry.stopped ? { stopped: true as const } : {}),
        ...(cooldownUntil !== undefined ? { cooldownUntil } : {}),
        ...(entry.played ? { played: true as const } : {}),
        ...(entry.breaks && entry.breaks > 0 ? { breaks: entry.breaks } : {}),
      }
      count++
    }
    return count > 0 ? out : undefined
  }

  private broadcastGame(event: TagEvent | undefined, actor?: number, target?: number, extra: { from?: number; reason?: 'left' | 'away' | 'ejected'; muted?: boolean } = {}): void {
    this.broadcast({ type: 'game', game: this.gameState(), event, actor, target, ...extra })
    this.persist()
  }

  private peerOf(player: Player): Peer | undefined {
    for (const [peer, p] of this.players) if (p === player) return peer
    return undefined
  }

  /** Validate and store a parameter. Returns the stored value, or null if rejected. */
  private storeParam(id: string, raw: unknown): ParamWireValue | null {
    const v = this.validateParam(id, raw)
    if (v === null) return null
    if (!this.values.has(id)) {
      if (this.unknownCount >= MAX_EXTRA_ROOM_PARAMS) return null
      this.unknownCount++
    }
    this.values.set(id, v)
    return v
  }

  private validateParam(id: string, raw: unknown): ParamWireValue | null {
    if (typeof id !== 'string' || !ID_PATTERN.test(id) || FORBIDDEN_PARAM_IDS.has(id)) return null
    const known = registry.get(id)
    if (known) {
      if (known.def.scope !== 'world') return null
      return sanitize({ ...known.def, default: defaultForChannel(known.def, this.worldChannel) }, raw)
    }
    // Defined only in client code the server cannot import: accept plain values.
    if (typeof raw === 'boolean') return raw
    if (typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) < 1e9) return raw
    return null
  }

  private paramDefault(id: string): ParamWireValue | undefined {
    const def = registry.get(id)?.def
    return def && defaultForChannel(def, this.worldChannel)
  }

  /** The longest a shot can drift under water, seconds, from this room's world parameters (#733). */
  private underwaterSeconds(): number {
    return underwaterSeconds(this.paramNumber(laserWaterRange.def), this.paramNumber(laserWaterSpeed.def), this.paramNumber(bigRedWaterSpeed.def))
  }

  private paramNumber(def: ParamDef): number {
    const v = this.values.get(def.id)
    return typeof v === 'number' ? v : (defaultForChannel(def, this.worldChannel) as number)
  }

  private paramBool(def: ParamDef): boolean {
    const v = this.values.get(def.id)
    return typeof v === 'boolean' ? v : Boolean(defaultForChannel(def, this.worldChannel))
  }

  private newPlayer(info: PlayerInfo): Player {
    // Stored rosters and socket attachments can predate name filtering.
    if (!this.nameAllowed(info.name, info.role)) info = { ...info, name: this.uniqueName(`Player ${info.id}`) }
    // Joining counts as a tag so a newcomer cannot be tagged in their first seconds.
    const now = this.now()
    return {
      info, lastState: null, lastStateAt: 0, lastHeardAt: now, fast: 0, fastAt: 0, shoved: new Map(), cordOn: false, cordTo: null, carry: null, yoinkAt: -Infinity, portals: [null, null], lastPortalAt: -Infinity, gusted: new Map(), token: null, page: null, heldUntil: 0, lastFireAt: -Infinity, lastRedAt: -Infinity, pesters: new Map(), pesterTargets: new Map(), lastPesterAt: -Infinity, shots: new Map(), reds: new Map(), lastTag: now,
      windowStart: now, stateCount: 0, jsonCount: 0, joinedAt: now, raceDriving: false, inLobby: false, profileVersion: 0, chat: null, voiceChannel: DEFAULT_VOICE_CHANNEL, voiceBudget: null,
    }
  }

  // -------------------------------------------------------------------------------------
  // Idle rooms
  // -------------------------------------------------------------------------------------

  private nextHost(now: number): Player | undefined {
    for (const p of this.players.values()) if (this.inPlay(p, now)) return p
    for (const p of this.players.values()) if (!p.heldUntil && !p.inLobby) return p
    for (const p of this.players.values()) if (!p.heldUntil) return p
    return this.players.values().next().value as Player | undefined
  }

  private nextItHolder(now: number): number {
    for (const p of this.players.values()) if (this.inPlay(p, now)) return p.info.id
    for (const p of this.players.values()) if (!p.heldUntil && !p.inLobby) return p.info.id
    const first = this.players.values().next().value as Player | undefined
    return first ? first.info.id : 0
  }

  /**
   * Connected, not paused and heard from lately. This is what keeps a room's world alive
   * (tickIdle): a person in the lobby of a running world still counts, and so does one who
   * told the bots to leave them alone (#944: `info.play` is never read as absence).
   */
  private isActive(p: Player, now: number): boolean {
    if (p.heldUntil) return false
    if (p.lastState?.paused) return false
    if (now - p.joinedAt < JOIN_GRACE_MS) return true
    return Boolean(p.lastState && now - p.lastStateAt < ACTIVE_STATE_MS)
  }

  /** Active and driving, not in the lobby: who may keep "it" and is preferred as host. */
  private inPlay(p: Player, now: number): boolean {
    return !p.inLobby && this.isActive(p, now)
  }

  private anyActive(now: number): boolean {
    for (const p of this.players.values()) if (this.isActive(p, now)) return true
    return false
  }

  /** A rejoin and a live sign-out must release the same reserved names. */
  private updateCreator(player: Player, role: PlayerInfo['role']): boolean {
    const info = player.info
    if (role === info.role && this.nameAllowed(info.name, role)) return false
    if (role) info.role = role
    else delete info.role
    info.name = this.uniqueName(this.allowedName(info.name, info.id, role), player)
    return true
  }

  /**
   * The role the submitted `creator` key proves, or undefined. A wrong, absent or malformed key
   * reads as no key: the player joins as anyone does. See KeyFailures for the flood line.
   */
  private roleFor(key: unknown): PlayerInfo['role'] {
    if (this.devOpenPortalCreator) return typeof key === 'string' && key.trim() ? 'creator' : undefined
    if (!this.creatorHash || key === undefined || key === null || key === '') return undefined
    if (keyMatches(key, this.creatorHash)) return 'creator'
    // Counts only, never the key.
    if (this.keyFailures.fail(this.now())) logEvent('creator_key_flood', { room: this.tag })
    return undefined
  }

  private nameAllowed(name: string, role: PlayerInfo['role']): boolean {
    return !nameFiltered(name) && (role === 'creator' || !isReservedName(name, this.reserved))
  }

  /**
   * The one place the reserved-name rule applies, at hello, rename and a rejoin: a player
   * without the creator role asking for a reserved name, or a lookalike of one, gets the
   * room's ordinary fallback name instead, never an error that would confirm the list.
   */
  private allowedName(cleaned: string, id: number, role: PlayerInfo['role']): string {
    return this.nameAllowed(cleaned, role) ? cleaned : `Player ${id}`
  }

  /** Two players may pick the same name; the later one gets a number so lists and events can
   * tell them apart: "Sam", "Sam 2", "Sam 3". */
  private uniqueName(name: string, self?: Player): string {
    const taken = new Set([...this.players.values()].filter((p) => p !== self).map((p) => p.info.name.toLowerCase()))
    if (!taken.has(name.toLowerCase())) return name
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`
      const candidate = name.slice(0, MAX_NAME_LENGTH - suffix.length).trimEnd() + suffix
      if (!taken.has(candidate.toLowerCase())) return candidate
    }
  }

  /** Close connections that have gone completely quiet; see SILENT_MS. */
  private tickSilent(now: number): void {
    for (const [peer, at] of [...this.pending]) {
      if (now - at <= PENDING_HELLO_MS) continue
      this.pending.delete(peer)
      peer.close(4000, 'timeout')
    }
    for (const [peer, p] of [...this.players]) {
      // A held place has no connection to close; it expires on its own clock.
      if (p.heldUntil || now - p.lastHeardAt <= SILENT_MS) continue
      peer.close(4002, 'silent')
      // Already silent past SILENT_MS (far beyond REJOIN_GRACE): remove outright rather than
      // opening a fresh rejoin hold that would keep a stale private world alive for a visitor (#997).
      this.leave(peer, p)
      if (this.players.size === 0) this.activeLeft = true
    }
  }

  /** Server ms since which the player who is "it" has been away, or 0 while present. */
  private itAwaySince = 0

  /** Server ms since which the current host's states have been flagged paused, or 0. */
  private hostPausedSince = 0
  /** Server ms this room object started (a wake from hibernation starts a new one). */
  private startedAt = 0

  /**
   * Pass host on from a host whose simulation has stopped for HOST_AWAY_MS (see there): flagged
   * paused since then, or no state for that long. A held host is hold()'s business, a host that
   * has never sent a state (still in the lobby) keeps host, and with nobody playing to take
   * over the host stays host, also once it is back. The new host is chosen and treated as when
   * a host leaves (see leave()): the first playing player in join order, the race is cancelled,
   * the old host's bots go and everyone hears 'host'; the lock, the hill zone and the scores
   * stand. The old host stays in the room as a guest.
   */
  private tickHost(now: number): void {
    const host = this.host ? this.byId(this.host) : undefined
    if (!host) {
      this.hostPausedSince = 0
      // Recover an orphaned host after hibernation/eviction when surviving players are present.
      if (this.players.size === 0) return
      const next = this.nextHost(now)
      if (!next) return
      const from = this.host
      this.host = next.info.id
      this.cancelRace('Host disconnected')
      this.clearBots()
      this.broadcastGame('host', next.info.id, undefined, { ...(from ? { from } : {}), reason: 'left' })
      return
    }
    const st = host.lastState
    if (!st || host.heldUntil || host.info.bot) { this.hostPausedSince = 0; return }
    // Paused: from the first paused state seen, so heartbeats arriving paused do not restart
    // the clock. Otherwise silence: from the last state, the connection's start, or this room
    // object's start (after a wake from hibernation nobody's last state is known yet).
    let since: number
    if (st.paused) since = this.hostPausedSince ||= now
    else { this.hostPausedSince = 0; since = Math.max(host.lastStateAt, host.joinedAt, this.startedAt) }
    // The player's own pause gets the longer grace; a hidden page, silence, and an older client's
    // pause (it does not say which) get the short one.
    if (now - since <= (st.paused && st.userPaused ? HOST_USER_PAUSE_MS : HOST_AWAY_MS)) return
    let next: Player | undefined
    for (const p of this.players.values()) {
      if (p === host || p.heldUntil || p.info.bot || p.inLobby) continue
      if (p.lastState && !p.lastState.paused && now - p.lastStateAt <= RESPONDING_MS) { next = p; break }
    }
    if (!next) return
    logEvent('host_away', { room: this.tag, from: host.info.id, to: next.info.id, reason: st.paused ? (st.userPaused ? 'user_pause' : 'hidden') : 'silent', ms: now - since })
    this.hostPausedSince = 0
    // As on leave: a race needs its host's simulation, and the bots belong to the old host.
    this.cancelRace('Host away')
    const from = host.info.id
    this.host = next.info.id
    this.clearBots()
    this.broadcastGame('host', next.info.id, undefined, { from, reason: 'away' })
  }

  /** In tag, pass "it" on from a holder who has been away too long; see IT_ABSENT_MS. */
  private tickTag(now: number): void {
    if (this.mode !== MODE_TAG) {
      this.itAwaySince = 0
      return
    }
    const holder = this.it ? this.byId(this.it) : undefined
    if (!holder) {
      this.itAwaySince = 0
      // Recover an orphaned "it" role after hibernation/eviction when surviving players are present.
      if (this.players.size === 0) return
      const nextIt = this.nextItHolder(now)
      if (nextIt) this.setIt(nextIt, 'leave')
      return
    }
    if (holder.info.bot || this.inPlay(holder, now)) {
      this.itAwaySince = 0
      return
    }
    if (!this.itAwaySince) this.itAwaySince = now
    if (now - this.itAwaySince < IT_ABSENT_MS) return
    // Players are kept in join order: the longest present active player takes over.
    for (const p of this.players.values()) {
      if (p === holder || !this.inPlay(p, now)) continue
      this.itAwaySince = 0
      p.lastTag = now
      this.setIt(p.info.id, 'leave')
      return
    }
  }

  /**
   * A private room with a person connected to it, however quiet: paused, in a background tab
   * or in the lobby. The owner, 23 December 2026, asked whether a room should ever reset its
   * world while a person is still connected: "Never in private rooms" (#965). A held place is
   * not a connection, and a public room keeps its idle reset.
   */
  private privatelyOccupied(): boolean {
    if (this.kind() === 'public') return false
    for (const p of this.players.values()) if (!p.heldUntil) return true
    return false
  }

  private tickIdle(now: number): void {
    // A connected person in a private room keeps its world exactly as an active player does,
    // so the idle limit runs from when the last of them disconnects, never under them.
    if (this.anyActive(now) || this.privatelyOccupied()) {
      this.activeAt = now
      this.activeLeft = false
      this.vacant = false
      // Keep the Durable Object's copy roughly current, without writing on every message.
      if (now - this.activePersistedAt > ACTIVE_PERSIST_MS) this.persist()
      return
    }
    if (this.vacant || this.createdWorld) return
    // Whoever started this world is still here, if only in a pocket, and so is what was built: it is not up for the next player to replace (#542).
    if (this.buildStands && this.builderId()) return
    // In a vacant public biome tickHeld ends remaining holds at the 15 s boundary.
    // Elsewhere a place may still be held for a dropped player. A hello that takes a held
    // place back never brings a world (onHello returns before that), so resetting now would
    // seat them in a default world they did not leave: the 15 s left reset used to run out
    // inside the 30 s hold (#995). Wait for the holds; the reset follows once they are gone.
    if (this.heldCount > 0) return
    const limit = this.activeLeft ? LEFT_RESET_MS : IDLE_RESET_MS
    if (now - this.activeAt >= limit) this.resetWorld('idle', 0)
  }

  /** World parameters to their defaults: those the server knows; others are forgotten. */
  private setDefaults(): void {
    this.resetParamValues()
    this.applyPublicPlanet()
    this.mode = this.paramNumber(gameMode.def)
  }

  private applyPublicPlanet(): void {
    const recipe = this.publicPlanet
    if (!recipe) return
    for (const [id, value] of Object.entries(recipe.values)) this.storeParam(id, value)
    const world = this.createdWorld ?? randomPublicPlanet()
    this.storeParam('world.seed', world.seed)
    this.storeParam('world.nameSeed', world.nameSeed)
  }

  private alpinePublicSettings(): Record<string, unknown> {
    return Object.fromEntries([...Object.keys(ALPINE_SIERRA_SETTINGS), sunDayLength.def.id].map(id => [id, this.values.get(id)]))
  }

  /** The terrain revision this room's world was created at (0 when never stamped). */
  private storedRevision(): number {
    return cleanRevision(this.values.get(REVISION_ID))
  }

  /** The highest terrain revision every player here can build. */
  private lowestRevision(): number {
    let lowest = Infinity
    for (const player of this.players.values()) lowest = Math.min(lowest, player.terrainRevision ?? 0)
    return lowest === Infinity ? cleanRevision(ALPINE_SIERRA_SETTINGS[REVISION_ID]) : lowest
  }

  /** Lower a freshly created world's revision to what its creator can build (never raise it). */
  private stampRevision(clientRevision: number): void {
    const stored = this.storedRevision()
    if (stored > clientRevision) this.storeParam(REVISION_ID, clientRevision)
  }

  private allPlayersSupportSierra(): boolean {
    for (const player of this.players.values()) if (player.alpineRelief4 !== true) return false
    return true
  }

  private alpineVersion(value: (id: string) => unknown): number {
    if (value('terrain.kind') !== KIND_ALPINE || value('terrain.alpineAscent') !== 1) return 0
    const relief = value('terrain.alpineRelief')
    return typeof relief === 'number' && (relief === 1 || relief === 2 || relief === 3
      || relief === ALPINE_SIERRA_SETTINGS['terrain.alpineRelief']) ? relief : 0
  }

  private resetParamValues(): void {
    // World resets are available to guests in unlocked rooms. Voice stays the host's choice.
    const roomVoice = this.players.size > 0 ? this.paramBool(voiceOn.def) : defaultForChannel(voiceOn.def, this.worldChannel)
    this.values.clear()
    this.unknownCount = 0
    for (const p of registry.all()) if (p.def.scope === 'world') this.values.set(p.def.id, defaultForChannel(p.def, this.worldChannel))
    this.values.set(voiceOn.def.id, roomVoice)
  }

  /**
   * Return the room to a fresh one's world and game, keeping who is here. `idle`: nobody is
   * playing, and the next player to join brings their world. `host`: someone allowed to edit
   * the world asked for defaults. Everyone connected is told to reset their world sliders.
   */
  private resetWorld(reason: 'idle' | 'host', from: number): void {
    logEvent('world_reset', { room: this.tag, reason, by: from })
    this.cancelRace('World reset')
    const prevValues = new Map(this.values)
    // Somebody else's settings are not theirs to put back: the host's, and whoever started the world's (who may build, #542).
    const kept = reason === 'host' ? [...(from !== this.host ? HOST_ONLY_PARAMS : []), ...(from !== this.builderId() ? BUILDER_PARAMS : [])] : []
    const keepHostParams = kept.flatMap((id) => {
      const value = this.values.get(id)
      return value === undefined ? [] : [[id, value] as const]
    })
    const version = this.alpineVersion(id => this.values.get(id))
    const terrain = version > 0 ? [...TERRAIN_PARAM_IDS, 'world.nameSeed'].flatMap(id => {
      const value = this.values.get(id)
      return value === undefined ? [] : [[id, value] as const]
    }) : null
    this.setDefaults()
    // The ground the build stood on is gone (#542): no joiner is told of a base for a world the room no longer has.
    this.dropBuild()
    if (terrain) {
      // Reset controls to the version's preset. Preserve generator inputs, seed and name so
      // an idle or host reset cannot exchange the ground under a parked vehicle.
      const alpine = planetById('alpine')!
      for (const [id, value] of Object.entries(alpine.values)) this.storeParam(id, value)
      if (version === ALPINE_SIERRA_SETTINGS['terrain.alpineRelief']) {
        for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) this.storeParam(id, value)
      }
      for (const [id, value] of terrain) this.storeParam(id, value)
    }
    if (this.rotatingPublic) {
      // A host reset changes settings only. An idle Sierra room keeps its version but gets new ground.
      if (reason === 'host') {
        for (const id of ['world.seed', 'world.nameSeed']) this.storeParam(id, prevValues.get(id))
      } else if (terrain) {
        const fresh = randomPublicPlanet()
        this.storeParam('world.seed', fresh.seed)
        this.storeParam('world.nameSeed', fresh.nameSeed)
      }
    }
    for (const [id, value] of keepHostParams) this.storeParam(id, value)
    this.resetRound()
    // A new world has other animals on other routes: no trip from the old one carries over.
    this.creatures.clear()
    this.floeClaims.clear()
    this.clearAllPortals(false)
    this.cooldowns.clear()
    this.asides.clear()
    this.koth.zone = null
    this.locked = false
    this.activeLeft = false
    this.vacant = reason === 'idle'
    if (reason === 'idle') this.activeAt = this.now()
    this.broadcastReset(reason, from, prevValues)
    this.persist()
  }

  /**
   * Compact world parameters for a `reset` broadcast: includes values differing from their
   * registered default, public-planet identity keys, and values that changed during this reset.
   * Clients apply omitted world parameters back to defaults in `applyRoomWorld`, keeping reset
   * frames well within MAX_JSON_BYTES (8192) even with hundreds of registered world settings.
   */
  private compactResetParams(prevValues?: ReadonlyMap<string, ParamWireValue> | null): Record<string, ParamWireValue> {
    const out: Record<string, ParamWireValue> = {}
    const planetKeys = this.publicPlanet?.values
    for (const [id, value] of this.values) {
      const def = registry.get(id)?.def
      const differsFromDefault = !def || defaultForChannel(def, this.worldChannel) !== value
      const changed = prevValues ? prevValues.get(id) !== value : false
      const isPublicIdentity = Boolean(planetKeys && Object.hasOwn(planetKeys, id))
      if (differsFromDefault || changed || isPublicIdentity) out[id] = value
    }
    return out
  }

  /**
   * Broadcast a room reset guaranteed to fit within MAX_JSON_BYTES (8192) so clients never drop
   * the message as oversized. Falls back to non-default-only params and finally an empty-params
   * reset envelope plus individual `param` messages (matching `welcome`'s fallback).
   */
  private broadcastReset(reason: 'idle' | 'host' | 'join', from: number, prevValues?: ReadonlyMap<string, ParamWireValue> | null): void {
    this.forgetClouds()
    const game = this.gameState()
    const compact = this.compactResetParams(prevValues)
    const message: Extract<ServerMessage, { type: 'reset' }> = { type: 'reset', reason, from, params: compact, game }
    if (JSON.stringify(message).length <= MAX_JSON_BYTES) {
      this.broadcast(message)
      return
    }
    const nonDefault: Record<string, ParamWireValue> = {}
    for (const [id, value] of this.values) {
      const def = registry.get(id)?.def
      if (!def || defaultForChannel(def, this.worldChannel) !== value) nonDefault[id] = value
    }
    const sparseMsg: Extract<ServerMessage, { type: 'reset' }> = { type: 'reset', reason, from, params: nonDefault, game }
    if (JSON.stringify(sparseMsg).length <= MAX_JSON_BYTES) {
      this.broadcast(sparseMsg)
      return
    }
    this.broadcast({ type: 'reset', reason, from, params: {}, game })
    const paramFrom = from || this.host
    for (const [id, value] of Object.entries(nonDefault)) {
      this.broadcast({ type: 'param', id, value, from: paramFrom })
    }
    // A frame drawn between two of those has taken half of them for what moves the clouds: all of them are here now.
    if (this.cloudLaw()) this.broadcast({ type: 'clouds', record: null })
  }

  private raceActive(): boolean {
    return this.race?.phase === 'countdown' || this.race?.phase === 'running'
  }

  private raceView(): RaceState | null {
    return this.race ? { ...this.race, remainingMs: Math.max(0, this.raceDeadline - this.now()), updatedAt: this.now() / 1000 } : null
  }

  private publishRace(): void {
    const r = this.race
    // The end of a race, once: finished (with its winner) or cancelled. The cancel reason is
    // not logged, since a host's client may supply it.
    if (r && (r.phase === 'finished' || r.phase === 'cancelled') && this.raceLogged !== r) {
      this.raceLogged = r
      logEvent('race_end', { room: this.tag, phase: r.phase, winner: r.winnerId, racers: r.participants.length })
    }
    this.broadcast({ type: 'race', race: this.raceView() })
    this.persist()
  }

  private eligibleRacer(p: Player): boolean {
    return !p.heldUntil && p.info.kind !== 'jet' && p.info.kind !== 'hovercraft' && Boolean(p.lastState && !p.lastState.paused)
      && this.now() - p.lastStateAt <= RESPONDING_MS && (Boolean(p.info.bot) || p.raceDriving)
  }

  private cancelRace(reason: string): void {
    if (!this.raceActive() || !this.race) return
    this.race = { ...this.race, revision: this.race.revision + 1, phase: 'cancelled', winnerId: null, winnerName: null, reason }
    this.raceDeadline = this.now() + RACE_RESULT_MS
    this.raceCooldownUntil = this.now() + RACE_COOLDOWN_MS
    this.publishRace()
  }

  private withdrawRace(id: number): void {
    if (!this.raceActive() || !this.race) return
    const p = this.race.participants.find((p) => p.id === id)
    if (!p || p.status !== 'racing') return
    this.race = { ...this.race, revision: this.race.revision + 1, participants: this.race.participants.map((p) => p.id === id ? { ...p, status: 'withdrawn' } : p) }
    if (this.race.participants.filter((p) => p.status !== 'withdrawn').length < 2) this.cancelRace('Too few racers')
    else this.publishRace()
  }

  private tickRace(): void {
    if (!this.race) return
    if (this.raceActive()) {
      for (const participant of this.race.participants) {
        const player = this.byId(participant.id)
        if (!player || !this.eligibleRacer(player)) this.withdrawRace(participant.id)
      }
      if (this.raceActive() && this.now() >= this.raceDeadline + (this.race.phase === 'countdown' ? RACE_RUNNING_MS : 0)) {
        this.race = { ...this.race, revision: this.race.revision + 1, phase: 'finished', winnerId: null, winnerName: null, reason: 'Time expired' }
        this.raceDeadline = this.now() + RACE_RESULT_MS
        this.raceCooldownUntil = this.now() + RACE_COOLDOWN_MS
        this.publishRace()
      }
    } else if (this.now() >= this.raceDeadline) {
      this.race = null
      this.publishRace()
    }
  }

  private onRace(sender: Player, raw: unknown): void {
    if (!this.paramBool(raceAuto.def) || sender.info.id !== this.host || sender.heldUntil) return
    const update = cleanRaceUpdate(raw)
    if (!update) return
    const now = this.now()
    const current = this.race
    if (!current) {
      if (now < this.raceCooldownUntil || update.id === this.lastRaceId || update.phase !== 'countdown'
        || update.winnerId !== null || update.participants.length < 2 || update.participants.some((p) => p.status !== 'racing')) return
      const players = update.participants.map((p) => this.byId(p.id))
      // Initial release enrolls only the host human plus nearby bots. Guests observe.
      if (!players.some((p) => p === sender) || players.some((p) => !p || !this.eligibleRacer(p) || (!p.info.bot && p !== sender))) return
      if (players.some((p) => this.dist(p!.lastState!.p, sender.lastState!.p) > 250)) return
      const d = update.destination
      const distance = this.dist([sender.lastState!.p[0], 0, sender.lastState!.p[2]], [d.x, 0, d.z])
      if (distance < 80 || distance > 250) return
      this.race = { ...update, participants: update.participants.map((p, i) => ({ ...p, name: players[i]!.info.name })), winnerName: null, updatedAt: now / 1000 }
      this.raceDeadline = now + RACE_COUNTDOWN_MS
      this.lastRaceId = update.id
      this.publishRace()
      return
    }
    if (!this.raceActive() || update.id !== current.id || update.revision <= current.revision) return
    const a = update.destination, b = current.destination
    if (a.label !== b.label || a.x !== b.x || a.y !== b.y || a.z !== b.z || a.radius !== b.radius) return
    if (update.participants.length !== current.participants.length) return
    const participants = [] as RaceState['participants']
    for (const prior of current.participants) {
      const next = update.participants.find((p) => p.id === prior.id)
      if (!next || (prior.status !== 'racing' && next.status !== prior.status)) return
      if (next.status === 'finished' && update.phase !== 'finished') return
      participants.push({ ...next, name: prior.name })
    }
    if (update.phase === 'cancelled') { this.cancelRace(update.reason ?? 'Host cancelled'); return }
    if (participants.filter((p) => p.status !== 'withdrawn').length < 2) { this.cancelRace('Too few racers'); return }
    let deadline = this.raceDeadline
    let winnerName: string | null = null
    if (update.phase === 'running') {
      if (current.phase === 'countdown') {
        if (now < deadline) return
        deadline += RACE_RUNNING_MS
      }
      if (update.winnerId !== null || now >= deadline) return
    } else if (update.phase === 'finished') {
      if (current.phase !== 'running' || now >= deadline) return
      const winner = participants.find((p) => p.id === update.winnerId && p.status === 'finished')
      const player = winner ? this.byId(winner.id) : undefined
      // The host judges swept finish crossings; a later state can be past the circle.
      if (!winner || !player || !this.eligibleRacer(player)) return
      winnerName = winner.name
      deadline = now + RACE_RESULT_MS
      this.raceCooldownUntil = now + RACE_COOLDOWN_MS
    } else if (update.phase !== 'countdown' || current.phase !== 'countdown' || update.winnerId !== null) return
    // remainingMs is advisory input. Revisions cannot extend a phase's server deadline.
    this.raceDeadline = deadline
    this.race = { ...update, participants, winnerName, updatedAt: now / 1000 }
    this.publishRace()
  }

  private budget(player: Player, kind: 'state' | 'json', stateLimit = MAX_STATES_PER_SECOND): boolean {
    const now = this.now()
    if (now - player.windowStart >= 1000) {
      player.windowStart = now
      player.stateCount = 0
      player.jsonCount = 0
    }
    if (kind === 'state') return ++player.stateCount <= stateLimit
    return ++player.jsonCount <= MAX_JSON_PER_SECOND
  }

  private advanceNextId(seenId: number): void {
    if (!Number.isInteger(seenId) || seenId < 1 || seenId > MAX_PLAYER_ID) return
    if (seenId >= MAX_PLAYER_ID) this.nextId = 1
    else this.nextId = Math.max(this.nextId, seenId + 1)
  }

  /** Allocate a player id in 1..MAX_PLAYER_ID that is not in use by any connected or held player. */
  private allocatePlayerId(): number {
    let candidate = Number.isInteger(this.nextId) && this.nextId >= 1 && this.nextId <= MAX_PLAYER_ID ? this.nextId : 1
    for (let tried = 0; tried < MAX_PLAYER_ID; tried++) {
      let taken = false
      for (const p of this.players.values()) {
        if (p.info.id === candidate) { taken = true; break }
      }
      if (!taken) {
        this.nextId = candidate >= MAX_PLAYER_ID ? 1 : candidate + 1
        return candidate
      }
      candidate = candidate >= MAX_PLAYER_ID ? 1 : candidate + 1
    }
    this.nextId = candidate >= MAX_PLAYER_ID ? 1 : candidate + 1
    return candidate
  }

  private byId(id: number): Player | undefined {
    const bot = this.bots.get(id)
    if (bot) return bot
    for (const p of this.players.values()) if (p.info.id === id) return p
    return undefined
  }

  private playerList(): PlayerInfo[] {
    return [...this.players.values(), ...this.bots.values()].map((p) => ({ ...p.info, score: this.scores[p.info.id] ?? 0 }))
  }

  private gameState(): GameState {
    return {
      // "It" exists only in tag. The room keeps track of a player for the role all the time,
      // so choosing Tag has somebody to start with, but tells nobody outside a game of tag.
      it: this.mode === MODE_TAG ? this.it : 0, scores: { ...this.scores }, host: this.host, builder: this.builderId(), locked: this.locked,
      mode: this.mode, koth: { ...this.koth, out: { ...this.koth.out } },
    }
  }

  private sendTo(peer: Peer, msg: ServerMessage): void {
    peer.send(JSON.stringify(msg))
  }

  private broadcast(msg: ServerMessage, except?: Peer): void {
    const text = JSON.stringify(msg)
    for (const peer of this.players.keys()) if (peer !== except) peer.send(text)
  }

  /** A pause or resume not yet in storage: see PAUSE_PERSIST_MS. */
  private pauseUnsaved = false

  /** While a batch of settings is applied (onParams), saves wait and happen once at its end. */
  private persistHeld = false
  private persistDue = false

  private persist(): void {
    if (this.persistHeld) { this.persistDue = true; return }
    this.persistDue = false
    this.activePersistedAt = this.now()
    this.pauseUnsaved = false
    this.onPersist?.(this.snapshot())
  }
}

function emptyKoth(): KothState {
  return { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} }
}

function encodeStored(p: Player): Uint8Array {
  return encodeState(p.lastState!)
}

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}

function decodeStoredBase64(encoded: string, id: number): WireState | null {
  try {
    const raw = atob(encoded)
    if (raw.length !== STATE_BYTES) return null
    const bytes = new Uint8Array(STATE_BYTES)
    for (let i = 0; i < STATE_BYTES; i++) bytes[i] = raw.charCodeAt(i)
    const state = decodeState(bytes)
    if (!state) return null
    state.id = id
    return state
  } catch {
    return null
  }
}

/**
 * Latest server ms when any valid held place in a persisted snapshot expires, or 0 when
 * rejoin is off, no roster is stored, or every entry has already run out (#462). Matches
 * the exact eligibility rules `Room.restore` uses so a cold alarm never wipes live holds.
 */
export function snapshotHoldDeadline(s: RoomSnapshot | undefined, now: number): number {
  if (!s || !Array.isArray(s.roster) || s.roster.length === 0) return 0
  const channel: Channel = s.channel === 'beta' || s.channel === 'production' ? s.channel : 'production'
  const raw = s.params?.[gameRejoin.def.id]
  const rejoin = typeof raw === 'boolean' ? raw : Boolean(defaultForChannel(gameRejoin.def, channel))
  if (!rejoin) return 0
  let latest = 0
  for (const entry of s.roster) {
    if (!entry || !isToken(entry.token) || !entry.info || typeof entry.info.id !== 'number') continue
    if (typeof entry.at !== 'number' || !Number.isFinite(entry.at)) continue
    if (now - entry.at > REJOIN_GRACE * 1000) continue
    const until = Math.min(entry.at, now) + REJOIN_GRACE * 1000
    if (until > latest) latest = until
  }
  return latest
}

/**
 * Room.archClock for a room that sleeps, from what it stored. `seated`: its players are still connected.
 * Whoever drives in then wakes it, and finds this world.
 */
export function snapshotArchClock(s: RoomSnapshot | undefined, recipe: string, seated: boolean, now: number): PublicRoomClock | null {
  if (!s || s.vacant || (!seated && snapshotHoldDeadline(s, now) <= now)) return null
  const channel: Channel = s.channel === 'beta' ? 'beta' : 'production'
  return ringClock(id => {
    const def = registry.get(id)?.def, stored = s.params?.[id]
    // See RoomSnapshot.days, and Room.restore.
    return stored === undefined || (id === sunDayLength.def.id && stored === 0 && s.days !== 2) ? def && defaultForChannel(def, channel) : stored
  }, recipe)
}

/** What a world with somebody in it tells a ring that leads to `recipe`: its clock, if it is that world and has rings itself. */
function ringClock(value: (id: string) => unknown, recipe: string): PublicRoomClock | null {
  return value(worldArch.def.id) === true && recipeIdForLook(value('terrain.look')) === recipe ? worldClock(value) ?? null : null
}

/** A world's day, for its picture in an arch elsewhere. One that follows the orbit is never under this room's own floor, which a page elsewhere does not know. */
function worldClock(value: (id: string) => unknown): PublicRoomClock | undefined {
  const day = Number(value('sun.dayLength'))
  return publicRoomClock([value('sun.timeOfDay') ?? DEFAULT_PLANET_HOUR, value('sun.dayEpoch'), day < 0 ? -Number(value('sun.dayFloor')) : day])
}

/** A rejoin secret: long enough not to be guessed, plain characters only. */
function isToken(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(raw)
}

function cleanName(raw: unknown, id: number): string {
  // Nothing that could pass for the creator badge, and nothing invisible (server/creator.ts).
  const s = typeof raw === 'string' ? stripBadgeLookalikes(raw.replace(/[\u0000-\u001f\u007f<>]/g, '')).trim().slice(0, MAX_NAME_LENGTH) : ''
  return s || `Player ${id}`
}

function cleanColors(raw: unknown): [string, string] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null
  const a = cleanColor(raw[0])
  const b = cleanColor(raw[1])
  return a && b ? [a, b] : null
}

function dist(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

const MAX_WORLD_COORD = 1e5
function isWorldVec3(v: unknown): v is [number, number, number] {
  return isVec3(v) && Math.abs(v[0]) <= MAX_WORLD_COORD && Math.abs(v[1]) <= MAX_WORLD_COORD && Math.abs(v[2]) <= MAX_WORLD_COORD
}

/** A well formed cord message, rebuilt from only the fields it should have; null otherwise. */
function cleanCord(c: unknown): CordWire | null {
  if (!c || typeof c !== 'object') return null
  const o = c as Record<string, unknown>
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const vec = (v: unknown): v is [number, number, number] => isVec3(v)
  if (o.s === 'off') return { s: 'off' }
  if (o.s === 'hook') {
    if (!isWorldVec3(o.o) || !vec(o.d) || !num(o.t) || Math.hypot(...o.d) > 2000) return null
    return { s: 'hook', o: [o.o[0], o.o[1], o.o[2]], d: [o.d[0], o.d[1], o.d[2]], t: o.t }
  }
  if (o.s === 'on' && num(o.r)) {
    if (num(o.to) && Number.isInteger(o.to)) {
      return {
        s: 'on',
        to: o.to,
        ...(o.e === 'nose' ? { e: 'nose' as const } : {}),
        ...(o.oe === 'nose' ? { oe: 'nose' as const } : {}),
        r: o.r,
      }
    }
    // The surface normal is a direction: anything that is not about unit length is replaced.
    const normal: [number, number, number] = vec(o.n) && Math.abs(Math.hypot(...o.n) - 1) < 0.05 ? [o.n[0], o.n[1], o.n[2]] : [0, 1, 0]
    // A whale shark tie (#717): a small integer key and a hook point within a body length.
    const shark = num(o.sh) && Number.isInteger(o.sh) && o.sh >= 0 && o.sh < 65536 && vec(o.sn) && o.sn.every(v => Math.abs(v) < 40)
    if (isWorldVec3(o.at)) {
      return {
        s: 'on', at: [o.at[0], o.at[1], o.at[2]], n: normal,
        ...(shark ? { sh: o.sh as number, sn: [(o.sn as [number, number, number])[0], (o.sn as [number, number, number])[1], (o.sn as [number, number, number])[2]] } : {}),
        r: o.r,
      }
    }
  }
  return null
}

/** A well formed Yoink message, rebuilt from only the fields it should have; null otherwise. */
function cleanYoink(y: unknown): YoinkWire | null {
  if (!y || typeof y !== 'object') return null
  const o = y as Record<string, unknown>
  if (typeof o.to !== 'number' || !Number.isInteger(o.to)) return null
  if (o.s === 'grab' || o.s === 'drop') return { s: o.s, to: o.to }
  if (o.s === 'fling' && isVec3(o.v)) return { s: 'fling', to: o.to, v: o.v }
  return null
}

/** Rebuild a bounded race proposal; participant names are replaced from the room roster. */
function cleanRaceUpdate(raw: unknown): RaceUpdate | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as RaceUpdate
  if (typeof r.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(r.id)
    || !Number.isSafeInteger(r.revision) || r.revision < 0 || r.revision >= Number.MAX_SAFE_INTEGER - 1000
    || !['countdown', 'running', 'finished', 'cancelled'].includes(r.phase)
    || !Number.isFinite(r.remainingMs) || r.remainingMs < 0 || r.remainingMs > RACE_RUNNING_MS
    || (r.winnerId !== null && (!Number.isSafeInteger(r.winnerId) || r.winnerId <= 0))) return null
  const d = r.destination
  if (!d || typeof d.label !== 'string' || d.label.length < 1 || d.label.length > 80
    || ![d.x, d.y, d.z].every((n) => Number.isFinite(n) && Math.abs(n) <= 100000)
    || !Number.isFinite(d.radius) || d.radius < 1 || d.radius > 50) return null
  const rawLabel = cleanChatText(d.label)
  if (!rawLabel || rawLabel.length > 80) return null
  const label = filterChat(rawLabel).slice(0, 80)
  if (!Array.isArray(r.participants) || r.participants.length < 1 || r.participants.length > MAX_ROOM_PLAYERS + MAX_BOTS) return null
  const ids = new Set<number>()
  const participants: RaceUpdate['participants'] = []
  for (const p of r.participants) {
    if (!p || !Number.isSafeInteger(p.id) || p.id <= 0 || ids.has(p.id) || !['racing', 'finished', 'withdrawn'].includes(p.status)) return null
    ids.add(p.id)
    participants.push({ id: p.id, name: '', status: p.status })
  }
  if (r.reason !== undefined && (typeof r.reason !== 'string' || r.reason.length > 120)) return null
  let reason: string | undefined
  if (r.reason !== undefined) {
    const cleaned = cleanChatText(r.reason)
    if (cleaned) reason = filterChat(cleaned).slice(0, 120)
  }
  return { id: r.id, revision: r.revision, phase: r.phase, remainingMs: r.remainingMs,
    destination: { label, x: d.x, y: d.y, z: d.z, radius: d.radius }, participants,
    winnerId: r.winnerId, ...(reason === undefined ? {} : { reason }) }
}

function isShot(s: unknown): s is ShotInfo {
  if (!s || typeof s !== 'object') return false
  const o = s as ShotInfo
  return (
    typeof o.id === 'number' && Number.isInteger(o.id) &&
    isWorldVec3(o.o) && isVec3(o.d) && Math.hypot(...o.d) > 0.5 && Math.hypot(...o.d) < 1.5 &&
    typeof o.boost === 'number' && Number.isFinite(o.boost) &&
    typeof o.t === 'number' && Number.isFinite(o.t)
  )
}

/** A refused hello's analytics fields (it has no session). */
function commonOfHello(hello: object, geo: Geo): Common {
  const f = cleanFacts(hello)
  return { channel: geo.channel, build: f.build, recipe: '', roomKind: '', device: f.device, backend: f.backend, country: geo.country, continent: geo.continent, aid: f.aid }
}

/** The device a client says it is on: one of the fixed words and, where given, a strict model (shared/device.ts). */
/** A player's vehicle configuration as PlayerInfo carries it: present only when it is not the standard build. */
function vcfgOf(raw: unknown): Pick<PlayerInfo, 'vcfg'> {
  const config = cleanVehicleConfig(raw)
  return config ? { vcfg: config } : {}
}
/** Stored player info without its configuration, so a restore takes only the cleaned one (vcfgOf). */
function withoutVcfg(info: PlayerInfo): PlayerInfo {
  const { vcfg: _dropped, ...rest } = info
  return rest
}
function deviceOf(msg: { deviceLabel?: unknown; deviceModel?: unknown }): Pick<PlayerInfo, 'deviceLabel' | 'deviceModel'> {
  const label = cleanDeviceLabel(msg.deviceLabel), model = label ? cleanDeviceModel(msg.deviceModel) : undefined
  return { ...(label ? { deviceLabel: label } : {}), ...(model ? { deviceModel: model } : {}) }
}
/** Region and country for the roster, never finer (server/analytics.ts geoOf already allowlisted them). */
export function locationOf(geo: Geo | undefined): Pick<PlayerInfo, 'country' | 'region'> {
  if (!geo?.country) return {}
  return { country: geo.country, ...(geo.region ? { region: geo.region } : {}) }
}

/** Known traits only, each a finite number clamped to 0..1. */
function cleanTraits(raw: object): BotTraits {
  const out: BotTraits = {}
  for (const key of BOT_TRAITS) {
    const v = (raw as Record<string, unknown>)[key]
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = Math.min(1, Math.max(0, v))
  }
  return out
}
