/**
 * Wire protocol between clients and the room server.
 *
 * Vehicle state is the only high rate message (20 per second per player), so it is a fixed
 * size binary record built with DataView. Everything else is rare and goes as JSON text.
 *
 * Times on the wire are seconds on the server's clock. Each client estimates its offset to
 * that clock from ping/pong, so a timestamp written by one client means the same instant to
 * every other client. Snapshot interpolation and projectile replay both depend on that.
 *
 * No browser or Node dependencies: the client, the Node server and the Worker share it.
 */
import type { CloudRecord } from './cloudMotion'
import { MAX_WORLD_VEHICLES, params } from './params'
import type { ReportReasonId, ReportStatus } from './report'
import type { BuildHalf, BuildRefusal, WireLift } from './buildState'
import { MAX_VOICE_JSON_BYTES, VOICE_SDP_MESSAGES, type VoiceChannel, type VoiceEndReason, type VoiceIceServer } from './voice'
import { wrapDistance } from './wrap'
import type { CreatureEventWire } from './creatureEvents'
import type { HornTuneWire } from './botTune'

export { MAX_WORLD_VEHICLES }

export const PROTOCOL_VERSION = 2

/** The pitches a relayed horn may have, in Hz (#847). The game's own horns sit near the middle. */
export const HORN_HZ_MIN = 200
export const HORN_HZ_MAX = 1100
/** What a toot takes of its vehicle's minute, and the longest a horn is heard by others in one press, ms (#1039). */
export const HORN_TOOT_MS = 240
export const HORN_HOLD_MS = 10_000
/** How long a horn was held, off the wire: a finite number of ms up to that longest, or null for anything else. A tap is short: whoever plays it still sounds a whole toot. */
export function cleanHornMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.round(Math.min(HORN_HOLD_MS, Math.max(0, value)))
}
/** A horn's pitch off the wire: a finite number held to the range, or null for anything else. */
export function cleanHornHz(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.round(Math.min(HORN_HZ_MAX, Math.max(HORN_HZ_MIN, value)) * 10) / 10
}

/**
 * A Mira release as a client names it to the room server (/ws?rel=): the calendar version,
 * with or without its leading v. Every release may change terrain or vehicle tuning, so two
 * releases can disagree about where the same vehicle is. Players therefore share a room only
 * with players on the same release (the owner, 10 December 2026, #836). Returns the bare
 * version, or null for anything else (a development build has none).
 */
export function releaseOf(value: string | null | undefined): string | null {
  return value ? (/^v?(\d{1,4}\.\d{1,4}\.\d{1,6})$/.exec(value.trim())?.[1] ?? null) : null
}
/** The room sends 'room is full' immediately before this close. */
export const CLOSE_FULL = 4001
/** Close code: this player's place was taken over by a newer connection with its secret. */
export const CLOSE_REPLACED = 4003
/**
 * Close code: public room overflow could not assign a room in time (server/worker.ts). Only a
 * client that asked for assignment (assign=1) ever receives it; it retries once.
 */
export const CLOSE_BUSY = 4005
/** The room closes an ejected player's socket with this code, after sending 'ejected'. */
export const CLOSE_EJECTED = 4006
/** An exact public destination emptied or its address could not be resolved. */
export const CLOSE_ROOM_UNAVAILABLE = 4007
/**
 * The room turned this socket away over its release (#836): the Worker that routed it was a
 * build behind or ahead of the room. No client handles it specially, old or new: the ordinary
 * reconnect reaches a Worker that agrees with the room.
 */
export const CLOSE_RELEASE = 4008
/** How long an eject keeps someone out of that one world (server/banish.ts). */
export type BanishChoice = 'none' | '5m' | '30m' | '24h' | 'permanent'

/** Binary message kinds (first byte). */
export const BIN_STATE = 1
/** A bot's state, sent only by the host. The id slot holds the bot id, not the sender's. */
export const BIN_BOT_STATE = 2

/**
 * An ice floe's ride and lean (issue #1019), sent by the one client that simulates that floe while
 * something stands on it. The id slot is written as 0 and overwritten by the room with the sender's.
 */
export const BIN_FLOE_STATE = 3

/** Bots get ids from this base up, so they share the player id space without colliding. */
export const BOT_ID_BASE = 0xff00
export const MAX_ROOM_PLAYERS = MAX_WORLD_VEHICLES
export const MAX_EXTRA_ROOM_PARAMS = 256
export const MAX_BOTS = 64
export const isBotId = (id: number) => id >= BOT_ID_BASE && id < BOT_ID_BASE + MAX_BOTS
/** Highest id the server hands to a real player. */
export const MAX_PLAYER_ID = BOT_ID_BASE - 1

/**
 * Remove `removed` from a bot-index or bot-id keyed map and shift every higher key down by one.
 * Keeps host (`BotManager`, `NetClient`) and room (`Room`) override tables aligned when a bot is
 * ejected from the line-up (#976).
 */
export function shiftBotOverrides<T>(overrides: Map<number, T>, removed: number): void {
  overrides.delete(removed)
  for (const [k, v] of [...overrides.entries()].sort((a, b) => a[0] - b[0])) {
    if (k > removed) { overrides.delete(k); overrides.set(k - 1, v) }
  }
}

/** Vehicle kinds a player may announce. Must match VehicleKind in src/vehicles/index.ts. */
export const VEHICLE_KINDS = ['buggy', 'buggy-classic', 'buggy-syn3h', 'jet', 'hovercraft', 'tank', 'cyber', 'omega', 'rey'] as const
export type WireVehicleKind = (typeof VEHICLE_KINDS)[number]
/** Player-selectable vehicle kinds usable by bots in a room. */
export const BOT_VEHICLE_KINDS = ['buggy', 'hovercraft', 'jet', 'cyber'] as const
export type BotVehicleKind = (typeof BOT_VEHICLE_KINDS)[number]
export const DEFAULT_COLORS: [string, string] = ['#7a1838', '#e9a6e0']
/**
 * The third vehicle colour, Trim (issue 529): gloss black, the colour every vehicle's trim, intakes
 * and simple cockpit shells were drawn in before it could be chosen. It travels apart from the
 * body and accent pair (`trim` on hello, profile and PlayerInfo), absent meaning this default, so
 * an older room or client that knows only the pair reads and relays it unchanged.
 */
export const DEFAULT_TRIM = '#0c0e11'
/** Stock Rey orange. Skin is independent of every vehicle paint palette. */
export const DEFAULT_SKIN = '#ef7719'
const COLOR_PATTERN = /^#[0-9a-f]{6}$/

export function cleanSkin(raw: unknown): string | undefined {
  const c = cleanColor(raw)
  return c && c !== DEFAULT_SKIN ? c : undefined
}

/** A trim colour as a player record carries it: the cleaned colour, or nothing for the default or junk. */
export function cleanTrim(raw: unknown): string | undefined {
  const c = cleanColor(raw)
  return c && c !== DEFAULT_TRIM ? c : undefined
}

export function cleanColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  return COLOR_PATTERN.test(s) ? s : null
}

export function cleanKind(raw: unknown): WireVehicleKind | null {
  return typeof raw === 'string' && (VEHICLE_KINDS as readonly string[]).includes(raw) ? (raw as WireVehicleKind) : null
}

/**
 * A vehicle's configuration (src/vehicles/configs.ts): a small whole number, 0 the standard
 * build. The room keeps and relays it without knowing what each number builds; anything that is
 * not a whole number from 0 to MAX_VEHICLE_CONFIG is the standard build.
 */
export const MAX_VEHICLE_CONFIG = 15
export function cleanVehicleConfig(raw: unknown): number {
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && raw <= MAX_VEHICLE_CONFIG ? raw : 0
}

/** Normalize a requested bot vehicle kind to a selectable pool kind, rejecting hidden kinds like tank. */
export function cleanBotKind(raw: unknown): BotVehicleKind | null {
  if (raw === 'buggy' || raw === 'buggy-syn3h' || raw === 'buggy-classic') return 'buggy'
  if (raw === 'hovercraft' || raw === 'jet' || raw === 'cyber') return raw
  return null
}

/** Input axes are quantised to signed bytes. */
const AXIS_SCALE = 127

export const FLAG_BRAKES = 1
export const FLAG_SPECIAL = 2
export const FLAG_FIRE = 4
/** The sender's tab is hidden: this is a heartbeat repeating its last pose. */
export const FLAG_PAUSED = 8
/**
 * The sender rides in a zorb ball (src/vehicles/zorb.ts). Older clients ignore the bit and the
 * server relays state bytes unchanged, so mixed versions interoperate; an old client simply
 * does not draw or collide with the ball.
 */
export const FLAG_ZORB = 16
/**
 * Set with FLAG_PAUSED when the sender's game is stopped by the player's own pause, not by a
 * hidden page. The room gives a host's own pause a longer grace before passing host on
 * (server/room.ts, HOST_USER_PAUSE_MS). Older clients never set it, so their paused states
 * read as a hidden page; older receivers ignore the bit.
 */
export const FLAG_USER_PAUSE = 32
const FLAG_HOVER_SUB = 64
/** The sender snapped across a discontinuity (Portal Gun transit or teleport): do not lerp from the previous state. */
export const FLAG_TELEPORT = 128
/**
 * The fire bit beside FLAG_PAUSED, where it means nothing, as a stopped game fires nothing: the sender is
 * parked on a floating ice slab (#1019), and the pose is where that is on the slab as it lies with nobody
 * on it. Not the snap's bit: a paused page can also have been given another place (#1201). An older
 * receiver shows the pose as it is.
 */
const FLAG_ON_ICE = FLAG_FIRE

/**
 * Layout of a state record. The player id slot is written as 0 by the sender and
 * overwritten by the server with the sender's real id, so a client can never speak for
 * another player's vehicle.
 */
export const STATE_BYTES = 68
const O_KIND = 0
const O_ID = 1
const O_T = 3
const O_P = 11
const O_Q = 23
const O_V = 39
const O_W = 51
const O_IN = 63
const O_FLAGS = 67

export interface WireInput {
  x: number
  y: number
  z: number
  w: number
  brakes: boolean
  special: boolean
  fire: boolean
  /** Optional on the way in so older callers still type check; always set by `decodeState`. */
  zorb?: boolean
}

export interface WireState {
  /** Sender's player id. 0 when sent by a client; the server fills it in. */
  id: number
  /** Server clock seconds when the state was sampled. */
  t: number
  p: [number, number, number]
  q: [number, number, number, number]
  v: [number, number, number]
  w: [number, number, number]
  input: WireInput
  /** Heartbeat from a hidden tab: hold still, do not extrapolate. */
  paused?: boolean
  /** With `paused`: stopped by the player's own pause rather than a hidden page. */
  userPaused?: boolean
  /** True for a bot state (kind BIN_BOT_STATE). */
  bot?: boolean
  /**
   * One bit the sender's vehicle kind gives its meaning. Hovercraft: its actual submarine mode,
   * independent of the special button's press latch. Rey: waving (#889). Other kinds leave it
   * clear, and a receiver that does not know a kind's meaning ignores it.
   */
  hoverSub?: boolean
  /** Discontinuous snap (Portal Gun transit or teleport): do not interpolate from the previous state. */
  teleported?: boolean
  /**
   * With `paused`: parked on a floating ice slab (#1019). The pose is on the slab as it lies at `t`
   * by the room's clock with no load on it, which every client can work out alike; each then shows
   * the vehicle on the slab as it has it (Floes.ts poseSince).
   */
  onIce?: boolean
}

const clampAxis = (n: number) => Math.max(-AXIS_SCALE, Math.min(AXIS_SCALE, Math.round((Number.isFinite(n) ? n : 0) * AXIS_SCALE)))

export function encodeState(s: WireState, out?: Uint8Array): Uint8Array {
  const buf = out ?? new Uint8Array(STATE_BYTES)
  const dv = new DataView(buf.buffer, buf.byteOffset, STATE_BYTES)
  dv.setUint8(O_KIND, s.bot ? BIN_BOT_STATE : BIN_STATE)
  dv.setUint16(O_ID, s.id, true)
  dv.setFloat64(O_T, s.t, true)
  const p = s.p, q = s.q, v = s.v, w = s.w, inp = s.input
  dv.setFloat32(O_P, p[0], true); dv.setFloat32(O_P + 4, p[1], true); dv.setFloat32(O_P + 8, p[2], true)
  dv.setFloat32(O_Q, q[0], true); dv.setFloat32(O_Q + 4, q[1], true); dv.setFloat32(O_Q + 8, q[2], true); dv.setFloat32(O_Q + 12, q[3], true)
  dv.setFloat32(O_V, v[0], true); dv.setFloat32(O_V + 4, v[1], true); dv.setFloat32(O_V + 8, v[2], true)
  dv.setFloat32(O_W, w[0], true); dv.setFloat32(O_W + 4, w[1], true); dv.setFloat32(O_W + 8, w[2], true)
  dv.setInt8(O_IN, clampAxis(inp.x))
  dv.setInt8(O_IN + 1, clampAxis(inp.y))
  dv.setInt8(O_IN + 2, clampAxis(inp.z))
  dv.setInt8(O_IN + 3, clampAxis(inp.w))
  dv.setUint8(O_FLAGS, (inp.brakes ? FLAG_BRAKES : 0) | (inp.special ? FLAG_SPECIAL : 0) | ((s.paused ? s.onIce : inp.fire) ? FLAG_FIRE : 0) | (s.paused ? FLAG_PAUSED : 0) | (s.paused && s.userPaused ? FLAG_USER_PAUSE : 0) | (inp.zorb ? FLAG_ZORB : 0) | (s.hoverSub ? FLAG_HOVER_SUB : 0) | (s.teleported ? FLAG_TELEPORT : 0))
  return buf
}

const MAX_STATE_TIME = 1e12
const MAX_STATE_POS = 1e5
const MAX_STATE_VEL = 1e5
const MAX_STATE_ANGVEL = 1e3

/** Decode a state record. Returns null if it is malformed or holds non finite or out-of-range numbers. */
export function decodeState(data: ArrayBuffer | Uint8Array): WireState | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (bytes.byteLength !== STATE_BYTES) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, STATE_BYTES)
  const kind = dv.getUint8(O_KIND)
  if (kind !== BIN_STATE && kind !== BIN_BOT_STATE) return null
  const t = dv.getFloat64(O_T, true)
  const px = dv.getFloat32(O_P, true), py = dv.getFloat32(O_P + 4, true), pz = dv.getFloat32(O_P + 8, true)
  let qx = dv.getFloat32(O_Q, true), qy = dv.getFloat32(O_Q + 4, true), qz = dv.getFloat32(O_Q + 8, true), qw = dv.getFloat32(O_Q + 12, true)
  const vx = dv.getFloat32(O_V, true), vy = dv.getFloat32(O_V + 4, true), vz = dv.getFloat32(O_V + 8, true)
  const wx = dv.getFloat32(O_W, true), wy = dv.getFloat32(O_W + 4, true), wz = dv.getFloat32(O_W + 8, true)
  if (
    !Number.isFinite(t) || Math.abs(t) > MAX_STATE_TIME ||
    !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) ||
    Math.abs(px) > MAX_STATE_POS || Math.abs(py) > MAX_STATE_POS || Math.abs(pz) > MAX_STATE_POS ||
    !Number.isFinite(qx) || !Number.isFinite(qy) || !Number.isFinite(qz) || !Number.isFinite(qw) ||
    !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz) ||
    Math.abs(vx) > MAX_STATE_VEL || Math.abs(vy) > MAX_STATE_VEL || Math.abs(vz) > MAX_STATE_VEL ||
    !Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz) ||
    Math.abs(wx) > MAX_STATE_ANGVEL || Math.abs(wy) > MAX_STATE_ANGVEL || Math.abs(wz) > MAX_STATE_ANGVEL
  ) return null
  const qLenSq = qx * qx + qy * qy + qz * qz + qw * qw
  if (!Number.isFinite(qLenSq) || qLenSq < 0.25 || qLenSq > 4) return null
  if (Math.abs(qLenSq - 1) > 1e-4) {
    const invLen = 1 / Math.sqrt(qLenSq)
    qx *= invLen; qy *= invLen; qz *= invLen; qw *= invLen
  }
  const flags = dv.getUint8(O_FLAGS)
  const paused = (flags & FLAG_PAUSED) !== 0
  const state: WireState = {
    id: dv.getUint16(O_ID, true),
    t,
    p: [px, py, pz],
    q: [qx, qy, qz, qw],
    v: [vx, vy, vz],
    w: [wx, wy, wz],
    input: {
      x: Math.max(-1, dv.getInt8(O_IN) / AXIS_SCALE),
      y: Math.max(-1, dv.getInt8(O_IN + 1) / AXIS_SCALE),
      z: Math.max(-1, dv.getInt8(O_IN + 2) / AXIS_SCALE),
      w: Math.max(-1, dv.getInt8(O_IN + 3) / AXIS_SCALE),
      brakes: (flags & FLAG_BRAKES) !== 0,
      special: (flags & FLAG_SPECIAL) !== 0,
      fire: !paused && (flags & FLAG_FIRE) !== 0,
      zorb: (flags & FLAG_ZORB) !== 0,
    },
    paused,
    bot: kind === BIN_BOT_STATE,
  }
  if (paused && (flags & FLAG_USER_PAUSE) !== 0) state.userPaused = true
  if ((flags & FLAG_HOVER_SUB) !== 0) state.hoverSub = true
  if (paused && (flags & FLAG_ON_ICE) !== 0) state.onIce = true
  if ((flags & FLAG_TELEPORT) !== 0) state.teleported = true
  return state
}

// ---------------------------------------------------------------------------------------
// Ice floes (issue #1019)
// ---------------------------------------------------------------------------------------
//
// A floe drifts on the room clock, which needs no network. Under load it also rides and leans, and
// that must be the same for every player, so one client simulates each loaded floe (the first whose
// vehicle is on it) and sends this record about ten times a second; the room relays it and everyone
// else follows it. Layout: kind u8, sender u16, floe u16, time f64, then six f32: heave (m), slope
// toward +x and +z (rise per metre), and their three rates (per second).

export const FLOE_BYTES = 37
/** The most floes a world holds (src/world/terrain/floes/plan.ts MAX_FLOES; a test keeps them equal). */
export const MAX_WIRE_FLOES = 64
/** No floe rides or leans past these (src/world/terrain/floes/tilt.ts MAX_HEAVE, MAX_SLOPE), nor changes faster. */
export const FLOE_MAX_HEAVE = 0.6
export const FLOE_MAX_SLOPE = 0.36
export const FLOE_MAX_HEAVE_RATE = 20
export const FLOE_MAX_SLOPE_RATE = 5
/** The room takes at most this many records a second for one floe, and this many from one player for all floes. */
export const FLOE_STATES_PER_SECOND = 15
export const FLOE_STATES_PER_PLAYER = 60
/** A floe's simulator that has said nothing for this long has let it go, milliseconds. */
export const FLOE_CLAIM_MS = 600
/**
 * A floe's record stamped further than this from the room's own clock is refused, milliseconds. No link is
 * this slow. One stamped far ahead would hold back every later word on its floe; a computer back from sleep
 * may stamp them hours behind until it has asked the time again.
 */
export const FLOE_CLOCK_OFF_MS = 5000

export interface WireFloe {
  /** Sender's player id. 0 when sent by a client; the room fills it in. */
  id: number
  /** Which floe, by its place in the world's plan. */
  floe: number
  /** Room clock seconds when the state was sampled. */
  t: number
  /** Heave, slope x, slope z, and their rates. */
  s: [number, number, number, number, number, number]
}

const FLOE_LIMITS = [FLOE_MAX_HEAVE, FLOE_MAX_SLOPE, FLOE_MAX_SLOPE, FLOE_MAX_HEAVE_RATE, FLOE_MAX_SLOPE_RATE, FLOE_MAX_SLOPE_RATE] as const

export function encodeFloe(f: WireFloe, out?: Uint8Array): Uint8Array {
  const buf = out ?? new Uint8Array(FLOE_BYTES)
  const dv = new DataView(buf.buffer, buf.byteOffset, FLOE_BYTES)
  dv.setUint8(0, BIN_FLOE_STATE)
  dv.setUint16(1, f.id, true)
  dv.setUint16(3, f.floe, true)
  dv.setFloat64(5, f.t, true)
  for (let k = 0; k < 6; k++) {
    const v = f.s[k], lim = FLOE_LIMITS[k]
    dv.setFloat32(13 + k * 4, Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0, true)
  }
  return buf
}

/**
 * Decode a floe record. Null if it is the wrong size or kind, names no floe a world can hold, or
 * holds a number that is not finite. Values beyond what a floe can do are clamped, not refused: the
 * room never relays a lean a floe could not have.
 */
export function decodeFloe(data: ArrayBuffer | Uint8Array): WireFloe | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (bytes.byteLength !== FLOE_BYTES) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, FLOE_BYTES)
  if (dv.getUint8(0) !== BIN_FLOE_STATE) return null
  const floe = dv.getUint16(3, true), t = dv.getFloat64(5, true)
  if (floe >= MAX_WIRE_FLOES || !Number.isFinite(t) || Math.abs(t) > MAX_STATE_TIME) return null
  const s: WireFloe['s'] = [0, 0, 0, 0, 0, 0]
  for (let k = 0; k < 6; k++) {
    const v = dv.getFloat32(13 + k * 4, true), lim = FLOE_LIMITS[k]
    if (!Number.isFinite(v)) return null
    s[k] = Math.max(-lim, Math.min(lim, v))
  }
  return { id: dv.getUint16(1, true), floe, t, s }
}

/** Overwrite the player id of an encoded state in place. Used by the server when relaying. */
export function stampStateId(bytes: Uint8Array, id: number): void {
  bytes[O_ID] = id & 0xff
  bytes[O_ID + 1] = (id >>> 8) & 0xff
}

// ---------------------------------------------------------------------------------------
// Control messages (JSON)
// ---------------------------------------------------------------------------------------

export type Vec3 = [number, number, number]
export type ParamWireValue = number | boolean

export interface PlayerInfo {
  id: number
  name: string
  /** Spawn slot, the lowest free index when the player joined. */
  slot: number
  score: number
  kind: WireVehicleKind
  /** The vehicle's configuration (cleanVehicleConfig). Absent means the standard build, 0. */
  vcfg?: number
  /** Body and accent colours, #rrggbb. */
  colors: [string, string]
  /** The trim colour, #rrggbb (issue 529). Absent means DEFAULT_TRIM, as every older client and room sends. */
  trim?: string
  /** Absent on older clients and for stock orange. */
  skin?: string
  /** A vehicle simulated by the host rather than a person. */
  bot?: boolean
  /**
   * "Bots may play with me" (the person's own setting): false asks the host's bots never to
   * grab them for fun. Absent means yes, which is what an older client that never sends it gets;
   * the stop words in chat still work for everyone. It never means the person is away or in the
   * lobby: the room reads presence from `race-ready` and from states (#944).
   */
  play?: boolean
  /**
   * Where the player is, never finer than a first-level region: ISO 3166-1 alpha-2 country ("US")
   * and the region's name ("Texas"). Absent when unknown or when the player turned sharing off
   * (shareLocation in hello and profile): then the room sends no location for them to anyone.
   */
  country?: string
  region?: string
  /** What the player is on, from the fixed list in shared/device.ts, and a model only where the browser volunteers one (Android). Display only. */
  deviceLabel?: string
  deviceModel?: string
  /** Muted for everyone by a moderator (shared/moderation.ts): the room relays none of their chat. */
  muted?: true
  /**
   * What the room vouches for about this player: 'creator' when its latest key proved the creator
   * key (server/creator.ts). Set only by the room; any role a client sends is ignored. Absent
   * for everyone else and from older rooms; an older client ignores it and shows no badge.
   * A general field so later roles (a moderator, say) need no protocol change.
   */
  role?: PlayerRole
  /** A bot's personality as it drives now: its nature with any moderator overrides on top, each 0..1. */
  traits?: BotTraits
  /** A bot's own nature, before overrides (what a reset returns to). Only the host can know it, so it reports it. */
  nature?: BotTraits
}

/** Roles the room may assert on a PlayerInfo. Kept equal to server/creator.ts ROLES. */
export type PlayerRole = 'creator'

/** A bot's personality traits (src/bots/mind/personality.ts), each 0..1. */
export const BOT_TRAITS = ['boldness', 'curiosity', 'sociability', 'mischief', 'patience'] as const
export type BotTrait = typeof BOT_TRAITS[number]
export type BotTraits = Partial<Record<BotTrait, number>>
/**
 * Per-player playful-bot consent and cooldown state synced through the room so a stop request,
 * cord-break opt-out, or the ten-minute cooldown survives world rebuilds, reconnects, and host
 * changes (#978). `cooldown` is remaining seconds (0..600) from the moment sent.
 */
export interface BotPlayState {
  stopped?: boolean
  cooldown?: number
  played?: boolean
  breaks?: number
}
/** A moderator's change to one bot: a number sets that trait, null drops its override (back to the bot's nature). */
export type BotTraitsPatch = Partial<Record<BotTrait, number | null>>

/**
 * Game modes, the value of the shared parameter `game.mode`.
 *
 * Explore is the default: no game is running. Nobody is "it", there is no hill, and nothing
 * scores; the tools still push things about as toys. Tag and King of the Hill run only when
 * a player chooses them. Explore took a new number so that 0 and 1 keep meaning what they
 * always did. Protocol 2 is retained: frozen clients tolerate numeric mode 2, though
 * their older interface may label it incorrectly. The optional hello modes field marks
 * clients whose initial Tag setting is a choice rather than the retired default.
 */
export const MODE_TAG = 0
export const MODE_KOTH = 1
export const MODE_EXPLORE = 2

/**
 * The King of the Hill zone: a ring (or, with inner 0, a disc) around a centre, between two
 * heights. Computed from the terrain by the host and sent to the server, which does not
 * generate terrain.
 */
export interface HillZone {
  x: number
  z: number
  inner: number
  outer: number
  yMin: number
  yMax: number
}

/**
 * Side of the world's tile in metres for each `terrain.planetSize` (0 small, 1 medium, 2
 * large). The room server needs it to measure distances on a wrapping world and cannot load
 * the terrain generator; a test keeps this equal to the generator's PLANET_SIZES.
 */
export const WRAP_SIZES = [1024, 2048, 4096] as const

/** Smallest and largest tile, and the step every tile is a whole number of (64 cells of 4 m). */
export const TILE_MIN = 1024
export const TILE_MAX = 4096
export const TILE_STEP = 256

/**
 * Side of the world's tile in metres for a stored `terrain.planetSize`: 1024 × 2^stored,
 * rounded to whole TILE_STEPs. So 0, 1 and 2, the three old sizes, stay exactly 1024, 2048
 * and 4096 m, and every value between is a size between. Anything else that could be stored
 * (out of range, not a number) is clamped, so this is always a whole tile, never 0 or NaN.
 * The room server and the terrain generator both use it.
 */
export function tileSize(stored: unknown): number {
  const v = typeof stored === 'number'
    ? stored
    : typeof stored === 'string' && stored.trim() !== ''
      ? Number(stored)
      : Number.NaN
  const exponent = Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 1
  return Math.min(TILE_MAX, Math.max(TILE_MIN, Math.round((TILE_MIN * 2 ** exponent) / TILE_STEP) * TILE_STEP))
}

/** Sanity limits for a zone sent by a client. Returns a clean copy, or null. */
export function cleanZone(raw: unknown): HillZone | null {
  if (!raw || typeof raw !== 'object') return null
  const z = raw as HillZone
  const nums = [z.x, z.z, z.inner, z.outer, z.yMin, z.yMax]
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  if (Math.abs(z.x) > 20000 || Math.abs(z.z) > 20000) return null
  if (z.inner < 0 || z.outer > 2000 || z.outer - z.inner < 4) return null
  if (z.yMax - z.yMin < 2 || z.yMax - z.yMin > 2000 || Math.abs(z.yMin) > 10000) return null
  return { x: z.x, z: z.z, inner: z.inner, outer: z.outer, yMin: z.yMin, yMax: z.yMax }
}

/** `wrapSize` is the side of a wrapping world in metres (0 or absent: it does not wrap). */
export function inZone(zone: HillZone, p: readonly number[], wrapSize = 0): boolean {
  const d = wrapSize > 0 ? wrapDistance(p[0], p[2], zone.x, zone.z, wrapSize) : Math.hypot(p[0] - zone.x, p[2] - zone.z)
  return d >= zone.inner && d <= zone.outer && p[1] >= zone.yMin && p[1] <= zone.yMax
}

/** King of the Hill state. */
export interface KothState {
  zone: HillZone | null
  /** Player alone in the zone and scoring, or 0. */
  holder: number
  /** Two or more vehicles in the zone: nobody scores. */
  contested: boolean
  /** Who won the last round, shown until `resetAt`. */
  winner: number
  /** Server seconds when the round resets after a win, or 0. */
  resetAt: number
  /** Players and bots stuck in the lava, with the server second each counts again. Nothing
   * is ever removed from play; a stuck vehicle only sits out of the hill count. */
  out: Record<number, number>
}

/** Shared game state the server owns. */
export interface GameState {
  /** MODE_TAG or MODE_KOTH. */
  mode: number
  koth: KothState
  /** Player id of whoever is "it", or 0 for nobody. */
  it: number
  scores: Record<number, number>
  /** Player id of the host: the first player in, then the longest connected. */
  host: number
  /**
   * Player id of whoever started this world, who builds in it and says whether everyone else may
   * (#542, shared/buildState.ts buildEveryone), or 0 while they are away. It does not follow `host`, which moves on when the host looks at another tab.
   * Absent from a room that predates it.
   */
  builder?: number
  /** While true only the host may change 'world' parameters. */
  locked: boolean
}

/** A laser shot. Every client simulates it from the same origin, direction and time. */
export interface ShotInfo {
  /** Unique per shooter. */
  id: number
  /** Muzzle position. */
  o: Vec3
  /** Unit direction. */
  d: Vec3
  /** Legacy launch boost field. Current clients send zero. */
  boost: number
  /** Server clock seconds at the moment of firing. */
  t: number
  /**
   * Kind: absent for the tag beam, 'red' for Big Red (src/gear/bigRedParams.ts), 'pester'
   * for a Pester (src/gear/pester), which chases vehicle `to`.
   */
  k?: 'red' | 'pester'
  to?: number
}

/**
 * A player's Bungee cord (src/gear/bungee). Sent by its owner whenever it changes and
 * every two seconds while attached; the room checks and relays it. Positions are canonical.
 * `hook`: launched from `o` with velocity `d` (m/s) at server time `t`. `on`: attached to
 * vehicle `to`, or to the ground at `at` with surface normal `n`, with `r` metres of cord out.
 */
export type CordWire =
  | { s: 'hook'; o: [number, number, number]; d: [number, number, number]; t: number }
  // e: 'nose' when tied to the target vehicle's front grapple point (#579); absent, its rear tow receiver.
  // oe: 'nose' when leaving the puller's front grapple point (#657); absent, its rear tow receiver.
  // sh, sn: tied to a moving creature (a whale shark, #717): its key and the hook point in its own
  // frame. `at` is then where that point was as sent, so the room checks reach as for the ground.
  | { s: 'on'; to?: number; e?: 'nose'; oe?: 'nose'; at?: [number, number, number]; n?: [number, number, number]; sh?: number; sn?: [number, number, number]; r: number }
  | { s: 'off' }

/**
 * Yoink (src/gear/yoink): `grab` starts carrying vehicle `to` in front of the sender;
 * `fling` gives `to` the velocity change `v` (m/s) and ends any carry, and is also a gust's
 * shove; `drop` ends a carry with no fling. The carried vehicle's own client does the pushing.
 */
export type YoinkWire =
  | { s: 'grab'; to: number }
  | { s: 'fling'; to: number; v: [number, number, number] }
  | { s: 'drop'; to: number }

/**
 * Shared-room Portal Gun placement or pair close (src/gear/portal, #37).
 * Each connected player holds at most one active A/B pair (slot 0 = A amber, slot 1 = B cyan).
 */
export type PortalWire =
  | { slot: 0 | 1; p: [number, number, number]; n: [number, number, number]; up: [number, number, number] }
  | { slot: 'clear' }

export interface PortalEntryWire {
  from: number
  slot: 0 | 1
  p: [number, number, number]
  n: [number, number, number]
  up: [number, number, number]
}

export interface RaceParticipant {
  id: number
  name: string
  status: 'racing' | 'finished' | 'withdrawn'
}

/** Host simulation proposal. The room supplies canonical names and bounds phase deadlines. */
export interface RaceUpdate {
  id: string
  revision: number
  phase: 'countdown' | 'running' | 'finished' | 'cancelled'
  remainingMs: number
  destination: { label: string; x: number; y: number; z: number; radius: number }
  participants: RaceParticipant[]
  winnerId: number | null
  reason?: string
}

export interface RaceState extends RaceUpdate {
  /** Room-clock seconds corresponding to remainingMs. */
  updatedAt: number
  /** Preserved when the winner leaves or changes their name. */
  winnerName: string | null
}

export const RACE_COUNTDOWN_MS = 5000
export const RACE_RUNNING_MS = 120000
export const RACE_RESULT_MS = 8000
export const RACE_COOLDOWN_MS = 90000

/** A room answers one player's 'arch-clocks' at most this often, ms, and asks the two far rooms no oftener (#993). */
export const ARCH_CLOCKS_GAP_MS = 10_000

export type ClientMessage =
  | { type: 'leave' }
  /** Voice (shared/voice.ts). Join asks the room for an SFU session; `listen` publishes no mic. */
  | { type: 'voice-join'; listen?: boolean }
  | { type: 'voice-leave' }
  /** The browser's offer carrying its one microphone track, sent once per generation. */
  | { type: 'voice-publish'; gen: number; sdp: string; mid: string }
  /** The browser's answer to an SFU offer (voice-offer). */
  | { type: 'voice-answer'; gen: number; sdp: string }
  /** Fresh TURN credentials before the current ones expire. */
  | { type: 'voice-ice'; gen: number }
  /**
   * What hour is it in the two worlds this private world's rings lead to (#993)? It names no room: the server works out
   * which two they are, so only somebody who could drive there is told. Only to a room whose welcome says `archClocks`. One without rings says nothing.
   */
  | { type: 'arch-clocks' }
  | { type: 'voice-channel'; channel: VoiceChannel }
  /** Players this listener has muted: the room stops sending their speech. */
  | { type: 'voice-mutes'; ids: number[] }
  /** How far from their own vehicle this listener can hear, in metres (voiceReach), so the room can stop sending Nearby speakers beyond it (#856). Sent only to a room whose voice-session carried `earshot`. */
  | { type: 'voice-range'; m: number }
  /** Whether this player's own microphone is open: sent on joining voice and on every change (#966). */
  | { type: 'voice-mic'; open: boolean }
  /**
   * `resume` is a random secret this tab keeps for this room. In a room with `game.rejoin`
   * on, a player who drops and says hello again with the same secret within the grace time
   * carries on as the same player. It is never sent to other players.
   * `page` is random per page load: a hello with the same secret and the same page is that page
   * reconnecting, and takes its place back at once; a duplicated tab has the secret, not the page.
   */
  /**
   * Launch analytics fields (src/net/analytics.ts, server/analytics.ts), all optional and newer:
   * an older room ignores them, and a frozen client sends none (its session still counts).
   * aid: the anonymous id; build: client version; device: phone, tablet or desktop; backend:
   * webgpu or webgl2; quality: level 0 to 5; ref: the entry campaign tag (?ref=).
   * `creator`: the creator key this device holds (src/core/creatorKey.ts), sent so the room can
   * grant the creator role. Never relayed, stored or logged; a wrong one is treated as absent.
   * `claim`: the short-lived proof for the first join of a generated public world.
   * `startedWorld`: after a dropped connection only, whether the room it dropped from had this player down as who
   * started its world (GameState.builder). A deploy brings everybody back to a new room, in no order (#542).
   */
  | { type: 'hello'; v: number; buildSync?: 1; largeWelcome?: true; sparseWorld?: true; modes?: 2; alpineRelief4?: true; terrainRevision?: number; name: string; params?: Record<string, ParamWireValue>; kind?: string; vcfg?: number; colors?: [string, string]; trim?: string; skin?: string; resume?: string; claim?: string; startedWorld?: boolean; page?: string; drop?: DropReport; play?: boolean
      /** A named Alpine world proposal. Only a room with no established world may adopt it. */
      alpineCreation?: Record<string, ParamWireValue>
      /** Show my region and country to others (default true); my device (shared/device.ts), display only. */
      shareLocation?: boolean; deviceLabel?: string; deviceModel?: string
      aid?: string; build?: string; device?: string; backend?: string; quality?: number; ref?: string; creator?: string
      /** Device and graphics capability, once per session (src/net/deviceFacts.ts, server/analytics.ts cleanDevice). */
      dev?: object }
  /**
   * Change vehicle kind, colours or name after joining. `name` is optional and newer: an older
   * room ignores it, and the name then changes at the next join. The room cleans and
   * de-duplicates a name exactly as at hello, and takes at most one rename per
   * RENAME_INTERVAL_MS; an ignored rename is answered with the player's current profile.
   */
  | { type: 'profile'; kind?: string; vcfg?: number; colors?: [string, string]; trim?: string; skin?: string; name?: string; play?: boolean; shareLocation?: boolean }
  /** Re-check the portal on this socket. Only the request number returns to the sender. */
  | { type: 'creator-key'; creator?: string; request: number }
  /** Moderators only (shared/moderation.ts): mute a player for everyone, or lift it. */
  | { type: 'mute'; id: number; muted: boolean }
  /** Moderators only: eject a player, kept out of this world for the chosen time, or remove a bot. */
  | { type: 'eject'; id: number; banish?: BanishChoice }
  /** Report another person in this room (#249). Accepted only when welcome announced `canReport`. */
  | { type: 'report'; id: number; reason: ReportReasonId; note?: string }
  /** Moderators only: this world's active banishes, and lifting one. */
  | { type: 'banishes' }
  | { type: 'unbanish'; ref: string }
  /** Moderators only: set one bot's personality traits (clamped to 0..1, unknown traits dropped). */
  | { type: 'bot-traits'; bot: number; traits: BotTraitsPatch }
  /** Host only: switch one bot's vehicle kind. */
  | { type: 'bot-kind'; bot: number; kind: WireVehicleKind }
  /** Host only: persist and broadcast one player's playful-bot consent and remaining cooldown (#978). */
  | { type: 'bot-play'; player: number; stopped?: boolean; cooldown?: number; played?: boolean; breaks?: number }
  /**
   * The grabbed player asks player (or bot) `from` to let go of the cord it has tied to them: a
   * press of their own Grapple, or a double tap of brake. The room checks that `from`'s cord is
   * on the sender and relays it to whoever simulates `from`. Newer: an older owner ignores it,
   * and the cord's stretch snap still frees them.
   */
  | { type: 'unhook'; from: number }
  | { type: 'ping'; t: number }
  | { type: 'param'; id: string; value: ParamWireValue }
  /**
   * Several world settings changed in one action (a pasted world, a card reset, the changes
   * replayed after a dropout), at most MAX_PARAM_BATCH. The room treats each exactly as a
   * `param`, in the order given, and answers each the same way. Sent only to a room whose
   * welcome says `paramBatch`: an older room counts the type as malformed (#967).
   */
  | { type: 'params'; values: Record<string, ParamWireValue> }
  /** Optional bot actor: only the current host may act for a live bot it simulates. */
  | { type: 'fire'; shot: ShotInfo; bot?: number }
  /**
   * Sent by the victim's own client: "shot `shot` from `shooter` hit me". The host also
   * reports hits on bots, naming the bot as `victim`.
   */
  | { type: 'hit'; shooter: number; shot: number; victim?: number }
  /**
   * Plasma Thunder went off (src/gear/thunderRules.ts). contact or fuse: sent by the client
   * that judges `victim` (its own client; the host for a bot), like a hit. end: sent by the
   * shooter's client (the host for a bot's shot). The room takes the first for each shot.
   */
  | { type: 'detonate'; shooter: number; shot: number; at: Vec3; cause: 'contact' | 'fuse' | 'end'; victim?: number }
  /**
   * Sent by a client whose vehicle touched another player's vehicle. `push` is the velocity
   * change, m/s, the rammer's client worked out for the other vehicle; the server relays it
   * to that player as `shove`. See src/net/shove.ts.
   */
  | {
    type: 'ram'; other: number; push?: [number, number, number]
    /**
     * Newer, host only: the rammer is bot `bot`, against bot `other` (the host simulates both,
     * so nobody else can see the contact). Sent only to a room whose welcome says `botRams`: an
     * older room would credit the host's own player.
     */
    bot?: number
  }
  /** Host only: lock or unlock shared parameters for everyone else. */
  | { type: 'lock'; locked: boolean }
  /** Host only: the King of the Hill zone it computed from the terrain. */
  | { type: 'zone'; zone: HillZone }
  /**
   * My vehicle (or, from the host, bot `bot`) is stuck in the lava. `held`: it stays stuck
   * until a `freed` follows (players are never moved out of the lava). Without it, an older
   * bundle: stuck for the return delay, after which it was lifted back to its pad.
   */
  | { type: 'stuck'; bot?: number; held?: boolean }
  /** My vehicle crawled out of the lava: it counts on the hill again. */
  | { type: 'freed' }
  /**
   * A safety net moved my vehicle: it fell out of the world or its position stopped being a
   * number. Always a bug; the server logs it (no names). See BoundsGuard in src/modes/Tag.ts.
   */
  | { type: 'rescued'; cause: 'fell' | 'outside' | 'nonfinite' | 'underground' }
  /** The old name for `stuck`, still accepted from tabs holding an older bundle. */
  | { type: 'died'; cause: 'lava' | 'fell'; bot?: number }
  /** Put the shared world back to defaults (allowed whenever moving a shared slider is). */
  | { type: 'reset' }
  /** Host only: which vehicle bot `id` is, so guests build the same kind (mixed bot fleets). */
  | { type: 'bot'; id: number; kind: string; vcfg?: number; traits?: BotTraits }
  /**
   * The host stopped simulating this bot (fewer bots asked for, quality shedding, a new world):
   * the room drops it now and tells everyone with the usual leave, instead of after
   * BOT_EXPIRY_MS without its states. Older rooms ignore it and still expire the bot.
   */
  | { type: 'bot-leave'; bot: number }
  /** My Bungee cord changed. */
  | { type: 'cord'; cord: CordWire; bot?: number }
  /** I grabbed, flung or dropped a vehicle with Yoink. */
  | { type: 'yoink'; y: YoinkWire; bot?: number }
  /** I opened or closed a Portal Gun doorway (#37). Sent only when welcome carries `portalSync`. */
  | { type: 'portal'; portal: PortalWire }
  /**
   * My Plasma Thunder charge and where it is aimed (shared/chargeAim.ts): a packed aim while
   * charging, -1 when the charge ends. `bot`: the host speaks for a bot it simulates. Sent only
   * to a room whose welcome says `chargeAim`: an older room counts the type as malformed.
   */
  | { type: 'charge'; c: number; bot?: number }
  /**
   * My horn just sounded at this pitch in Hz (#847). Sent only to a room whose welcome says
   * `horn`: an older room counts the type as malformed. With `hold` it is still sounding, and
   * `end` follows when I let go, with how long I held it in ms (#1039). A room from before that
   * passes on the first as a single toot and drops the second.
   */
  | { type: 'horn'; hz: number; hold?: true }
  | { type: 'horn'; end: number }
  /**
   * A human announces their own driving state; lobby spectators default to ineligible for races.
   * This is also the room's only word on presence in play (#944): after `driving: false` the
   * sender cannot hold the hill, keep "it" or be preferred as host until it says true again.
   * A client that never sends it counts as playing. Not to be confused with `PlayerInfo.play`,
   * the bots preference, which says nothing about presence.
   */
  | { type: 'race-ready'; driving: boolean }
  | { type: 'race'; race: RaceUpdate }
  /** A participant withdraws themselves, never another vehicle. */
  | { type: 'race-leave'; id: string }
  /**
   * One part of a whole half of this world's build (#542, shared/buildState.ts): `h` 'p' pieces or
   * 's' stamps, for world `w`, send `q`, part `i` of `n`. Sent only to a room whose welcome says `buildSync`,
   * and only by whoever started the world: it starts a build or replaces much of one. `as`: for each
   * item 0, or which name in `who` (from 1, on the last part) made it on an earlier visit. Answered by `build-ok` or `build-no`.
   */
  | { type: 'build'; h: BuildHalf; w: string; q: number; i: number; n: number; d: unknown[]; as?: number[]; who?: string[] }
  /**
   * One change to one half: items to add, numbers to take away. `lift`: pieces set higher or lower
   * where they stand (WireLift), from whoever started the world only, when the ground under them has
   * moved. `q` rises with each. Answered by the room's `build-edit`, or by `build-no`.
   */
  | { type: 'build-edit'; h: BuildHalf; w: string; q: number; add: unknown[]; drop: number[]; lift?: WireLift[] }
  /**
   * A line of chat (shared/chat.ts). `bot`: the host speaks for bot `bot` it simulates.
   * Optional for older peers: an older room ignores the type, an older client never sends it.
   */
  | { type: 'chat'; text: string; bot?: number }
  /**
   * An animal's trip off its round, proposed by the client of the person (or bot) it concerns
   * (shared/creatureEvents.ts). Sent only to a room whose welcome carries `creatures`: an older
   * room counts the type as malformed.
   */
  | { type: 'creature'; e: CreatureEventWire }
  /**
   * The host's bots start a tune on their horns (shared/botTune.ts, issue 1023). Sent only to a
   * room whose welcome says `tunes`: an older room counts the type as malformed.
   */
  | { type: 'tune'; e: HornTuneWire }

export type TagEvent =
  | 'default' | 'ram' | 'laser' | 'score' | 'leave' | 'lock' | 'host' | 'mute' | 'eject'
  // King of the Hill
  | 'mode' | 'capture' | 'contest' | 'free' | 'stuck' | 'dunk' | 'win' | 'reset'

export type ServerMessage =
  /** Voice (shared/voice.ts): a session for this join, with its ICE servers. */
  | { type: 'voice-session'; gen: number; iceServers: VoiceIceServer[]; ttl: number; /** This room applies earshot and takes `voice-range` (#856). */ earshot?: true }
  | { type: 'voice-answer'; gen: number; sdp: string }
  /** The SFU's offer adding subscriptions; each mid plays speaker `from`. */
  | { type: 'voice-offer'; gen: number; sdp: string; tracks: { mid: string; from: number }[] }
  /** Subscriptions the room closed (the speaker left, or was muted by this listener). */
  | { type: 'voice-drop'; gen: number; mids: string[] }
  | { type: 'voice-ice'; gen: number; iceServers: VoiceIceServer[]; ttl: number }
  | { type: 'voice-end'; reason: VoiceEndReason }
  /** Player `from` joined (enabled) or left voice. */
  | { type: 'voice-ready'; from: number; enabled: boolean }
  | { type: 'voice-channel'; from: number; channel: VoiceChannel }
  /**
   * Whose microphone is open to this room and whose is off, by player id, sent to everyone in it
   * (#966). The whole list each time, so nobody can be left showing an old word. A player in
   * neither list is not in voice, is only listening, or has an older build that cannot say.
   */
  | { type: 'voice-mics'; open: number[]; off: number[] }
  | {
      type: 'welcome'
      /** The room accepts live portal changes. Only an unconfigured local server accepts short keys. */
      creatorSync?: 'strict' | 'local'
      v: number
      id: number
      slot: number
      room: string
      /** This server does not clamp Alpine relief 4 to a different terrain. */
      alpineRelief4?: true
      /** public, universe or private (shared/moderation.ts): who may moderate here. */
      roomKind?: 'public' | 'universe' | 'private'
      /** Bots' personality overrides set in this room, by bot id. */
      botTraits?: Record<number, BotTraits>
      /** Bots' vehicle overrides set in this room, by bot id. */
      botKinds?: Record<number, BotVehicleKind>
      /**
       * Playful-bot consent and remaining cooldown per human player id (#978).
       * Present (even empty) only from a room that accepts `bot-play` updates.
       */
      botPlay?: Record<number, BotPlayState>
      players: PlayerInfo[]
      params: Record<string, ParamWireValue>
      game: GameState
      serverTime: number
      /** Where the room's clouds are (#871): its record, or null while nobody has moved their sliders. Absent from older rooms. */
      clouds?: CloudRecord | null
      race?: RaceState | null
      /** This room understands a ram reported for a bot (`ram.bot`). Absent from older rooms. */
      botRams?: true
      /** This room takes several world settings in one `params` message (#967). Absent from older rooms. */
      paramBatch?: true
      /** This room relays Plasma Thunder's charge and aim (`charge`). Absent from older rooms. */
      chargeAim?: true
      /** This room relays horns (`horn`, #847). Absent from older rooms. */
      horn?: true
      /** This room answers `arch-clocks` (#993). Absent from older rooms, which would log the question as malformed. */
      archClocks?: true
      /** This room relays the bots' horn tunes (`tune`, #1023). Absent from older rooms. */
      tunes?: true
      /** Voice is available in this room (configured and not switched off on the server). */
      voice?: true
      /** Player reporting is available in this room (optional email binding configured on the server). */
      canReport?: true
      /** This room carries player-built bases and shaped ground (`build`, #542). Absent from older rooms. */
      buildSync?: true
      /** The world the room holds a build for; its parts follow the welcome. Absent when it holds none. */
      buildWorld?: string
      /**
       * Animal trips still playing (shared/creatureEvents.ts), so a newcomer sees what everyone
       * else sees. Present, even empty, only from a room that accepts `creature` records.
       */
      creatures?: CreatureEventWire[]
      /** Only one Chime visit can be active. Older rooms omit its vehicle. */
      chimeVehicle?: WireVehicleKind
      /** This room relays shared Portal Gun pairs (`portal`, #37). Absent from older rooms. */
      portalSync?: true
      /** Active portals currently open in this room, replayed to late joiners (#37). */
      portals?: PortalEntryWire[]
      /**
       * This room relays ice floe records (BIN_FLOE_STATE, #1019) and sends the live ones as binary
       * frames straight after this welcome. Absent from older rooms: a client then simulates floes alone.
       */
      floes?: true
    }
  | { type: 'pong'; t: number; serverTime: number }
  | { type: 'join'; player: PlayerInfo }
  | { type: 'profile'; player: PlayerInfo; creatorRequest?: number }
  | { type: 'leave'; id: number }
  /** `from` is 0 when the server is correcting a rejected change back to the room's value. */
  | { type: 'param'; id: string; value: ParamWireValue; from: number }
  | { type: 'fire'; from: number; shot: ShotInfo }
  | { type: 'hit'; shooter: number; victim: number; shot: number }
  /** Where Plasma Thunder shot `shot` from `shooter` went off, the room's word, once per shot. */
  | { type: 'detonated'; shooter: number; shot: number; at: Vec3; cause: 'contact' | 'fuse' | 'end'; victim?: number }
  /** Player `from` rammed you: the velocity change to apply if your own physics missed it. */
  | { type: 'shove'; from: number; push: [number, number, number] }
  /** Relayed: player `by` asks the cord of `owner` (you, or a bot you simulate) to let go of them. */
  | { type: 'unhook'; by: number; owner: number }
  /** Player `from`'s Bungee cord, relayed at server time `t`. */
  | { type: 'cord'; from: number; cord: CordWire; t: number }
  /** Player `from` used Yoink on vehicle `y.to`. */
  | { type: 'yoink'; from: number; y: YoinkWire }
  /** Player `from` placed or closed a portal (#37). Older clients ignore it. */
  | { type: 'portal'; from: number; portal: PortalWire }
  /**
   * To its owner only: the room did not take the portal placed in `slot` at `p` (#1038). `held` is
   * what the room still has in that slot, null for nothing. Older clients ignore it.
   */
  | { type: 'portal-refused'; slot: 0 | 1; p: [number, number, number]; held: Omit<PortalEntryWire, 'from' | 'slot'> | null }
  /** Player `from`'s Plasma Thunder charge and aim (shared/chargeAim.ts), relayed; -1 when it ends. Older clients ignore it. */
  | { type: 'charge'; from: number; c: number }
  /** Player `from` sounded their horn at this pitch in Hz (#847), relayed. Older clients ignore it. */
  | { type: 'horn'; from: number; hz: number; hold?: true }
  /** Player `from` let go of a horn sent with `hold`, `end` ms after it began (#1039). The room sends it for them if they cannot. */
  | { type: 'horn'; from: number; end: number }
  | { type: 'race'; race: RaceState | null }
  /**
   * Somebody moved a slider that moves the clouds (#871): where they were at that moment, and what moves them since. Null: by the
   * plain formula from here on, after a reset whose settings had to come one by one.
   */
  | { type: 'clouds'; record: CloudRecord | null }
  /** One part of a half of the room's build for world `w` (#542), at revision `rev`, with each item's number and author. Only to clients whose hello said `buildSync`. */
  | { type: 'build'; h: BuildHalf; w: string; rev: number; i: number; n: number; d: unknown[]; ns: number[]; as: number[] }
  /**
   * Who made what stands in the room, before its halves. `you`: this player's place in the list, -1 for
   * none yet. `past`: a friend whose work whoever started the world brought back. `lost`: the numbers a
   * restart of the room may have lost, from the first up to the second.
   */
  | { type: 'build-authors'; w: string; you: number; lost: [number, number]; list: { a: number; name: string; past?: true }[] }
  /** An edit the room took, to everyone: the items by author `a` numbered from `n`, and the numbers gone. `q` is its sender's (`from`). `as`: each item's author, when some went back to the friend who had made them. */
  | { type: 'build-edit'; h: BuildHalf; w: string; n: number; a: number; from: number; q: number; add: unknown[]; as?: number[]; drop: number[]; lift?: WireLift[]; name?: string }
  /** A whole half taken: its items are numbered from `n`, and `who` gives each name sent its place among the authors. */
  | { type: 'build-ok'; h: BuildHalf; w: string; q: number; n: number; who: number[] }
  /** A send refused, all of it, to its sender alone. */
  | { type: 'build-no'; h: BuildHalf; q: number; why: BuildRefusal }
  | { type: 'game'; game: GameState; event?: TagEvent; actor?: number; target?: number
      /** event 'host': the previous host and why it changed. event 'mute': the new state. */
      from?: number; reason?: 'left' | 'away' | 'ejected'; muted?: boolean }
  /**
   * To an ejected player only, just before the room closes the socket with CLOSE_EJECTED, and to a
   * banished person who tries to come back. It concerns this one world. seconds: time left, null
   * for permanent; banish 'none' means they may rejoin when they like.
   */
  | { type: 'ejected'; by: number; banish: BanishChoice; seconds: number | null }
  /** To a moderator: this world's active banishes (names at the time, time left, no identities). */
  | { type: 'banishes'; list: { ref: string; name: string; seconds: number | null }[] }
  /** To a moderator whose banish could not be kept: the world's list is full of permanent ones. */
  | { type: 'banish-refused'; reason: 'full' }
  /** One bot's effective trait overrides, to everyone. */
  | { type: 'bot-traits'; bot: number; traits: BotTraits }
  /** One bot's host-selected vehicle kind, to everyone. */
  | { type: 'bot-kind'; bot: number; kind: BotVehicleKind }
  /** One player's playful-bot consent and remaining cooldown (null clears it), to everyone (#978). */
  | { type: 'bot-play'; player: number; state: BotPlayState | null }
  /**
   * The room's world was replaced: set every world parameter to its default, then apply
   * `params`. `idle`: nobody was playing; `host`: player `from` asked for defaults; `join`:
   * the first player into an idle reset room brought their world.
   */
  | { type: 'reset'; reason: 'idle' | 'host' | 'join'; from: number; params: Record<string, ParamWireValue>; game: GameState }
  /** `room`: only from an overflow public room refusing (server/registry.ts), so a retry can
   * name it; absent everywhere else, so other refusals are unchanged on the wire. */
  | { type: 'error'; message: string; room?: string }
  /**
   * This client runs another release than the one the room server serves, so it has been
   * seated with players on its own release only (#836). `current` is the release everyone
   * else is on. Sent once, straight after the socket opens, and only to such a client.
   */
  | { type: 'release'; current: string }
  /**
   * A line of chat from player or bot `from`, cleaned and filtered by the room, at server
   * time `t`. Sent to everyone in the room, the speaker included. Older clients ignore it.
   */
  | { type: 'chat'; from: number; text: string; t: number }
  /** Your line was not relayed: `rate` (try again in `wait` seconds) or `off` (the host turned chat off). */
  | { type: 'chat-refused'; reason: 'rate' | 'off' | 'muted'; wait?: number }
  /** Result of a player report (#249): sent only back to the reporter. */
  | { type: 'report-result'; id: number; ok: boolean; status: ReportStatus; wait?: number }
  /** An animal's trip the room accepted, to everyone, its sender included. Older clients ignore it. */
  | { type: 'creature'; e: CreatureEventWire; chimeVehicle?: WireVehicleKind }
  /** Only to the proposer, so a declined step never starts on just one screen. */
  | { type: 'creature-refused'; e: CreatureEventWire }
  /**
   * Only to who asked: the clocks of the next and the previous world's room (PublicRoomClock in publicRooms.ts). Null where a
   * driver would start a new world, and just the same where that room did not answer.
   */
  | { type: 'arch-clocks'; clocks: [next: unknown, previous: unknown] }
  /** The bots start a tune on their horns (#1023), to everyone, the host included. Older clients ignore it. */
  | { type: 'tune'; e: HornTuneWire }

export const MAX_JSON_BYTES = 8192
/** The most settings one `params` message may carry. More are sent as further messages. */
export const MAX_PARAM_BATCH = 100
// The room retains its registered world settings and up to 256 additional ids. A 64-character id, finite number and JSON punctuation
// fit in 96 characters. Keep the ordinary message budget for the hello envelope.
export const maxHelloChars = () => MAX_JSON_BYTES + (params.worldCount + MAX_EXTRA_ROOM_PARAMS) * 96
// Each seat can occur in the roster, scores, hill and race, including escaped names.
const maxWelcomeChars = () => maxHelloChars() + (MAX_ROOM_PLAYERS + MAX_BOTS) * 1024
// WebSocket payload limits use UTF-8 bytes. One UTF-16 code unit needs at most three.
export const maxClientFrameBytes = () => 3 * maxHelloChars()
export const MAX_NAME_LENGTH = 24
/** The least time between two renames by one player, so a name cannot flood a room. */
export const RENAME_INTERVAL_MS = 2000

/** Parse a control message without throwing. Returns null on anything malformed. */
export function parseJson<T>(text: string, handshake?: 'hello' | 'welcome', onOversize?: (length: number) => void): T | null {
  if (typeof text !== 'string') return null
  // Voice negotiation carries SDP and may use the larger voice budget (shared/voice.ts).
  const limit = Math.max(MAX_VOICE_JSON_BYTES, !handshake ? 0 : handshake === 'hello' ? maxHelloChars() : maxWelcomeChars())
  if (text.length > limit) {
    onOversize?.(text.length)
    return null
  }
  try {
    const v = JSON.parse(text)
    if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.prototype.hasOwnProperty.call(v, 'type') || typeof v.type !== 'string') {
      return null
    }
    if (text.length > MAX_JSON_BYTES && v.type !== handshake && !(text.length <= MAX_VOICE_JSON_BYTES && VOICE_SDP_MESSAGES.has(v.type))) {
      onOversize?.(text.length)
      return null
    }
    return v as T
  } catch {
    return null
  }
}

export function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
}

/**
 * Sent once, on the hello after a reconnect: what the browser saw when the previous socket
 * died. Numbers and short enums only (no names, rooms, addresses or anything typed), so the
 * room can log it on the rejoin line and tell a closed tab, a frozen page, a long stall and a
 * network drop apart. Milliseconds are -1 when unknown.
 */
export interface DropReport {
  /** WebSocket close code and reason (the reason only if a short word), and wasClean. */
  code: number; reason: string; clean: boolean
  /** Whether the socket had opened; how long it was open; since it last received and sent. */
  wasOpen: boolean; openMs: number; rxMs: number; txMs: number
  /** Page visibility at the close, and milliseconds since it was last hidden or frozen. */
  vis: 'visible' | 'hidden'; hiddenMs: number; frozenMs: number
  /** navigator.onLine at the close, and the longest frame in the five seconds before it. */
  online: boolean; frameMs: number
}

const DROP_REASONS = new Set(['silent', 'replaced', 'protocol', 'full', 'going away', 'open handler failed'])

/** A DropReport from the wire, made safe to log: clamped numbers, known enums, a short word. */
export function cleanDropReport(raw: unknown): DropReport | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const ms = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.max(-1, Math.min(1e8, Math.round(v))) : -1
  // Only the reasons the room and the browser are known to give; anything else, which could
  // be text someone typed, is 'other'.
  const reason = typeof r.reason === 'string' && DROP_REASONS.has(r.reason) ? r.reason : r.reason ? 'other' : ''
  return {
    code: typeof r.code === 'number' && Number.isInteger(r.code) && r.code >= 0 && r.code <= 4999 ? r.code : -1, reason, clean: r.clean === true,
    wasOpen: r.wasOpen === true, openMs: ms(r.openMs), rxMs: ms(r.rxMs), txMs: ms(r.txMs),
    vis: r.vis === 'hidden' ? 'hidden' : 'visible', hiddenMs: ms(r.hiddenMs), frozenMs: ms(r.frozenMs),
    online: r.online !== false, frameMs: ms(r.frameMs),
  }
}
