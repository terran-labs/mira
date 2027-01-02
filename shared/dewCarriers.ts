/**
 * Shared wire codec for Desert dew carriers' live sidestep offsets (#1968).
 *
 * The carriers' climb, crest stand, walk down and resting circle are pure functions of room
 * time, and parked-car detours are identical on every screen. Only the gradual 0.44 m/s
 * sidestep around a moving vehicle depends on prior frames. While any carrier is displaced
 * off its parked detour, one nearby client reports the seven (shiftX, shiftZ) offsets in
 * whole millimetres with the room timestamp so late joiners start within centimetres of
 * everyone else from their first frame, without snapping anyone already watching.
 *
 * Wire tuple: [t, x0, z0, x1, z1, ..., x6, z6] (15 numbers: room seconds + 14 integer mm).
 * No browser or Node dependencies: shared by client, Node server and Cloudflare Worker.
 */

export const DEW_CARRIER_COUNT = 7
/** Largest sidestep magnitude accepted on the wire, in metres. */
export const DEW_SHIFT_MAX_M = 16
const DEW_SHIFT_MAX_MM = DEW_SHIFT_MAX_M * 1000
/** Length of the wire tuple: timestamp + two millimetre offsets per carrier. */
const DEW_WIRE_LEN = 1 + DEW_CARRIER_COUNT * 2
/** Room seconds ceiling matching protocol MAX_STATE_TIME (1e10). */
const DEW_TIME_LIMIT = 1e10

/** Milliseconds before another driver may take over reporting if the claimant goes quiet. */
export const DEW_CLAIM_MS = 1200
/** Milliseconds the room keeps the latest sidestep snapshot for late joiners. */
export const DEW_STALE_MS = 2000
/** Largest clock difference from the room accepted for a sidestep report, ms. */
export const DEW_CLOCK_OFF_MS = 5000
/** Max reports per second accepted from the active claimant. */
export const DEW_STATES_PER_SECOND = 10
/** Seconds between reports from the active client while carriers are stepping aside. */
export const DEW_SEND_INTERVAL_S = 0.2

export type DewShiftsWire = [number, ...number[]]

export interface DewShiftsRecord {
  /** Room clock seconds when the sidesteps were sampled. */
  t: number
  /** Interleaved [shiftX0, shiftZ0, ..., shiftX6, shiftZ6] in metres. */
  shifts: number[]
}

function clampMm(metres: number): number {
  if (!Number.isFinite(metres)) return 0
  return Math.max(-DEW_SHIFT_MAX_MM, Math.min(DEW_SHIFT_MAX_MM, Math.round(metres * 1000)))
}

export function encodeDewShifts(t: number, shifts: readonly number[]): DewShiftsWire {
  const out: number[] = new Array(DEW_WIRE_LEN)
  out[0] = Number.isFinite(t) ? t : 0
  for (let i = 0; i < DEW_CARRIER_COUNT * 2; i++) out[1 + i] = clampMm(shifts[i] ?? 0)
  return out as DewShiftsWire
}

export function decodeDewShifts(raw: unknown): DewShiftsRecord | null {
  if (!Array.isArray(raw) || raw.length !== DEW_WIRE_LEN) return null
  const t = raw[0]
  if (typeof t !== 'number' || !Number.isFinite(t) || Math.abs(t) > DEW_TIME_LIMIT) return null
  const shifts = new Array<number>(DEW_CARRIER_COUNT * 2)
  for (let i = 0; i < DEW_CARRIER_COUNT * 2; i++) {
    const v = raw[1 + i]
    if (typeof v !== 'number' || !Number.isInteger(v) || Math.abs(v) > DEW_SHIFT_MAX_MM) return null
    shifts[i] = v * 0.001
  }
  return { t, shifts }
}
