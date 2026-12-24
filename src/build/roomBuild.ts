/**
 * The room's copy of a world's build (#542): the pieces and shaped ground everyone in the room
 * sees. The room server holds one build per world and replays it to whoever joins
 * (server/room.ts, shared/buildState.ts); this is the client's end of that.
 *
 * Each half (pieces, stamps) is sent whole and replaces the room's half outright, so when two
 * sends cross the last one the room finishes reading wins. Only the room's host may send, so in
 * practice that happens only across a change of host.
 *
 * Nothing here touches local storage: what a guest receives is shown, never saved over their own
 * builds.
 */
import {
  BuildAssembler, buildParts, cleanBuildKey, cleanBuildPieces, cleanBuildStamps,
  type BuildHalf, type WirePiece, type WireStamp,
} from '../../shared/buildState'
import type { SculptStamp } from '../world/terrain/sculpt'

export interface BuildLink {
  send(msg: { type: 'build'; h: BuildHalf; w: string; q: number; i: number; n: number; d: unknown[] }): void
  isHost(): boolean
}

/**
 * The least time between two sends of the same half; the newest waits and goes out after it.
 * Both halves at this pace stay under the room's limit (BUILD_SENDS_PER_10S).
 */
const SEND_GAP_MS = 2500

export class RoomBuild {
  private link: BuildLink | null = null
  private world: string | null = null
  private heldPieces: readonly WirePiece[] | null = null
  private heldLand: readonly SculptStamp[] | null = null
  private inbox = { p: new BuildAssembler(), s: new BuildAssembler() }
  private seq = 0
  private sentAt = { p: -Infinity, s: -Infinity }
  private waiting: { p?: { key: string; d: unknown[] }; s?: { key: string; d: unknown[] } } = {}
  private timers: { p?: ReturnType<typeof setTimeout>; s?: ReturnType<typeof setTimeout> } = {}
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
    this.clear()
    this.link = sync ? link : null
    this.world = sync ? cleanBuildKey(world) : null
    this.epoch++
    this.version++
  }

  onClose(): void {
    if (!this.link && !this.world) return
    this.clear()
    this.version++
  }

  private clear(): void {
    this.link = null
    this.world = null
    this.heldPieces = null
    this.heldLand = null
    this.inbox = { p: new BuildAssembler(), s: new BuildAssembler() }
    this.waiting = {}
    clearTimeout(this.timers.p)
    clearTimeout(this.timers.s)
    this.timers = {}
    this.sentAt = { p: -Infinity, s: -Infinity }
  }

  /** One part of a half from the room. */
  onPart(msg: { h?: unknown; w?: unknown; rev?: unknown; i?: unknown; n?: unknown; d?: unknown }): void {
    if (!this.link) return
    const half = msg.h === 'p' || msg.h === 's' ? msg.h : null
    const w = cleanBuildKey(msg.w)
    if (!half || !w || typeof msg.rev !== 'number') return
    const raw = this.inbox[half].add(half, w, msg.rev, msg.i as number, msg.n as number, msg.d)
    if (!raw) return
    // A half for another world: the room began that world's build with both halves empty.
    if (w !== this.world) { this.world = w; this.heldPieces = []; this.heldLand = [] }
    if (half === 'p') this.heldPieces = cleanBuildPieces(raw)
    else this.heldLand = cleanBuildStamps(raw).map(([t, x, z, r, a]) => ({ t, x, z, r, a }) as SculptStamp)
    this.version++
  }

  /** True when the room holds this world's build and both halves of it have arrived. */
  ready(key: string): boolean { return this.world === key && this.heldPieces !== null && this.heldLand !== null }
  /** The room's pieces for this world, or null when it holds none for it. */
  pieces(key: string): readonly WirePiece[] | null { return this.world === key ? this.heldPieces : null }
  /** The room's shaped ground for this world, or null when it holds none for it. */
  land(key: string): readonly SculptStamp[] | null { return this.world === key ? this.heldLand : null }

  /** Set one half of the room's build for a world. Ignored unless this player may edit. */
  push(half: 'p', key: string, pieces: readonly WirePiece[]): void
  push(half: 's', key: string, stamps: readonly SculptStamp[]): void
  push(half: BuildHalf, key: string, items: readonly WirePiece[] | readonly SculptStamp[]): void {
    if (!this.mayEdit || !cleanBuildKey(key)) return
    if (key !== this.world) { this.world = key; this.heldPieces = []; this.heldLand = [] }
    let d: unknown[]
    if (half === 'p') {
      d = cleanBuildPieces(items)
      this.heldPieces = d as WirePiece[]
    } else {
      const wire: WireStamp[] = cleanBuildStamps((items as readonly SculptStamp[]).map(s => [s.t, s.x, s.z, s.r, s.a]))
      this.heldLand = wire.map(([t, x, z, r, a]) => ({ t, x, z, r, a }) as SculptStamp)
      d = wire
    }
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
