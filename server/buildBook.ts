/**
 * What a room holds of its world's build while several people may be building it (#542): every item
 * with a number and an author, and the rules an edit must pass. No sockets, no clock and no storage
 * here: the room (server/room.ts) asks, sends and stores.
 *
 * Numbers rise with every item the room accepts and are never used twice, a restart included
 * (`reserve`). Everybody holds the items in number order, so everybody makes the same world.
 */
import {
  BUILD_EDIT_ADDS, BUILD_EDIT_DROPS, BUILD_GUESTS_PART, BUILD_HALVES, BUILD_LIMITS, MAX_BUILD_AUTHORS,
  buildText, buildTypes, buildWeight, cleanBuildItem, cleanBuildKey, cleanBuildRows, guestLimit, guestRefusal, liftedPiece,
  type BuildHalf, type BuildRefusal, type BuildRow, type BuildType, type GuestRules, type WireLift, type WirePiece,
} from '../shared/buildState'

/** Somebody with work in the build. The key tells them again and never leaves the room; it is empty for a friend whose work whoever started the world brought back from an earlier visit. */
export interface BuildAuthor { key: string; name: string }
/** Whoever started the world, always the first author. */
export const BUILDER_KEY = 'builder'
/**
 * The table's last place, which everybody shares who comes once every other is taken by somebody with
 * work here. Without it a few dozen throwaway visitors with one flower each would shut every friend out.
 */
const CROWD = MAX_BUILD_AUTHORS - 1
const CROWD_KEY = 'crowd'
/** Numbers set aside in storage at a time, so a room that wakes never gives one out again. */
const RESERVE = 256
/** How many items taken from friends the room can still give back to them. */
const TAKEN = 1024

export interface EditBy { key: string; name: string; builder: boolean }
/** `as`: the maker of each item added, where some of them are not `a`'s. */
export interface EditDone { n: number; a: number; add: unknown[]; as?: number[]; drop: number[]; lift: WireLift[] }
/** What the room knows that the book does not: where people are, and the settings. */
export interface EditRules extends Omit<GuestRules, 'others'> { sharePercent: number }

/** The book's small entry in storage, beside one entry for each half. */
export interface BookMeta { w: string; rev: Record<BuildHalf, number>; top: number; reserved: number; authors: BuildAuthor[] }
export interface StoredHalf { d: unknown[]; ns: number[]; as: number[] }

const perHalf = <T>(make: () => T): Record<BuildHalf, T> => ({ p: make(), s: make(), c: make(), r: make() })

export class BuildBook {
  rows: Record<BuildHalf, BuildRow[]> = perHalf(() => [])
  rev: Record<BuildHalf, number> = perHalf(() => 0)
  authors: BuildAuthor[] = [{ key: BUILDER_KEY, name: '' }]
  /** The next number to give. */
  next = 1
  /** Numbers under this one are set aside in storage. */
  reserved = 0
  /** Storage holds every change up to this number. */
  top = 1
  /**
   * After a restart: the numbers that may have been given and then lost with it. A player whose
   * item has one of these and is not here offers it again, instead of taking it for removed.
   */
  lost: readonly [from: number, to: number] = [0, 0]
  /**
   * What whoever started the world took away of others' work, the latest last. Put back as it was, by an undo, it is
   * theirs again: as the builder's own its maker could never take it away. A restart forgets this, and nothing else.
   */
  private readonly taken: { half: BuildHalf; text: string; key: string }[] = []

  constructor(readonly w: string) {}

  /** True when somebody who can still build here, other than whoever started the world, owns anything in this half. */
  shared(half: BuildHalf): boolean {
    return this.rows[half].some(r => r.a !== 0 && !!this.authors[r.a]?.key)
  }

  /** True when the next `count` numbers have to be set aside in storage first (then store `meta`). */
  reserve(count: number): boolean {
    if (this.next + count <= this.reserved) return false
    this.reserved = this.next + count + RESERVE
    return true
  }

  /**
   * Put a whole half in place of the one held, as whoever started the world sent it. `who` names the
   * friends it says made some of it: they are named, and cannot be told again. Returns the first
   * number given and each friend's place among the authors, or why not.
   */
  replace(half: BuildHalf, raw: { d: readonly unknown[]; as: readonly unknown[] }, who: readonly string[]): { n: number; who: number[] } | BuildRefusal {
    if (this.shared(half)) return 'owner'
    const rows = cleanBuildRows(half, { d: raw.d, ns: [], as: raw.as })
    this.rows[half] = []
    const places = who.map(name => this.place({ key: '', name }))
    const n = this.next
    this.rows[half] = rows.map(({ d, a }) => this.number(half, d, a > 0 ? places[a - 1] ?? 0 : 0))
    this.rev[half]++
    return { n, who: places }
  }

  /**
   * Add, take away, and lift. All of it or nothing: the reason comes back instead. A lifted piece
   * keeps its number, its place in the order and its maker, so a course is still run gate by gate
   * and a friend's work is still theirs.
   */
  edit(half: BuildHalf, by: EditBy, rawAdd: unknown, rawDrop: unknown, rules: EditRules, rawLift: unknown = []): EditDone | BuildRefusal {
    if (!Array.isArray(rawAdd) || !Array.isArray(rawDrop) || !Array.isArray(rawLift)
      || rawAdd.length > BUILD_EDIT_ADDS || rawDrop.length > BUILD_EDIT_DROPS || rawLift.length > BUILD_EDIT_DROPS) return 'size'
    if (rawLift.length && !by.builder) return 'owner'
    if (rawLift.length && (half !== 'p' || !rawLift.every(l => Array.isArray(l)))) return 'size'
    const add = rawAdd.map(item => cleanBuildItem(half, item))
    if (add.includes(undefined) || !rawDrop.every(n => Number.isInteger(n) && n > 0)) return 'size'
    const rows = this.rows[half]
    // One that has gone meanwhile needs no lifting.
    const lifted = new Map<number, WirePiece>()
    for (const lift of rawLift as unknown[][]) {
      const row = rows.find(r => r.n === lift[0])
      const piece = row && liftedPiece(row.d as WirePiece, lift)
      if (row && !piece) return 'size'
      if (piece) lifted.set(row!.n, piece)
    }
    const known = by.builder ? 0 : this.placeOf(by.key)
    // A number already gone is what its sender wanted. Somebody else's item is not theirs to take.
    const wanted = new Set(rawDrop as number[])
    const drop = rows.filter(r => wanted.has(r.n))
    if (!by.builder && drop.some(r => r.a !== known)) return 'owner'
    if (add.length) {
      const why = this.overfull(half, by.builder ? 0 : known, by.builder, add, wanted, rules.sharePercent)
      if (why) return why
      if (!by.builder) {
        const others = half === 'p' || half === 'c' ? [] : this.rows.p.filter(r => r.a !== known).map(r => r.d)
        for (const item of add) { const no = guestRefusal(half, item, { ...rules, others }); if (no) return no }
      }
    }
    const a = by.builder ? 0 : add.length ? this.place(by) : known
    if (add.length || drop.length || lifted.size) this.rev[half]++
    if (drop.length || lifted.size) this.rows[half] = rows.filter(r => !wanted.has(r.n)).map(r => lifted.has(r.n) ? { ...r, d: lifted.get(r.n) } : r)
    if (by.builder) {
      for (const r of drop) if (r.a !== 0 && this.authors[r.a]?.key) this.taken.push({ half, text: buildText(half, r.d), key: this.authors[r.a].key })
      this.taken.splice(0, this.taken.length - TAKEN)
    }
    const n = this.next
    const made = add.map(d => this.number(half, d, by.builder ? this.makerOf(half, d) : a))
    this.rows[half].push(...made)
    const lift = [...lifted].filter(([at]) => !wanted.has(at)).map(([at, p]): WireLift => p.y2 === undefined ? [at, p.y] : [at, p.y, p.y2])
    return { n, a, add: made.map(r => r.d), ...(made.some(r => r.a !== a) ? { as: made.map(r => r.a) } : {}), drop: drop.map(r => r.n), lift }
  }

  /** Whose an item is that whoever started the world adds: the friend's they had taken it from, else their own. */
  private makerOf(half: BuildHalf, d: unknown): number {
    const text = buildText(half, d)
    for (let i = this.taken.length - 1; i >= 0; i--) {
      if (this.taken[i].half !== half || this.taken[i].text !== text) continue
      const [{ key }] = this.taken.splice(i, 1)
      return Math.max(0, this.authors.findIndex(author => author.key === key))
    }
    return 0
  }

  private number(half: BuildHalf, d: unknown, a: number): BuildRow {
    const n = this.next++
    return { n, a, d: half === 'p' ? { ...(d as WirePiece), id: n } : d }
  }

  /** Whose work this key's is: their own place in the table, else the shared one if there is one, or -1. */
  placeOf(key: string): number {
    const at = this.authors.findIndex(a => a.key === key)
    return at < 0 && this.authors.length > CROWD ? CROWD : at
  }

  /** The author's place in the table, made if they have none: the shared one when it is full of people with work here. */
  private place(who: BuildAuthor): number {
    const at = this.authors.findIndex((a, i) => i > 0 && a.key === who.key && (who.key !== '' || a.name === who.name))
    if (at > 0) { this.authors[at].name = who.name; return at }
    if (this.authors.length < CROWD) return this.authors.push({ key: who.key, name: who.name }) - 1
    const used = new Set(BUILD_HALVES.flatMap(h => this.rows[h].map(r => r.a)))
    const free = this.authors.findIndex((_, i) => i > 0 && i < CROWD && !used.has(i))
    if (free > 0) this.authors[free] = { key: who.key, name: who.name }
    else this.authors[CROWD] = { key: CROWD_KEY, name: 'More friends' }
    return free > 0 ? free : CROWD
  }

  /** 'budget' when the world, the guests between them or this guest alone would hold too much of anything. */
  private overfull(half: BuildHalf, a: number, builder: boolean, add: readonly unknown[], drop: ReadonlySet<number>, sharePercent: number): 'budget' | null {
    const all: Partial<Record<BuildType, number>> = {}, guests: Partial<Record<BuildType, number>> = {}, own: Partial<Record<BuildType, number>> = {}
    const count = (into: Partial<Record<BuildType, number>>, d: unknown) => { for (const t of buildTypes(half, d)) into[t] = (into[t] ?? 0) + buildWeight(half, d) }
    for (const r of this.rows[half]) {
      if (drop.has(r.n)) continue
      count(all, r.d)
      if (r.a !== 0 && this.authors[r.a]?.key) count(guests, r.d)
      if (r.a === a) count(own, r.d)
    }
    for (const d of add) for (const into of builder ? [all] : [all, guests, own]) count(into, d)
    for (const t of new Set(add.flatMap(d => buildTypes(half, d)))) {
      if (all[t]! > BUILD_LIMITS[t]) return 'budget'
      if (!builder && (guests[t]! > Math.floor(BUILD_LIMITS[t] * BUILD_GUESTS_PART) || own[t]! > guestLimit(t, sharePercent))) return 'budget'
    }
    return null
  }

  /** True while nobody's work stands here. */
  get empty(): boolean { return BUILD_HALVES.every(half => this.stored(half).d.length === 0) }

  meta(): BookMeta {
    return { w: this.w, rev: { ...this.rev }, top: this.top, reserved: this.reserved, authors: this.authors.map(a => ({ ...a })) }
  }
  stored(half: BuildHalf): StoredHalf {
    const rows = this.rows[half]
    return { d: rows.map(r => r.d), ns: rows.map(r => r.n), as: rows.map(r => r.a) }
  }

  /** A book back from storage, every item through the same checks as one from a client; null when it is not one. */
  static restore(meta: unknown, halves: (half: BuildHalf) => unknown): BuildBook | null {
    const m = meta as Partial<BookMeta> | null | undefined
    const w = cleanBuildKey(m?.w)
    if (!m || !w || !Array.isArray(m.authors)) return null
    const book = new BuildBook(w)
    const whole = (v: unknown, least: number) => typeof v === 'number' && Number.isInteger(v) && v >= least ? v : least
    book.authors = m.authors.slice(0, MAX_BUILD_AUTHORS).map(a => ({ key: typeof a?.key === 'string' ? a.key : '', name: typeof a?.name === 'string' ? a.name : '' }))
    if (book.authors[0]?.key !== BUILDER_KEY) return null
    let last = 0
    for (const half of BUILD_HALVES) {
      const h = halves(half) as Partial<StoredHalf> | null | undefined
      const list = (v: unknown): unknown[] => Array.isArray(v) ? v : []
      const rows = cleanBuildRows(half, { d: list(h?.d), ns: list(h?.ns), as: list(h?.as) })
      // Numbered, rising, and by somebody in the table: anything else is not what this room stored.
      let before = 0
      book.rows[half] = rows.filter(r => r.n > before && r.a < book.authors.length && (before = r.n) > 0)
        .map(r => half === 'p' ? { ...r, d: { ...(r.d as WirePiece), id: r.n } } : r)
      last = Math.max(last, before)
      book.rev[half] = whole(m.rev?.[half], 0)
    }
    book.top = whole(m.top, 1)
    book.next = Math.max(whole(m.reserved, 1), last + 1)
    book.reserved = book.next
    book.lost = [Math.min(book.top, book.next), book.next]
    return book
  }
}
