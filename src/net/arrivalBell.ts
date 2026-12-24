/**
 * The game's half of "tell me when someone arrives" (#900, server/arrivalBell.ts).
 *
 * Offered only where both ends can do it: inside the iPhone app, whose bridge has `bell()`
 * (native/apple/Shared/MiraHost.swift), and in a room whose welcome says `bell`. Anywhere else
 * `bellOffered()` is false and the button is never shown.
 *
 * The app shows iOS's permission prompt the first time `bell()` is called, so it is called only
 * from the player's tap, and again quietly on each return to a world they asked about, which
 * renews the request (the room lets one lapse after a week away).
 *
 * What is kept on the device: for each room asked about, the push address given to it, so the
 * bell can be turned off there later and shows as on when the player comes back.
 */
export interface BellDevice { device: string; app?: string; sandbox?: boolean }
type Send = (on: boolean, device: BellDevice) => void
interface Bridge { bell?: () => Promise<unknown> }
export interface BellStore { getItem(key: string): string | null; setItem(key: string, value: string): void }

export const BELL_KEY = 'mira.bell'
/** Raised on window whenever the button should redraw. */
export const BELL_EVENT = 'mira:bell'
/** Rooms remembered at most; the oldest is dropped. */
const REMEMBERED = 24

const bridge = (): Bridge | undefined => (typeof window === 'undefined' ? undefined : (window as Window & { MiraNative?: Bridge }).MiraNative)
const storage = (): BellStore | undefined => { try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined } }

function cleanDevice(x: unknown): BellDevice | null {
  const d = x as BellDevice | null
  if (!d || typeof d !== 'object' || typeof d.device !== 'string' || !/^[0-9a-f]{64,200}$/i.test(d.device)) return null
  return { device: d.device.toLowerCase(), ...(typeof d.app === 'string' ? { app: d.app } : {}), ...(d.sandbox === true ? { sandbox: true } : {}) }
}

export class ArrivalBell {
  private room: { name: string; send: Send } | null = null
  private busy = false
  constructor(private readonly native: () => Bridge | undefined = bridge, private readonly store: () => BellStore | undefined = storage,
    private readonly changed: () => void = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(BELL_EVENT)) }) {}

  private remembered(): Record<string, BellDevice> {
    try {
      const raw = JSON.parse(this.store()?.getItem(BELL_KEY) ?? '{}') as Record<string, unknown>
      const out: Record<string, BellDevice> = {}
      for (const [room, value] of Object.entries(raw ?? {})) { const d = cleanDevice(value); if (d) out[room] = d }
      return out
    } catch { return {} }
  }
  private remember(room: string, device: BellDevice | null): void {
    const all = this.remembered()
    delete all[room]
    if (device) all[room] = device
    const keep = Object.entries(all).slice(-REMEMBERED)
    try { this.store()?.setItem(BELL_KEY, JSON.stringify(Object.fromEntries(keep))) } catch { /* private mode: the bell works for this visit */ }
  }

  /** The room's welcome said it can alert. A world asked about before is asked again, quietly. */
  enter(name: string, send: Send): void {
    this.room = { name, send }
    if (this.offered() && this.remembered()[name]) void this.ask(false)
    this.changed()
  }
  /** Left the room, or it cannot alert. */
  leave(): void {
    if (!this.room) return
    this.room = null
    this.changed()
  }
  /** The room's word on whether it holds this device's request. */
  answered(on: boolean): void {
    if (!this.room) return
    if (!on) this.remember(this.room.name, null)
    this.changed()
  }

  offered(): boolean { return this.room !== null && typeof this.native()?.bell === 'function' }
  on(): boolean { return this.room !== null && this.remembered()[this.room.name] !== undefined }

  /** The player's tap. Resolves to the new state; false too when iOS or the player said no. */
  async toggle(): Promise<boolean> {
    const room = this.room
    if (!room || !this.offered()) return false
    const had = this.remembered()[room.name]
    if (had) {
      room.send(false, had)
      this.remember(room.name, null)
      this.changed()
      return false
    }
    return this.ask(true)
  }

  private async ask(fromTap: boolean): Promise<boolean> {
    const room = this.room
    if (!room || this.busy) return false
    this.busy = true
    try {
      const device = cleanDevice(await this.native()?.bell?.())
      // Permission withdrawn in Settings since: a quiet renewal forgets the request here; the
      // room's copy lapses on its own.
      if (!device) { if (!fromTap) this.remember(room.name, null); return false }
      if (this.room !== room) return false
      room.send(true, device)
      this.remember(room.name, device)
      return true
    } catch { return false } finally { this.busy = false; this.changed() }
  }
}

export const arrivalBell = new ArrivalBell()
