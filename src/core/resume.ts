/** Tab-local recovery. Read before building terrain; restore only after room welcome. */
import { DEFAULT_SKIN } from '../../shared/protocol'
import { longFrames } from './longFrames'
import { endRestoredOverlap, holdRestoredOverlap } from './restoredOverlap'
import { Vector3, Quaternion } from 'three/webgpu'
import { params, worldSeed, worldNameSeed, type ParamValue } from '../../shared/params'
import type { Game, System } from './Game'
import type { Vehicle } from '../vehicles/Vehicle'
import type { VehicleKind } from '../vehicles'
import type { Terrain } from '../world/Terrain'
import type { TerrainData } from '../world/terrain/generate'
import { buriedInCaveRock } from '../world/terrain/caves/realHoles'
import { currentHour } from '../world/sky/dayCycle'
import { normalizeCameraMode } from './cameraModes'
import { headingOf, reseatPosition } from './worldEntry'
import { isIcePlace, type IcePlace } from '../world/terrain/floes/place'
import { clearOfRocks } from '../world/terrain/rockClearance'
import { clearOfTrees } from '../world/terrain/treeClearance'

export const RESUME_KEY = 'mira.resume.v1'
export const RESUME_MAX_AGE = 10 * 60 * 1000
const RESUME_MAX_BYTES = 256 * 1024
export interface ResumeSnapshot {
  version: 1; savedAt: number; room: string; seed: number; wasHost: boolean
  /** Seed in the page URL when saved, which may predate a host slider edit. */
  entrySeed?: number | null
  /** `?world=` code in the page URL when saved, which may predate host edits (#973). */
  entryWorld?: string | null
  world: Record<string, ParamValue>
  kind: VehicleKind; colors: { body: string; accent: string; trim?: string; skin?: string }
  p: number[]; q: number[]; v: number[]; w: number[]
  /** Where on a drifting ice slab the vehicle rested (#1019): by the time it is back, `p` may be open water. */
  ice?: IcePlace
  wingsOpen: boolean; special: boolean; zorbed?: boolean; cameraMode: number; timeOfDay: number
}
import { canonicalRoom, isDefaultRoom, roomFromQuery } from './roomAddress'
import { publicRecipeOf } from './publicWorlds'
import { sessionStore } from './safeStorage'
export { canonicalRoom }
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const vector = (v: unknown, count: number, max: number): v is number[] => Array.isArray(v) && v.length === count && v.every(n => finite(n) && Math.abs(n) <= max)
const color = (s: unknown) => typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s)

/** Treat storage as untrusted input, including clocks that have moved backwards. */
export function parseResume(raw: string | null, room?: string, seed?: number, now = Date.now()): ResumeSnapshot | null {
  if (!raw || raw.length > RESUME_MAX_BYTES) return null
  try {
    const s = JSON.parse(raw) as ResumeSnapshot
    if (!s || s.version !== 1 || !finite(s.savedAt) || now < s.savedAt || now - s.savedAt >= RESUME_MAX_AGE) return null
    // Public rooms are one place in an address (no ?room=): a saved planet's public room matches.
    if (typeof s.room !== 'string' || canonicalRoom(s.room) !== s.room || (room !== undefined && canonicalRoom(room) !== s.room && !(isDefaultRoom(room) && isDefaultRoom(s.room)))) return null
    if (!Number.isInteger(s.seed) || s.seed < 1 || s.seed > 999999 || (seed !== undefined && s.seed !== seed)) return null
    if (!['buggy', 'buggy-syn3h', 'buggy-classic', 'jet', 'hovercraft', 'tank', 'cyber', 'omega', 'rey'].includes(s.kind)) return null
    if (!s.colors || !color(s.colors.body) || !color(s.colors.accent)) return null
    // The trim (issue 529) is optional: a snapshot from before it, or a malformed one, keeps gloss black.
    if (s.colors.trim !== undefined && !color(s.colors.trim)) delete s.colors.trim
    if (s.colors.skin !== undefined && !color(s.colors.skin)) delete s.colors.skin
    if (!vector(s.p, 3, 1e6) || !vector(s.q, 4, 1) || Math.abs(Math.sqrt(s.q[0] * s.q[0] + s.q[1] * s.q[1] + s.q[2] * s.q[2] + s.q[3] * s.q[3]) - 1) > 0.01 || !vector(s.v, 3, 500) || !vector(s.w, 3, 100)) return null
    if (s.ice !== undefined && !isIcePlace(s.ice)) delete s.ice
    if (typeof s.wasHost !== 'boolean' || typeof s.wingsOpen !== 'boolean' || typeof s.special !== 'boolean') return null
    if (s.zorbed !== undefined && typeof s.zorbed !== 'boolean') return null
    if (!finite(s.cameraMode) || s.cameraMode < 0 || s.cameraMode > 4 || !finite(s.timeOfDay) || s.timeOfDay < 0 || s.timeOfDay > 24) return null
    if (s.entrySeed !== undefined && s.entrySeed !== null && !finite(s.entrySeed)) return null
    if (s.entryWorld !== undefined && s.entryWorld !== null && (typeof s.entryWorld !== 'string' || s.entryWorld.length > 8192)) return null
    if (!s.world || typeof s.world !== 'object' || Array.isArray(s.world) || Object.keys(s.world).length > 1000) return null
    if (Object.values(s.world).some(v => typeof v !== 'boolean' && !finite(v))) return null
    return s
  } catch { return null }
}

/**
 * An explicit room, seed or different vehicle in the URL wins over the saved session. No ?room=
 * is the public room, explicitly: a clean link never resumes a private room saved in this tab.
 */
export function prepareResume(query: URLSearchParams, storage: Pick<Storage, 'getItem'> | null = sessionStore()): ResumeSnapshot | null {
  if (!storage) return null
  const askedRoom = roomFromQuery(query)
  let saved: ResumeSnapshot | null
  try { saved = parseResume(storage.getItem(RESUME_KEY), askedRoom) } catch { return null }
  if (!saved) return null
  // An explicit ?planet=<id> invite points at that planet's public world: never let a prior
  // public session on another planet overwrite it. Reloading the same planet still resumes.
  // When an explicit private or parallel ?room= already matched saved.room above, preserve that
  // room's saved pose even when ?planet=<id> stays in the URL.
  const linkPlanet = publicRecipeOf(query.get('room'))
    ?? (isDefaultRoom(askedRoom) ? query.get('planet')?.trim().toLowerCase() : null)
  if (linkPlanet && publicRecipeOf(saved.room) !== linkPlanet) return null
  // The unchanged URL can still contain the seed from before a host edited it. A link to a
  // different seed (?seed= or ?world=recipe.seed) is a new destination and wins.
  const link = linkSeed(query)
  if (link !== null && link !== saved.seed && link !== saved.entrySeed) return null
  const kind = query.get('vehicle')
  if (kind && normalizeKind(kind) !== normalizeKind(saved.kind)) return null
  // Before terrain creation and hello. Existing rooms still override these in welcome.
  if (saved.wasHost) for (const [id, value] of Object.entries(saved.world)) {
    if (params.get(id)?.def.scope === 'world') params.set(id, value, 'preset')
  }
  params.set('world.seed', saved.seed, 'preset')
  if (saved.wasHost) {
    // The hour as it was at the save, so its day starts again now (bindDayClock anchors a 0): from the old anchor the time
    // already spent here would count twice.
    params.set('sun.timeOfDay', saved.timeOfDay, 'preset')
    params.set('sun.dayEpoch', 0, 'preset')
  }
  params.set('camera.mode', normalizeCameraMode(saved.cameraMode))
  return saved
}
/** The seed an address names, by ?seed= or inside ?world=recipe.seed, or null if none or invalid. */
export function linkSeed(query: URLSearchParams): number | null {
  if (query.has('seed')) {
    const raw = query.get('seed')?.trim() ?? ''
    if (!raw) return null
    const n = Number(raw)
    if (!Number.isFinite(n)) return null
    return Math.min(999999, Math.max(1, Math.round(n)))
  }
  const world = /^[a-z]+\.(\d+)/.exec(query.get('world')?.trim() ?? '')
  if (!world) return null
  const n = Number(world[1])
  return Number.isFinite(n) ? Math.min(999999, Math.max(1, Math.round(n))) : null
}
/** The trimmed `?world=` code an address names, or null if none. */
export function linkWorld(query: URLSearchParams): string | null {
  const raw = query.get('world')?.trim() ?? ''
  return raw ? raw : null
}
/** 'buggy-syn3h' is an alias, and the retired 'buggy-classic' now resumes as the Mira buggy. */
const normalizeKind = (kind: string) => kind === 'buggy-syn3h' || kind === 'buggy-classic' ? 'buggy' : kind

export function resumesHere(saved: ResumeSnapshot | null, room: string, kind: string): saved is ResumeSnapshot {
  return !!saved && Date.now() - saved.savedAt < RESUME_MAX_AGE && saved.room === canonicalRoom(room)
    && saved.seed === worldSeed.value && normalizeKind(saved.kind) === normalizeKind(kind)
}

type ResumeGround = Pick<Terrain, 'size' | 'heightAt' | 'supportBelow'> & { data?: TerrainData }
/** The ground at a saved position. Under a roof (#705 trial) it is the floor beneath, not the hill above. */
const savedGround = ({ p: [x, y, z] }: Pick<ResumeSnapshot, 'p'>, terrain: ResumeGround): number =>
  terrain.supportBelow ? terrain.supportBelow(x, y, z) : terrain.heightAt(x, z)

/**
 * Whether a saved position names a place in this world. Only a broken pose is refused: not a
 * number, outside the world or absurdly high. A vehicle saved in lava or deep water resumes
 * there (the owner's rule of 18 November 2026: the game never moves a player for where they
 * drove; see AGENTS.md). One the ground has risen over resumes on top of it (`groundRoseOver`).
 */
export function safeResumePosition(saved: Pick<ResumeSnapshot, 'p'>, terrain: ResumeGround): boolean {
  const [x, y, z] = saved.p
  if (![x, y, z].every(Number.isFinite)) return false
  if (Math.abs(x) > terrain.size / 2 + 2 || Math.abs(z) > terrain.size / 2 + 2) return false
  const ground = savedGround(saved, terrain)
  return Number.isFinite(ground) && y <= ground + 10000
}

/**
 * Whether the ground now stands over a saved position. Better terrain reaches worlds already
 * saved (the owner, 24 December 2026, #1054), so a hill may have grown where a player parked.
 */
export function groundRoseOver(saved: ResumeSnapshot, terrain: ResumeGround): boolean {
  return raisedLayer(saved, terrain) !== null
}

function raisedLayer(saved: ResumeSnapshot, terrain: ResumeGround): 'support' | 'surface' | null {
  const [x, y, z] = saved.p
  if (y < savedGround(saved, terrain) + 0.2) return 'support'
  if (!terrain.data || !terrain.supportBelow) return null
  const h = terrain.heightAt(x, z)
  return y < h - 0.2 && buriedInCaveRock(terrain.data, x, y, z, h) ? 'surface' : null
}
/** The pose to resume in: where the slab it rested on has taken it, if that slab is in this world, else the pose as saved. */
export function resumePose(saved: ResumeSnapshot, terrain: Pick<Terrain, 'icePose'>): Pick<ResumeSnapshot, 'p' | 'q' | 'v' | 'w'> {
  return (saved.ice && terrain.icePose?.(saved.ice)) || saved
}
interface ResumeNetwork { connected: boolean; isHost: boolean; lastKnownHost?: boolean; setProfile?(profile: { colors: { body: string; accent: string; trim?: string; skin?: string } }): void }
interface ResumeOptions {
  game: Game; terrain: Terrain; player: Vehicle; room: string; saved: ResumeSnapshot | null
  /** Omit for offline play. A connected client has received and applied welcome. */
  network?: ResumeNetwork
  /** Lobby exit retires the old pose. Only active play may write another snapshot. */
  canSave?: () => boolean
  /** The player's own camera mode while something borrows the camera (build mode), else null. */
  cameraMode?: () => number | null
  storage?: Pick<Storage, 'setItem'>
  /** Original play entry query (or live reader), retained even while the lobby hides the address. */
  entrySearch?: string | (() => string)
  toast?: (message: string) => void
  /** The vehicle is back, at its saved spot (`at`) or on the ground that has risen over it. What the player built there may have moved too (BuildMode.cameBack). */
  onRestored?: (at: { x: number; y: number; z: number }) => void
}

const UP = new Vector3(0, 1, 0)
/** The turn `Vehicle.teleport` gives a vehicle facing `heading`. */
const uprightAt = (heading: number) => new Quaternion().setFromAxisAngle(UP, heading)
/** Install after startNetworking in the Play callback, not while sitting in the lobby. */
export class ResumeSession implements System {
  private settled = false
  private restored = false
  private pendingWorldSnapshot = false
  private elapsed = 0
  private world: Record<string, ParamValue>
  private readonly cameraModeParam = params.get('camera.mode')
  private entrySearchSource: string | (() => string) | undefined
  private readonly unsubscribe: () => void
  private readonly onHide = () => this.save()
  constructor(private readonly options: ResumeOptions) {
    this.world = { ...(options.saved?.world ?? {}) }
    this.entrySearchSource = options.entrySearch
    this.unsubscribe = params.onChange((id, value, source) => {
      if (source !== 'remote' && (!options.network || options.network.isHost) && params.get(id)?.def.scope === 'world') this.world[id] = value
    })
    window.addEventListener('pagehide', this.onHide)
    document.addEventListener('visibilitychange', this.onHide)
  }
  private currentRoom(): string {
    return canonicalRoom(this.options.room)
  }
  /** Read the same pose as the restore, including the current position of a drifting slab. */
  pendingResume() {
    const o = this.options
    const saved = o.saved
    if (this.settled || !resumesHere(saved, this.currentRoom(), o.player.kind)) return
    const at = resumePose(saved, o.terrain)
    if (safeResumePosition(at, o.terrain)) return at
  }
  canRestore(): boolean { return !!this.pendingResume() }
  private snapshotInitialWorld(): void {
    const o = this.options
    // Keep non-default world choices applied before listeners saw the room or link.
    if (!o.network || o.network.isHost) this.recordWorld()
  }
  private recordWorld(): void {
    for (const { def, value } of params.all()) {
      if (def.scope === 'world' && (value !== def.default || def.id in this.world)) {
        this.world[def.id] = value
      }
    }
  }
  /** The host seat is ours, or was when a closing page left the room: it leaves before the last save. */
  private get hostSeat(): boolean {
    const n = this.options.network
    return !n || (n.lastKnownHost ?? n.isHost)
  }
  /**
   * Whoever holds the host seat saves the room's whole world, as it stands at each save.
   * The seat can arrive after the entry settled (the host left, or the first join was slow),
   * and a guest hears the room's world as remote changes, which the listener does not record.
   * Saving that empty record with a host's authority made the next reload offer a default
   * world to the vacant room, which took it and replaced the room's world for everyone (#963).
   * A guest's edit in an unlocked room reaches the host as a remote change too; this keeps it.
   * It asks for the seat as `wasHost` does, so no save claims a host's authority without the
   * world: a hidden tab saves nothing while it waits, and its last save may be its first as host.
   */
  private takeHostWorld(): void {
    if (!this.pendingWorldSnapshot && this.hostSeat) this.recordWorld()
  }
  /** The covered entry and game loop share the same once-only restore. */
  restoreOnEntry(offline = false): boolean {
    const o = this.options
    if (this.settled) return this.restored
    if ((!offline && o.network && !o.network.connected) || o.terrain.ready === false) return false
    const at = this.pendingResume()
    this.settled = true
    this.snapshotInitialWorld()
    const s = o.saved
    if (s && at) {
      const q = new Quaternion(...at.q).normalize()
      const heading = headingOf(q)
      // Its ice slab first (#1019): what now stands on the saved spot is not where that slab has drifted to.
      const ashore = at === s
      // The same spot on the new surface, upright, still and facing the same way, as after a rebuild in play.
      const layer = ashore ? raisedLayer(s, o.terrain) : null
      // A saved height inside solid rock would select the tunnel floor again.
      const seat = (x: number, z: number) => reseatPosition(layer === 'surface' ? { x, z } : { x, y: s.p[1], z }, o.terrain, o.player.restHeight())
      const raised = layer ? seat(s.p[0], s.p[2]) : null
      // A tree planted on the spot since (#1044): the shortest way out of it, set down the same way.
      // Null for a spot clear of trees, which then comes back exactly as it was saved.
      const beside = ashore ? clearOfTrees(o.player.body, o.terrain, raised ?? { x: s.p[0], y: s.p[1], z: s.p[2] }, raised ? uprightAt(heading) : q, heading, seat) : null
      // A meadow rock grown over the spot (#1239): beside it, on the open ground. Null outside every rock.
      const aside = ashore ? clearOfRocks(o.player.body, o.terrain, beside ?? raised ?? { x: s.p[0], y: s.p[1], z: s.p[2] }, heading,
        (x, z) => reseatPosition({ x, z }, o.terrain, o.player.restHeight())) : null
      const stood = aside ?? beside ?? raised
      if (stood) {
        o.player.teleport(new Vector3(stood.x, stood.y, stood.z), heading)
      } else {
        o.player.teleport(new Vector3(...at.p))
        o.player.body.setRotation(q, true)
        o.player.body.setLinvel(new Vector3(...at.v), true)
        o.player.body.setAngvel(new Vector3(...at.w), true)
      }
      // Scenery may have changed shape since the save: let the vehicle drive out of it (#830).
      if (o.game.world) holdRestoredOverlap(o.game.world, o.player)
      // Reset both interpolation endpoints to the restored pose.
      o.player.postPhysics(0); o.player.postPhysics(0)
      o.onRestored?.({ x: s.p[0], y: s.p[1], z: s.p[2] })
      o.game.input.state.special = s.special
      o.player.input.special = s.special
      o.player.wingsOpen = s.wingsOpen
      if (s.zorbed) {
        o.game.input.state.zorb = true
        o.player.input.zorb = true
      }
      const colors = { ...s.colors, skin: s.colors.skin ?? DEFAULT_SKIN }
      o.player.setColors(colors.body, colors.accent, colors.trim, colors.skin)
      o.network?.setProfile?.({ colors })
      params.set('camera.mode', normalizeCameraMode(s.cameraMode))
      ;(o.toast ?? resumedToast)('Resumed where you left off')
      this.restored = true
    }
    return this.restored
  }
  /** Abandon any pending pose restore once arrival has committed to a fresh spawn. */
  retire(): void {
    if (this.settled) return
    this.settled = true
    this.restored = false
    this.snapshotInitialWorld()
  }
  /** Clear prior-world host edits and entry seed when switching to another world in place. */
  resetForWorldSwitch(entrySearch?: string | (() => string)): void {
    endRestoredOverlap()
    this.settled = true
    this.restored = false
    this.elapsed = 0
    this.world = {}
    this.pendingWorldSnapshot = true
    this.entrySearchSource = entrySearch !== undefined ? entrySearch : ''
    try { sessionStore()?.removeItem(RESUME_KEY) } catch { /* Private browsing and restricted storage must not stop play. */ }
  }
  private currentEntryQuery(): URLSearchParams {
    const raw = typeof this.entrySearchSource === 'function'
      ? this.entrySearchSource()
      : this.entrySearchSource !== undefined
        ? this.entrySearchSource
        : (typeof location !== 'undefined' ? location.search : '')
    return new URLSearchParams(raw)
  }
  update(dt: number): void {
    if (!this.settled) {
      this.restoreOnEntry()
      if (!this.settled) return
    }
    if (this.pendingWorldSnapshot && (!this.options.network || this.options.network.connected)) {
      this.pendingWorldSnapshot = false
      this.snapshotInitialWorld()
    }
    this.elapsed += dt
    if (this.elapsed >= 1.5) { this.elapsed = 0; this.save() }
  }
  save(): void {
    if (!this.settled || this.options.canSave?.() === false) return
    if (this.pendingWorldSnapshot) {
      if (this.options.network && !this.options.network.connected) return
      this.pendingWorldSnapshot = false
      this.snapshotInitialWorld()
    }
    this.takeHostWorld()
    const start = longFrames.start()
    const o = this.options, state = o.player.getState()
    const entryQuery = this.currentEntryQuery()
    const entrySeed = linkSeed(entryQuery)
    const entryWorld = linkWorld(entryQuery)
    const saved: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room: this.currentRoom(), seed: worldSeed.value,
      entrySeed, entryWorld,
      wasHost: this.hostSeat, world: { ...this.world, 'world.nameSeed': worldNameSeed.value },
      kind: o.player.kind, colors: o.player.colors, p: state.p, q: state.q, v: state.v, w: state.w, ice: o.terrain.icePlace?.(o.player) ?? undefined,
      wingsOpen: o.player.wingsOpen, special: o.game.input.state.special, zorbed: Boolean(o.player.zorbed),
      cameraMode: normalizeCameraMode(Number(o.cameraMode?.() ?? (this.cameraModeParam ?? params.get('camera.mode'))?.value ?? 0)), timeOfDay: currentHour(),
    }
    try { (o.storage ?? sessionStore())?.setItem(RESUME_KEY, JSON.stringify(saved)) } catch { /* Private browsing and full storage must not stop play. */ }
    longFrames.end('session.autosave', start)
  }
  dispose(): void {
    this.save(); this.unsubscribe()
    endRestoredOverlap()
    window.removeEventListener('pagehide', this.onHide)
    document.removeEventListener('visibilitychange', this.onHide)
  }
}
function resumedToast(message: string): void {
  const toast = document.createElement('div')
  toast.role = 'status'; toast.textContent = message
  toast.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#172633;color:white;padding:10px 16px;border-radius:8px;z-index:1000;pointer-events:none'
  document.body.append(toast); setTimeout(() => toast.remove(), 3000)
}
