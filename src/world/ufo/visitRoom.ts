/**
 * The world's one UFO visit, on this client (shared/ufoVisits.ts, #1006).
 *
 * In a room, a visit is planned once, by the client of the player it comes to, and flown by
 * everyone from the record the room relays. The planner does not fly its own proposal until the
 * room echoes it, so a refused visit shows nothing anywhere. With no room (off line, tests) this
 * module stands in for one and takes or refuses a proposal by the same rule (`visitFollows`).
 *
 * No renderer imports: the room hookup (src/net) and the visit (motion/opalVisit.ts) meet here.
 */
import { MAX_JSON_BYTES } from '../../../shared/protocol'
import { decodeUfoVisit, encodeUfoVisit, visitEnd, visitFollows, type UfoVisit } from '../../../shared/ufoVisits'

/** What networking tells the visit about the room. Set from src/main.ts. */
export interface UfoRoom {
  /** A room that accepts visit records is connected now. */
  active(): boolean
  /** This client's player id in the room. */
  id(): number
  send(v: UfoVisit): void
}

let room: UfoRoom | undefined
let live: UfoVisit | undefined

export function setUfoRoom(next: UfoRoom | undefined): void { room = next }

/** The room, when one is listening for visit records. */
export function ufoRoom(): UfoRoom | undefined { return room?.active() ? room : undefined }

/** The player id visits here are planned for: ours in a room, 0 off line. */
export function ufoSelf(): number { return ufoRoom()?.id() ?? 0 }

/** A record the room relayed: the room checked it already, so it replaces the one held. */
export function receiveUfoVisit(v: UfoVisit): void { live = v }

/** A fresh welcome or a new world: the room's answer is the whole truth. */
export function resetUfoVisits(v?: UfoVisit | null): void { live = v ?? undefined }

/** The visit playing at room time `now`, if any. */
export function liveUfoVisit(now: number): UfoVisit | undefined {
  if (live && !(visitEnd(live) > now)) live = undefined
  return live
}

/**
 * A record exactly as every other client will read it: through the wire's rounding, so the
 * planner flies the same numbers it sent. Null for a record the wire cannot carry.
 */
export function wiredUfoVisit(v: UfoVisit): UfoVisit | null {
  const text = JSON.stringify(encodeUfoVisit(v))
  // Leave room for the message envelope round the record.
  if (text.length > MAX_JSON_BYTES - 64) return null
  return decodeUfoVisit(JSON.parse(text))
}

/**
 * Propose a visit or its replan. In a room it is sent and plays only once relayed back; with no
 * room it is taken or refused here. False when it was not sent or not taken.
 */
export function proposeUfoVisit(v: UfoVisit, now: number): boolean {
  const record = wiredUfoVisit(v)
  if (!record) return false
  const listening = ufoRoom()
  if (listening) { listening.send(record); return true }
  if (!visitFollows(liveUfoVisit(now) ?? null, record, now)) return false
  receiveUfoVisit(record)
  return true
}
