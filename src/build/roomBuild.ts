/**
 * The room's copy of a world's build (#542): the pieces, shaped ground, painted plants, roads and
 * rivers everyone in the room sees, and who made each. The room server holds one build per world and
 * numbers everything it accepts (server/buildBook.ts, shared/buildState.ts); this is the client's end.
 *
 * Several people may build at once. Each half (pieces, stamps, plants, paths) is a list of rows in
 * the room's number order, so everybody makes the same world, with what this player has made and the
 * room has not yet numbered at the end. A change made here shows at once and goes to the room as a
 * small edit; the room's answer gives it its number, or takes it back with a reason.
 *
 * One send at a time for each half: what is done while it is out goes with the next. So nothing here
 * has to untangle two of this player's own sends, and a slow connection sends fewer, larger edits.
 *
 * Nothing here touches local storage: what a guest receives is shown, never saved over their own
 * builds.
 */
import {
  BUILD_EDIT_ADDS, BUILD_EDIT_CHARS, BUILD_EDIT_DROPS, BUILD_GUESTS_PART, BUILD_HALVES, BUILD_LIMITS, BuildAssembler, buildEveryone, buildGuestShare,
  buildParts, buildText, buildTypes, buildWeight, cleanBuildItem, cleanBuildKey, cleanBuildRows, guestLimit, isBuildHalf, liftedPiece,
  type BuildHalf, type BuildRefusal, type BuildType, type WireLift, type WirePath, type WirePiece, type WireScatter, type WireStamp,
} from '../../shared/buildState'
import type { ClientMessage, ServerMessage } from '../../shared/protocol'
import type { PlayerPaths } from '../world/terrain/playerPaths'
import type { ScatterStamp } from '../world/terrain/scatter'
import type { SculptStamp } from '../world/terrain/sculpt'

type BuildSend = Extract<ClientMessage, { type: 'build' | 'build-edit' }>
type FromRoom<T extends ServerMessage['type']> = Omit<Extract<ServerMessage, { type: T }>, 'type'>

export interface BuildLink {
  send(msg: BuildSend): void
  /** The id of whoever started this world, or 0 while they are away or this page is cut off. */
  builder(): number
  /** This player's id in the room. It stays the same through a dropped connection. */
  me(): number
}

/** The least time between two sends of the same half, under what the room allows (BUILD_EDIT_RATE), ms. */
export const SEND_GAP_MS = 350
/** How long after "too soon" to try again, and how long to wait for an answer before sending the same again, ms. */
const RATE_WAIT_MS = 1500
const ANSWER_MS = 8000
/** More new items than this go as a whole half, where the room will take one. */
const WHOLE_ABOVE = BUILD_EDIT_ADDS

/** An item in the shape the game uses: a piece, a stamp, a stamp of plants, or a road or river as its flat points. */
export type BuildItem = WirePiece | SculptStamp | ScatterStamp | number[]
interface Row {
  /** The room's number, or 0 until it has one. */
  n: number
  /** The author's place in the room's table. */
  a: number
  /** Whoever made it on an earlier visit, on the way back to the room by name (offer). */
  by?: string
  /** Made on this page: this player's even when a room that restarted has forgotten who they are. */
  own?: true
  /** A friend's that this player had taken away, on its way back by an undo. The room gives it to them again. */
  theirs?: boolean
  item: BuildItem
  wire: unknown
  text: string
}
interface Sent { q: number; msg: BuildSend[]; adds: Row[]; drops: Row[]; /** Pieces lifted, each as it was sent. */ lifts: ReadonlyMap<Row, string>; whole: boolean; at: number }
interface Half {
  rows: Row[]
  /** False until the room's copy of this half has arrived. */
  here: boolean
  /** Rows taken away here that the room still has. */
  drops: Set<Row>
  /** Pieces standing higher or lower here than the room has them (lift). */
  lifts: Set<Row>
  sent: Sent | null
  /** The earliest the next send may go. */
  next: number
  timer: ReturnType<typeof setTimeout> | undefined
  /** The room said a whole half will not do: somebody else has work in it. */
  edits: boolean
  /** What build mode and the terrain are handed, and the items it was made from: the same list for as long as those are the same. */
  list: unknown
  items: BuildItem[]
  /** True when the rows may no longer be what `items` says. */
  stale: boolean
}
const newHalf = (here: boolean): Half => ({ rows: [], here, drops: new Set(), lifts: new Set(), sent: null, next: 0, timer: undefined, edits: false, list: null, items: [], stale: true })
const perHalf = <T>(make: () => T): Record<BuildHalf, T> => ({ p: make(), s: make(), c: make(), r: make() })

function itemOf(half: BuildHalf, wire: unknown, id: number): BuildItem {
  if (half === 'p') return { ...(wire as WirePiece), id }
  if (half === 's') { const [t, x, z, r, a, f] = wire as WireStamp; return { t, x, z, r, a, ...(f ? { f: Math.floor(f / 360), d: f % 360 } : {}) } as SculptStamp }
  if (half === 'c') { const [k, x, z, r, d, s, ...v] = wire as WireScatter; return { k, x, z, r, d, s, ...(v.length ? { v } : {}) } as ScatterStamp }
  return wire as WirePath
}
/** An item as the room holds it, or undefined when it does not pass (shared/buildState.ts cleanBuildItem). */
export function wireOf(half: BuildHalf, item: BuildItem): unknown {
  if (half === 's') { const s = item as SculptStamp; return cleanBuildItem(half, [s.t, s.x, s.z, s.r, s.a, ...(s.f ? [360 * s.f + (s.d ?? 0)] : [])]) }
  if (half === 'c') { const s = item as ScatterStamp; return cleanBuildItem(half, [s.k, s.x, s.z, s.r, s.d, s.s, ...(s.v ?? [])]) }
  return cleanBuildItem(half, item)
}
/** What tells an item from another, on any screen. */
export function itemText(half: BuildHalf, item: BuildItem): string {
  const wire = wireOf(half, item)
  return wire === undefined ? '' : buildText(half, wire)
}
/** Roads and river sources as one list, and back. */
export const pathItems = (paths: PlayerPaths): number[][] => [...paths.r, ...paths.s] as number[][]
const pathsOf = (lines: readonly number[][]): PlayerPaths => ({
  v: 1, r: lines.filter(line => line.length > 2), s: lines.filter(line => line.length === 2) as unknown as [number, number][],
})

export interface Refused { half: BuildHalf; why: BuildRefusal; items: BuildItem[] }

export class RoomBuild {
  private link: BuildLink | null = null
  private world: string | null = null
  private halves = perHalf(() => newHalf(false))
  private inbox = perHalf(() => new BuildAssembler())
  private authors = new Map<number, { name: string; past: boolean }>()
  /** This player's place among the authors, or -1. */
  private mineA = -1
  private lost: readonly [number, number] = [0, 0]
  /** The room holds a build for this world: until it does, only a whole half starts one. */
  private begun = false
  private seq = 0
  private nextId = 1
  /** The row an item was last in. An item made here keeps its row's text and id for good, so undo brings back the very same one. */
  private rowBy = new WeakMap<object, Row>()
  /** Numbers this player took away, in case the room lost that in a restart. */
  private readonly dropped = new Set<number>()
  /** Told when the room refuses something made here. What was refused is already gone from the lists. */
  onRefused: ((refused: Refused) => void) | null = null

  /** This player's id in the room, or null outside one. */
  get me(): number | null { return this.link?.me() ?? null }
  /** Changes whenever what the room holds, or whether it is live, changes. */
  version = 0
  /** Counts welcomes, so a caller can tell a fresh connection from the one it already greeted. */
  epoch = 0
  /** The epoch of the last welcome that brought a build this client was not already showing: a join, not a reconnect. */
  joined = 0

  /** True while connected to a room that carries builds. */
  get live(): boolean { return this.link !== null }
  /** True when this player started the world: they may change all of it, and say who else may build. */
  get isBuilder(): boolean { return this.link !== null && this.link.me() !== 0 && this.link.builder() === this.link.me() }
  /** True when this player may build here: they started the world, or it is open to everyone. */
  get mayEdit(): boolean { return this.link !== null && this.link.me() !== 0 && (this.isBuilder || buildEveryone.value) }
  /** False while whoever started this world is not in the room. */
  get builderHere(): boolean { return this.link !== null && this.link.builder() !== 0 }
  /** The room says another player here started this world. */
  get othersWorld(): boolean { return this.builderHere && !this.isBuilder }
  /** Whether anybody's work stands in this room. */
  get stands(): boolean { return BUILD_HALVES.some(half => this.halves[half].rows.length > 0) }
  /** The world the room holds a build for, if any. */
  get heldWorld(): string | null { return this.world }

  /** The room's welcome: `sync` is its buildSync flag, `world` the world it already holds. */
  onWelcome(sync: boolean, world: unknown, link: BuildLink): void {
    const next = sync ? cleanBuildKey(world) : null
    // Welcomed back to the room still holding the same world's build (a reconnect): what is held
    // stays on show until the room's halves replace it, so no deck vanishes from under a vehicle,
    // and what had not reached the room goes to it then (take).
    const kept = next !== null && next === this.world ? this.halves : null
    if (kept) {
      this.quiet()
      this.inbox = perHalf(() => new BuildAssembler())
    } else {
      this.clear()
      this.joined = this.epoch + 1
    }
    this.link = sync ? link : null
    this.world = next
    this.begun = next !== null
    if (kept) for (const half of BUILD_HALVES) kept[half].here = false
    this.epoch++
    this.version++
  }

  onClose(): void {
    if (!this.link && !this.world) return
    this.clear()
    this.version++
  }

  /**
   * The room's world was reset, and its build dropped with it (server/room.ts resetWorld), often with
   * the world's key unchanged. The copy here goes too: a guest would otherwise stand on a base no
   * later joiner sees. Whoever started the world still has theirs, and offers it to the room as on a join.
   */
  onReset(): void {
    const link = this.link
    if (!link) return
    this.clear()
    this.link = link
    this.version++
  }

  private quiet(): void {
    for (const half of BUILD_HALVES) { clearTimeout(this.halves[half].timer); this.halves[half].timer = undefined }
  }
  private clear(): void {
    this.quiet()
    this.link = null
    this.world = null
    this.begun = false
    this.halves = perHalf(() => newHalf(false))
    this.inbox = perHalf(() => new BuildAssembler())
    this.authors.clear()
    this.mineA = -1
    this.lost = [0, 0]
    this.dropped.clear()
  }

  // -------------------------------------------------------------------------------------------
  // What the room says

  onAuthors(msg: FromRoom<'build-authors'>): void {
    if (!this.link || !Array.isArray(msg.list)) return
    this.authors = new Map(msg.list.map(({ a, name, past }) => [a, { name: String(name), past: past === true }]))
    this.mineA = typeof msg.you === 'number' ? msg.you : -1
    this.lost = Array.isArray(msg.lost) && msg.lost.length === 2 ? [Number(msg.lost[0]) || 0, Number(msg.lost[1]) || 0] : [0, 0]
    this.version++
  }

  /** One part of a half from the room: everything it holds, on joining, or a half replaced at once. */
  onPart(msg: { h?: unknown; w?: unknown; rev?: unknown; i?: unknown; n?: unknown; d?: unknown; ns?: unknown; as?: unknown }): void {
    if (!this.link) return
    const half = isBuildHalf(msg.h) ? msg.h : null
    const w = cleanBuildKey(msg.w)
    if (!half || !w || typeof msg.rev !== 'number') return
    const raw = this.inbox[half].add(half, w, msg.rev, { i: msg.i as number, n: msg.n as number, d: msg.d, ns: msg.ns, as: msg.as })
    if (!raw) return
    // A half for another world: the room began that world's build with every half empty.
    if (w !== this.world) this.begin(w, true)
    this.begun = true
    this.take(half, cleanBuildRows(half, raw))
  }

  private begin(w: string, begun: boolean): void {
    this.quiet()
    this.world = w
    this.begun = begun
    this.halves = perHalf(() => newHalf(true))
    this.dropped.clear()
  }

  /** The room's whole half in place of the one held. Items already here stay the objects they are, so nothing is built again for them. */
  private take(half: BuildHalf, rows: readonly { n: number; a: number; d: unknown }[]): void {
    const h = this.halves[half]
    const byNumber = new Map(h.rows.filter(r => r.n).map(r => [r.n, r]))
    const gone = new Map([...h.drops].map(r => [r.n, r]))
    const texts = rows.map(r => buildText(half, r.d))
    // Sent and not answered before the connection dropped: it may be among these, under a number not heard of here.
    const out = h.sent ? h.sent.adds.filter(r => !r.n) : [], whole = h.sent?.whole === true
    const spare = new Map<string, Row[]>()
    for (const r of h.rows) if (r.n && !rows.some(x => x.n === r.n)) { const same = spare.get(r.text); if (same) same.push(r); else spare.set(r.text, [r]) }
    const claimed = new Set<Row>()
    const next: Row[] = [], drops = new Set<Row>()
    rows.forEach(({ n, a, d }, i) => {
      const text = texts[i]
      const old = byNumber.get(n) ?? (whole || a === this.mineA ? out.find(r => r.text === text && !claimed.has(r)) : undefined) ?? spare.get(text)?.shift()
      const row = old ?? this.row(half, n, a, d, text)
      row.n = n; row.a = a; row.by = undefined
      // Lifted since this page last heard, unless it is this page that has yet to say so.
      if (row.text !== text && !h.lifts.has(row)) this.raise(row, d as WirePiece)
      claimed.add(row)
      const taken = gone.has(n) || h.drops.has(row) || (this.dropped.has(n) && this.wasLost(n))
      if (taken) drops.add(row); else next.push(row)
    })
    for (const r of h.rows) {
      if (claimed.has(r)) continue
      // Not here: taken away by somebody, unless it never got a number, or got one the room lost in a restart.
      if (r.n && !((r.own || r.a === this.mineA) && this.wasLost(r.n))) continue
      r.n = 0
      next.push(r)
    }
    h.rows = next
    h.drops = drops
    h.sent = null
    h.here = true
    h.stale = true
    this.version++
    this.pump(half)
  }
  /** A row for an item in the room's words. `made`: the item itself, when it is one this page already holds. */
  private row(half: BuildHalf, n: number, a: number, wire: unknown, text: string, made?: BuildItem, by?: string): Row {
    const item = made ?? itemOf(half, wire, this.nextId++)
    const row: Row = { n, a, ...(by === undefined ? {} : { by }), item, wire, text }
    this.rowBy.set(item, row)
    return row
  }
  /** The same piece at another height: a new object, so what is drawn from it is made again, with the number, the maker and the id it had. */
  private raise(row: Row, wire: WirePiece, made?: WirePiece): void {
    row.item = made ?? { ...wire, id: (row.item as WirePiece).id }
    row.wire = wire
    row.text = buildText('p', wire)
    this.rowBy.set(row.item, row)
  }
  private wasLost(n: number): boolean { return n >= this.lost[0] && n < this.lost[1] }

  /** An edit the room took, this player's own or somebody else's. */
  onEdit(msg: FromRoom<'build-edit'>): void {
    const half = this.link && isBuildHalf(msg.h) ? msg.h : null
    if (!half || msg.w !== this.world || !Array.isArray(msg.add) || !Array.isArray(msg.drop)) return
    const h = this.halves[half]
    if (msg.a > 0 && msg.name) this.authors.set(msg.a, { name: msg.name, past: false })
    const sent = h.sent && !h.sent.whole && msg.from === this.link!.me() && msg.q === h.sent.q ? h.sent : null
    if (msg.drop.length) {
      const gone = new Set(msg.drop)
      h.rows = h.rows.filter(r => !r.n || !gone.has(r.n))
      for (const r of h.drops) if (gone.has(r.n)) h.drops.delete(r)
    }
    for (const lift of Array.isArray(msg.lift) ? msg.lift : []) {
      const row = h.rows.find(r => r.n === lift[0])
      // This page's own, already standing there, or one it has lifted again since.
      if (!row || sent || h.lifts.has(row)) continue
      const wire = liftedPiece(row.wire as WirePiece, lift)
      if (wire) this.raise(row, wire)
    }
    if (sent) {
      if (sent.adds.length) this.mineA = msg.a
      sent.adds.forEach((row, i) => { row.n = msg.n + i; row.a = msg.as?.[i] ?? msg.a })
      for (const row of sent.drops) { h.drops.delete(row); this.dropped.add(row.n) }
      this.answered(half)
    } else if (msg.add.length) {
      const rows = msg.add.map((d, i) => this.row(half, msg.n + i, msg.as?.[i] ?? msg.a, d, buildText(half, d)))
      const at = h.rows.findIndex(r => !r.n)
      h.rows.splice(at < 0 ? h.rows.length : at, 0, ...rows)
    }
    h.stale = true
    this.version++
    this.pump(half)
  }

  /** A whole half taken: every row it carried has its number. */
  onOk(msg: FromRoom<'build-ok'>): void {
    const half = this.link && isBuildHalf(msg.h) ? msg.h : null
    const h = half && this.halves[half]
    if (!half || !h?.sent?.whole || h.sent.q !== msg.q || msg.w !== this.world) return
    this.begun = true
    this.mineA = 0
    const names = this.friends(h.sent.adds)
    h.sent.adds.forEach((row, i) => {
      row.n = msg.n + i
      row.a = row.by === undefined ? 0 : msg.who[names.indexOf(row.by)] ?? 0
      if (row.by !== undefined) this.authors.set(row.a, { name: row.by, past: true })
      row.by = undefined
    })
    for (const row of h.sent.drops) h.drops.delete(row)
    this.answered(half)
    this.version++
    this.pump(half)
  }

  /** The room refused a send. */
  onNo(msg: FromRoom<'build-no'>): void {
    const half = this.link && isBuildHalf(msg.h) ? msg.h : null
    const h = half && this.halves[half]
    if (!half || !h?.sent || h.sent.q !== msg.q) return
    const { adds, drops, whole } = h.sent
    this.answered(half, msg.why !== 'rate' && !(whole && msg.why === 'owner'))
    if (msg.why === 'rate') { h.next = Date.now() + RATE_WAIT_MS; this.pump(half); return }
    // Somebody else has work in this half by now, so the same changes go as edits.
    if (whole && msg.why === 'owner') { h.edits = true; this.pump(half); return }
    const refused = whole ? adds.filter(r => !r.n) : adds
    h.rows = h.rows.filter(r => !refused.includes(r))
    for (const row of drops) if (h.drops.delete(row)) h.rows.push(row)
    // Numbered first and in order, then what waits: a row the room kept goes back to its own place.
    h.rows = [...h.rows.filter(r => r.n).sort((a, b) => a.n - b.n), ...h.rows.filter(r => !r.n)]
    h.stale = true
    this.version++
    if (refused.length || drops.length) this.onRefused?.({ half, why: msg.why, items: refused.map(r => r.item) })
    this.pump(half)
  }

  /** What was sent has its answer. `settled`: false when the same is to be sent again. */
  private answered(half: BuildHalf, settled = true): void {
    const h = this.halves[half]
    if (settled) for (const [row, text] of h.sent?.lifts ?? []) if (row.text === text) h.lifts.delete(row)
    h.sent = null
  }

  // -------------------------------------------------------------------------------------------
  // What is held

  /** True when the room holds this world's build and every half of it has arrived. */
  ready(key: string): boolean { return this.world === key && BUILD_HALVES.every(half => this.halves[half].here) }

  private list<T>(half: BuildHalf, key: string, of: (items: BuildItem[]) => T): T | null {
    if (this.world !== key) return null
    const h = this.halves[half]
    if (!h.here && !h.rows.length) return null
    if (h.stale) {
      const items = h.rows.map(r => r.item)
      if (h.list === null || items.length !== h.items.length || items.some((item, i) => item !== h.items[i])) { h.items = items; h.list = of(items) }
      h.stale = false
    }
    return h.list as T
  }
  /** The room's pieces for this world, or null when it holds none for it. */
  pieces(key: string): readonly WirePiece[] | null { return this.list('p', key, items => items as WirePiece[]) }
  /** The room's shaped ground for this world, or null when it holds none for it. */
  land(key: string): readonly SculptStamp[] | null { return this.list('s', key, items => items as SculptStamp[]) }
  /** The room's painted plants for this world, or null when it holds none for it. */
  scatter(key: string): readonly ScatterStamp[] | null { return this.list('c', key, items => items as ScatterStamp[]) }
  /** The room's roads and rivers for this world, or null when it holds none for it. */
  paths(key: string): PlayerPaths | null { return this.list('r', key, items => pathsOf(items as number[][])) }

  /** Whoever made an item: null when it is this player's own. Unknown items are the player's own, made this moment. */
  maker(item: BuildItem): { name: string; builder: boolean } | null {
    const row = this.rowBy.get(item)
    if (!row || (!row.n && row.by === undefined) || (row.n && row.a === this.mineA)) return null
    return row.by !== undefined ? { name: row.by, builder: false } : { name: this.authors.get(row.a)?.name || 'Someone', builder: row.a === 0 }
  }

  /** How many of a type this player has standing, and how many they may. The heavier pieces count as several (buildWeight). */
  allowance(type: BuildType): { used: number; most: number } {
    let used = 0, all = 0, guests = 0
    const half: BuildHalf = type === 'piece' ? 'p' : type === 'plant' ? 'c' : type === 'road' || type === 'river' ? 'r' : 's'
    for (const r of this.halves[half].rows) {
      if (!buildTypes(half, r.wire).includes(type)) continue
      const weight = buildWeight(half, r.wire)
      all += weight
      const own = r.n ? r.a === this.mineA : r.by === undefined
      if (own) used += weight
      if (r.a !== 0 && !this.authors.get(r.a)?.past || (!r.n && !this.isBuilder)) guests += weight
    }
    const world = BUILD_LIMITS[type]
    if (this.isBuilder) return { used: all, most: world }
    const most = Math.min(guestLimit(type, buildGuestShare.value), used + Math.max(0, Math.min(world - all, Math.floor(world * BUILD_GUESTS_PART) - guests)))
    return { used, most }
  }

  // -------------------------------------------------------------------------------------------
  // What this player does

  /**
   * Change one half from `before` to `next`, two lists as build mode held them: what is new is added,
   * what is missing is taken away. What others did meanwhile is in neither and is not touched.
   * Ignored unless this player may build. Read the lists again after: they come back as the room will
   * hold them, in its order, with somebody else's item still there if this player may not take it.
   */
  push(half: 'p', key: string, next: readonly WirePiece[], before?: readonly WirePiece[]): void
  push(half: 's', key: string, next: readonly SculptStamp[], before?: readonly SculptStamp[]): void
  push(half: 'c', key: string, next: readonly ScatterStamp[], before?: readonly ScatterStamp[]): void
  push(half: 'r', key: string, next: PlayerPaths | readonly number[][], before?: PlayerPaths | readonly number[][]): void
  push(half: BuildHalf, key: string, next: never, before: never): void
  push(half: BuildHalf, key: string, next: readonly BuildItem[] | PlayerPaths, before?: readonly BuildItem[] | PlayerPaths): void {
    if (!this.ensure(key)) return
    const list = (v: readonly BuildItem[] | PlayerPaths | undefined): readonly BuildItem[] => !v ? [] : Array.isArray(v) ? v as readonly BuildItem[] : pathItems(v as PlayerPaths)
    this.change(half, list(next), before === undefined ? this.halves[half].rows.map(r => r.item) : list(before))
  }

  /**
   * Set pieces higher or lower where they stand, each keeping its number, its place in the order and
   * its maker: whoever started the world does this when the ground has moved (seating.ts).
   */
  lift(key: string, moved: ReadonlyMap<WirePiece, WirePiece>): void {
    if (!this.isBuilder || key !== this.world) return
    const h = this.halves.p
    for (const row of h.rows) {
      const to = moved.get(row.item as WirePiece), wire = to && wireOf('p', to) as WirePiece | undefined
      if (!wire) continue
      this.raise(row, wire, to)
      // One the room has not been sent yet goes to it at its new height.
      if (row.n || h.sent?.adds.includes(row)) h.lifts.add(row)
    }
    h.stale = true
    this.version++
    this.pump('p')
  }

  /**
   * Bring this player's own saved world to the room: `items` as saved, and who made the ones that are
   * not theirs. Only what differs is sent. `before` is as for push.
   */
  offer(half: BuildHalf, key: string, items: readonly BuildItem[], by: (item: BuildItem) => string | undefined): void {
    if (!this.isBuilder || !this.ensure(key)) return
    // Friends' work already in the room stays: only what this player made is brought into line with their save.
    const h = this.halves[half]
    const theirs = h.rows.filter(r => r.a !== 0 && r.n)
    const have = new Set(theirs.map(r => r.text))
    this.change(half, [...theirs.map(r => r.item), ...items.filter(item => !have.has(itemText(half, item)))], h.rows.map(r => r.item), by)
  }

  private ensure(key: string): boolean {
    if (!this.mayEdit || !cleanBuildKey(key)) return false
    if (key !== this.world) {
      if (!this.isBuilder) return false
      this.begin(key, false)
    }
    return true
  }

  private change(half: BuildHalf, next: readonly BuildItem[], before: readonly BuildItem[], by?: (item: BuildItem) => string | undefined): void {
    const h = this.halves[half]
    const kept = new Set(next)
    const text = new Map<BuildItem, string>()
    const textOf = (item: BuildItem) => { let t = text.get(item); if (t === undefined) text.set(item, t = itemText(half, item)); return t }
    // What is in both, as the same object or as an equal one (paths are copied on their way here).
    const left = before.filter(item => !kept.has(item))
    const had = new Set(before)
    const fresh: BuildItem[] = []
    for (const item of next) {
      if (had.has(item)) continue
      const same = left.findIndex(old => textOf(old) === textOf(item))
      if (same >= 0) left.splice(same, 1); else fresh.push(item)
    }
    for (const item of left) {
      const own = this.rowBy.get(item)
      const row = (own && h.rows.includes(own) ? own : undefined) ?? h.rows.find(r => r.text === textOf(item) && this.mayTake(r))
      if (!row || !this.mayTake(row)) continue
      h.rows.splice(h.rows.indexOf(row), 1)
      if (row.n || h.sent?.adds.includes(row)) h.drops.add(row)
    }
    for (const item of fresh) {
      const wire = wireOf(half, item)
      if (wire === undefined) continue
      const was = this.rowBy.get(item)
      const row = this.row(half, 0, this.mineA, wire, buildText(half, wire), was && item, by?.(item))
      row.theirs = was && was.a > 0 && was.a !== this.mineA
      if (row.by === undefined) row.own = true
      h.rows.push(row)
    }
    h.stale = true
    this.version++
    this.pump(half)
  }
  private mayTake(row: Row): boolean { return this.isBuilder || !row.n || row.a === this.mineA }

  /** The names in the rows of friends from an earlier visit, once each. */
  private friends(rows: readonly Row[]): string[] { return [...new Set(rows.flatMap(r => r.by === undefined ? [] : [r.by]))] }

  /** Send what this half still owes the room, now or when its gap is over. One send at a time. */
  private pump(half: BuildHalf): void {
    const h = this.halves[half]
    clearTimeout(h.timer)
    h.timer = undefined
    if (!this.link || !this.world || !this.mayEdit || !h.here) return
    const now = Date.now()
    const again = (ms: number) => { h.timer = setTimeout(() => this.pump(half), ms) }
    if (h.sent) {
      const wait = h.sent.at + ANSWER_MS - now
      // The same again, word for word: the room answers it once, whichever arrived.
      if (wait <= 0) { h.sent.at = now; for (const m of h.sent.msg) this.link.send(m) }
      again(Math.max(wait, 0) || ANSWER_MS)
      return
    }
    const adds = h.rows.filter(r => !r.n)
    const drops = [...h.drops].filter(r => r.n)
    const lifts = h.lifts.size ? h.rows.filter(r => r.n && h.lifts.has(r)) : []
    if (!adds.length && !drops.length && !lifts.length && this.begun) return
    if (h.next > now) { again(h.next - now); return }
    h.next = now + SEND_GAP_MS
    const q = ++this.seq
    const whole = this.isBuilder && !h.edits && (!this.begun || adds.length > WHOLE_ABOVE || adds.some(r => r.by !== undefined)) && !this.others(half) && !(this.begun && adds.some(r => r.theirs))
    if (whole) this.sendWhole(half, q, now)
    // On their own: a refusal of something new must not take what has only been lifted with it.
    else if (lifts.length) this.sendLifts(half, q, now, lifts)
    else if (this.begun) this.sendEdit(half, q, now, adds, drops)
    if (h.sent) again(ANSWER_MS)
  }

  /** True when somebody who can still build here, other than whoever started the world, has work in this half. */
  private others(half: BuildHalf): boolean { return this.halves[half].rows.some(r => r.n && r.a > 0 && !this.authors.get(r.a)?.past) }

  private sendWhole(half: BuildHalf, q: number, now: number): void {
    const h = this.halves[half], rows = [...h.rows]
    const names = new Map(this.friends(rows).map((name, i) => [name, i + 1]))
    // Friends of an earlier visit already numbered by this room keep their names too.
    for (const r of rows) if (r.n && r.a > 0) { r.by = this.authors.get(r.a)?.name ?? ''; if (!names.has(r.by)) names.set(r.by, names.size + 1) }
    const who = [...names.keys()]
    let at = 0
    const parts = buildParts(half, rows.map(r => r.wire))
    const msg = parts.map((d, i): BuildSend => {
      const as = rows.slice(at, at += d.length).map(r => r.by === undefined ? 0 : names.get(r.by)!)
      return { type: 'build', h: half, w: this.world!, q, i, n: parts.length, d, ...(who.length ? { as, ...(i === parts.length - 1 ? { who } : {}) } : {}) }
    })
    h.sent = { q, msg, adds: rows, drops: [...h.drops], lifts: new Map([...h.lifts].map(r => [r, r.text])), whole: true, at: now }
    for (const m of msg) this.link!.send(m)
  }

  private sendLifts(half: BuildHalf, q: number, now: number, lifted: readonly Row[]): void {
    const msg = { type: 'build-edit' as const, h: half, w: this.world!, q, add: [], drop: [], lift: [] as WireLift[] }
    let chars = JSON.stringify(msg).length
    const lifts = new Map<Row, string>()
    for (const row of lifted) {
      const { y, y2 } = row.wire as WirePiece, lift: WireLift = y2 === undefined ? [row.n, y] : [row.n, y, y2]
      chars += JSON.stringify(lift).length + 1
      if (lifts.size >= BUILD_EDIT_DROPS || chars > BUILD_EDIT_CHARS) break
      msg.lift.push(lift)
      lifts.set(row, row.text)
    }
    this.halves[half].sent = { q, msg: [msg], adds: [], drops: [], lifts, whole: false, at: now }
    this.link!.send(msg)
  }

  private sendEdit(half: BuildHalf, q: number, now: number, adds: readonly Row[], drops: readonly Row[]): void {
    const h = this.halves[half]
    const drop = drops.slice(0, BUILD_EDIT_DROPS)
    const envelope = JSON.stringify({ type: 'build-edit', h: half, w: this.world!, q, add: [], drop: drop.map(r => r.n) }).length
    let chars = envelope
    const add: Row[] = []
    for (const r of adds) {
      chars += JSON.stringify(r.wire).length + 1
      if (add.length >= BUILD_EDIT_ADDS || chars > BUILD_EDIT_CHARS) break
      add.push(r)
    }
    const msg: BuildSend = { type: 'build-edit', h: half, w: this.world!, q, add: add.map(r => r.wire), drop: drop.map(r => r.n) }
    h.sent = { q, msg: [msg], adds: add, drops: drop, lifts: new Map(), whole: false, at: now }
    this.link!.send(msg)
  }
}

/** The one room this page is in. */
export const roomBuild = new RoomBuild()
