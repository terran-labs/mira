/**
 * Client-side room bridge for Desert dew carriers' live sidesteps (#1968).
 * Wired once from src/main.ts and fed by src/net/index.ts on welcome and dew-shifts messages.
 */
import { DEW_STALE_MS, decodeDewShifts, type DewShiftsRecord, type DewShiftsWire } from '../../../../shared/dewCarriers'

export interface DewRoom {
  /** True while connected to a room whose welcome advertised dewShifts support. */
  active(): boolean
  /** True when this client drives player or bot `id`. */
  speaksFor(id: number): boolean
  send(s: DewShiftsWire | null): void
}

let room: DewRoom | undefined
let latest: DewShiftsRecord | null = null

export function setDewRoom(next: DewRoom | undefined): void {
  room = next
}

export function dewRoom(): DewRoom | undefined {
  return room?.active() ? room : undefined
}

export function resetDewShifts(raw?: DewShiftsWire | null): void {
  latest = raw ? decodeDewShifts(raw) : null
}

export function receiveDewShifts(raw: DewShiftsWire | null): void {
  latest = raw ? decodeDewShifts(raw) : null
}

/** Latest fresh room sidestep snapshot at room time `now`, or null when absent or stale. */
export function currentDewShifts(now: number): DewShiftsRecord | null {
  if (!latest || !Number.isFinite(now)) return null
  if (Math.abs(now - latest.t) > DEW_STALE_MS * 0.001) return null
  return latest
}
