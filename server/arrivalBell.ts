/**
 * "Tell me when someone arrives" (#900). A player in the iPhone app taps a bell in a private
 * world; when someone lands there while they are away, their phone says so.
 *
 * Mira has no accounts, so a request is a device's push address kept beside one world: no name,
 * no anonymous id, nothing that says who asked. Kept in the room object's own storage, apart
 * from the roster snapshot (as server/banish.ts is), so it outlives the room emptying, which is
 * the whole point. A request ends when the bell is turned off, after BELL_MS without the device
 * returning, or when Apple says the app is gone from that device.
 */

/** A request lasts this long after the device last asked, ms. Returning to the world renews it. */
export const BELL_MS = 7 * 24 * 3_600_000
/** One device hears from one world at most this often, ms. A friend reloading is not three arrivals. */
export const BELL_QUIET_MS = 10 * 60_000
/** At most this many devices per world. */
export const BELL_CAP = 32
/** The apps a request may name: the bundle ids of the store app and the beta app (native/apple). */
export const BELL_APPS = ['cc.mira.app', 'cc.mira.beta'] as const
export type BellApp = typeof BELL_APPS[number]

export interface Bell {
  /** The device's push address from Apple, lower-case hex. */
  device: string
  app: BellApp
  /** A development build, which Apple serves from its sandbox host. */
  sandbox?: true
  /** Server ms when the request ends. */
  until: number
  /** Server ms of the last alert sent to it. */
  rangAt?: number
}

/** What an alert says. `room` is the world's name on the address, for the tap that opens it. */
export interface Arrival { room: string; name: string }
/** 'gone': Apple no longer knows the device, so the request is dropped. */
export type Rung = 'ok' | 'gone' | 'failed'
export type BellRinger = (bell: Bell, arrival: Arrival) => Promise<Rung>

/** A device address off the wire: lower-case hex of a sane length, or null. */
export function cleanBellDevice(x: unknown): string | null {
  if (typeof x !== 'string') return null
  const s = x.trim().toLowerCase()
  return /^[0-9a-f]{64,200}$/.test(s) ? s : null
}
export const isBellApp = (x: unknown): x is BellApp => typeof x === 'string' && (BELL_APPS as readonly string[]).includes(x)

export class BellList {
  private entries: Bell[]
  constructor(saved: unknown, private readonly now: () => number) {
    this.entries = Array.isArray(saved) ? saved.filter(isBell).slice(0, BELL_CAP) : []
  }
  /** Drop the ones that have ended. Returns whether anything changed. */
  prune(): boolean {
    const now = this.now(), before = this.entries.length
    this.entries = this.entries.filter(b => b.until > now)
    return this.entries.length !== before
  }
  has(device: string): boolean {
    this.prune()
    return this.entries.some(b => b.device === device)
  }
  /**
   * Ask, or ask again (which renews it and keeps its quiet time). At the cap the request ending
   * soonest makes room: it is the device that has stayed away longest.
   */
  ask(device: string, app: BellApp, sandbox: boolean): Bell {
    this.prune()
    const old = this.entries.find(b => b.device === device)
    this.entries = this.entries.filter(b => b !== old)
    if (this.entries.length >= BELL_CAP) {
      const first = this.entries.reduce((a, b) => (b.until < a.until ? b : a))
      this.entries.splice(this.entries.indexOf(first), 1)
    }
    const bell: Bell = { device, app, ...(sandbox ? { sandbox: true as const } : {}), until: this.now() + BELL_MS, ...(old?.rangAt !== undefined ? { rangAt: old.rangAt } : {}) }
    this.entries.push(bell)
    return bell
  }
  /** Turn it off, or forget a device Apple no longer knows. Returns whether it was there. */
  forget(device: string): boolean {
    const before = this.entries.length
    this.entries = this.entries.filter(b => b.device !== device)
    return this.entries.length !== before
  }
  /**
   * Someone arrived: the requests to alert now, each marked as rung. Leaves out a device whose
   * owner is in the world (`here`) and one alerted within BELL_QUIET_MS.
   */
  due(here: ReadonlySet<string>): Bell[] {
    this.prune()
    const now = this.now()
    const due = this.entries.filter(b => !here.has(b.device) && (b.rangAt === undefined || now - b.rangAt >= BELL_QUIET_MS || b.rangAt > now))
    for (const b of due) b.rangAt = now
    return due.map(b => ({ ...b }))
  }
  get size(): number { return this.entries.length }
  save(): Bell[] { return this.entries.map(b => ({ ...b })) }
}

function isBell(x: unknown): x is Bell {
  const b = x as Bell
  return !!b && cleanBellDevice(b.device) === b.device && isBellApp(b.app)
    && typeof b.until === 'number' && Number.isFinite(b.until)
    && (b.sandbox === undefined || b.sandbox === true)
    && (b.rangAt === undefined || (typeof b.rangAt === 'number' && Number.isFinite(b.rangAt)))
}
