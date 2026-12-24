/**
 * The room's copy of a world's build (#542): the pieces, shaped ground, painted plants, roads and
 * rivers everyone in the room sees. The room server holds one build per world and replays it to
 * whoever joins (server/room.ts, shared/buildState.ts); this is the client's end of that.
 *
 * Each half (pieces, stamps, plants, paths) is sent whole and replaces the room's half outright,
 * so when two sends cross the last one the room finishes reading wins. Only the room's host may
 * send, so in practice that happens only across a change of host.
 *
 * Nothing here touches local storage: what a guest receives is shown, never saved over their own
 * builds.
 */
import {
  BUILD_HALVES, BuildAssembler, buildParts, cleanBuildHalf, cleanBuildKey, cleanBuildPaths, cleanBuildPieces, cleanBuildScatter,
  cleanBuildStamps, isBuildHalf,
  type BuildHalf, type WirePath, type WirePiece, type WireScatter, type WireStamp,
} from '../../shared/buildState'
import type { PlayerPaths } from '../world/terrain/playerPaths'
import type { ScatterStamp } from '../world/terrain/scatter'
import type { SculptStamp } from '../world/terrain/sculpt'

export interface BuildLink {
  send(msg: { type: 'build'; h: BuildHalf; w: string; q: number; i: number; n: number; d: unknown[] }): void
  isHost(): boolean
}

/**
 * The least time between two sends of the same half; the newest waits and goes out after it.
 * Every half at this pace stays under the room's limit (BUILD_SENDS_PER_10S).
 */
const SEND_GAP_MS = 2500

/** What the room holds, in the shapes the game uses. Null: that half has not arrived. */
interface Held {
  p: readonly WirePiece[] | null
  s: readonly SculptStamp[] | null
  c: readonly ScatterStamp[] | null
  r: PlayerPaths | null
}
const NOTHING = (): Held => ({ p: null, s: null, c: null, r: null })
const EMPTY = (): Held => ({ p: [], s: [], c: [], r: { v: 1, r: [], s: [] } })
const perHalf = <T>(make: () => T): Record<BuildHalf, T> => ({ p: make(), s: make(), c: make(), r: make() })

const landOf = (wire: readonly WireStamp[]): SculptStamp[] => wire.map(([t, x, z, r, a]) => ({ t, x, z, r, a }) as SculptStamp)
const scatterOf = (wire: readonly WireScatter[]): ScatterStamp[] => wire.map(([k, x, z, r, d, s]) => ({ k, x, z, r, d, s }) as ScatterStamp)
const pathsOf = (wire: readonly WirePath[]): PlayerPaths => ({
  v: 1, r: wire.filter(line => line.length > 2), s: wire.filter(line => line.length === 2) as [number, number][],
})

export class RoomBuild {
  private link: BuildLink | null = null
  private world: string | null = null
  private held: Held = NOTHING()
  private inbox = perHalf(() => new BuildAssembler())
  private seq = 0
  private sentAt = perHalf(() => -Infinity)
  private waiting: Partial<Record<BuildHalf, { key: string; d: unknown[] }>> = {}
  private timers: Partial<Record<BuildHalf, ReturnType<typeof setTimeout>>> = {}
  /** Changes whenever what the room holds, or whether it is live, changes. */
  version = 0
  /** Counts welcomes, so a caller can tell a fresh connection from the one it already greeted. */
  epoch = 0

  /** True while connected to a room that carries builds. */
  get live(): boolean { return this.link !== null }
  /** True when this player may change the room's build: the room is live and they host it. */
  get mayEdit(): boolean { return this.link?.isHost() === true }
  /** The world the room holds a build for, if any. */
  get heldWorld(): string | null { return this.world }

  /** The room's welcome: `sync` is its buildSync flag, `world` the world it already holds. */
  onWelcome(sync: boolean, world: unknown, link: BuildLink): void {
    const next = sync ? cleanBuildKey(world) : null
    // Welcomed back to the room still holding the same world's build (a reconnect): what is held
    // stays on show until the room's halves replace it, so no deck vanishes from under a vehicle.
    const kept = next !== null && next === this.world ? this.held : null
    this.clear()
    this.link = sync ? link : null
    this.world = next
    if (kept) this.held = kept
    else this.joined = this.epoch + 1
    this.epoch++
    this.version++
  }

  /** The epoch of the last welcome that brought a build this client was not already showing: a join, not a reconnect. */
  joined = 0

  onClose(): void {
    if (!this.link && !this.world) return
    this.clear()
    this.version++
  }

  private clear(): void {
    this.link = null
    this.world = null
    this.held = NOTHING()
    this.inbox = perHalf(() => new BuildAssembler())
    this.waiting = {}
    for (const half of BUILD_HALVES) clearTimeout(this.timers[half])
    this.timers = {}
    this.sentAt = perHalf(() => -Infinity)
  }

  private take(half: BuildHalf, clean: unknown[]): void {
    if (half === 'p') this.held.p = clean as WirePiece[]
    else if (half === 's') this.held.s = landOf(clean as WireStamp[])
    else if (half === 'c') this.held.c = scatterOf(clean as WireScatter[])
    else this.held.r = pathsOf(clean as WirePath[])
  }

  /** One part of a half from the room. */
  onPart(msg: { h?: unknown; w?: unknown; rev?: unknown; i?: unknown; n?: unknown; d?: unknown }): void {
    if (!this.link) return
    const half = isBuildHalf(msg.h) ? msg.h : null
    const w = cleanBuildKey(msg.w)
    if (!half || !w || typeof msg.rev !== 'number') return
    const raw = this.inbox[half].add(half, w, msg.rev, msg.i as number, msg.n as number, msg.d)
    if (!raw) return
    // A half for another world: the room began that world's build with every half empty.
    if (w !== this.world) { this.world = w; this.held = EMPTY() }
    this.take(half, cleanBuildHalf(half, raw))
    this.version++
  }

  /** True when the room holds this world's build and every half of it has arrived. */
  ready(key: string): boolean {
    return this.world === key && this.held.p !== null && this.held.s !== null && this.held.c !== null && this.held.r !== null
  }
  /** The room's pieces for this world, or null when it holds none for it. */
  pieces(key: string): readonly WirePiece[] | null { return this.world === key ? this.held.p : null }
  /** The room's shaped ground for this world, or null when it holds none for it. */
  land(key: string): readonly SculptStamp[] | null { return this.world === key ? this.held.s : null }
  /** The room's painted plants for this world, or null when it holds none for it. */
  scatter(key: string): readonly ScatterStamp[] | null { return this.world === key ? this.held.c : null }
  /** The room's roads and rivers for this world, or null when it holds none for it. */
  paths(key: string): PlayerPaths | null { return this.world === key ? this.held.r : null }

  /** Set one half of the room's build for a world. Ignored unless this player may edit. */
  push(half: 'p', key: string, pieces: readonly WirePiece[]): void
  push(half: 's', key: string, stamps: readonly SculptStamp[]): void
  push(half: 'c', key: string, stamps: readonly ScatterStamp[]): void
  push(half: 'r', key: string, paths: PlayerPaths): void
  push(half: BuildHalf, key: string, items: readonly WirePiece[] | readonly SculptStamp[] | readonly ScatterStamp[] | PlayerPaths): void {
    if (!this.mayEdit || !cleanBuildKey(key)) return
    if (key !== this.world) { this.world = key; this.held = EMPTY() }
    let d: unknown[]
    if (half === 'p') d = cleanBuildPieces(items)
    else if (half === 's') d = cleanBuildStamps((items as readonly SculptStamp[]).map(s => [s.t, s.x, s.z, s.r, s.a]))
    else if (half === 'c') d = cleanBuildScatter((items as readonly ScatterStamp[]).map(s => [s.k, s.x, s.z, s.r, s.d, s.s]))
    else { const paths = items as PlayerPaths; d = cleanBuildPaths([...paths.r, ...paths.s]) }
    // Held as the room will hold it, so host and guests generate the same world.
    this.take(half, d)
    this.version++
    this.waiting[half] = { key, d }
    const wait = this.sentAt[half] + SEND_GAP_MS - Date.now()
    if (wait <= 0) this.flush(half)
    else if (this.timers[half] === undefined) this.timers[half] = setTimeout(() => this.flush(half), wait)
  }

  private flush(half: BuildHalf): void {
    clearTimeout(this.timers[half])
    this.timers[half] = undefined
    const next = this.waiting[half]
    this.waiting[half] = undefined
    if (!next || !this.link || !this.mayEdit) return
    this.sentAt[half] = Date.now()
    const q = ++this.seq
    const parts = buildParts(half, next.d)
    parts.forEach((d, i) => this.link!.send({ type: 'build', h: half, w: next.key, q, i, n: parts.length, d }))
  }
}

/** The one room this page is in. */
export const roomBuild = new RoomBuild()
