/**
 * What moves this player's clouds with weather.shared on (#871): the room's record where there is one (shared/cloudMotion.ts),
 * or the plain formula. src/net tells it what the room says, and the weather state asks it once a frame.
 *
 * In a room the clouds never follow a slider by themselves. A room that keeps a record sends one for every change, so until it
 * arrives they go on as they were. A room from before the record sends none, and there each change moves them as it always has.
 * Alone, with no room to ask, the record is this player's own.
 */
import { type CloudLaw, type CloudMotion, type CloudRecord, cleanCloudRecord, nextCloudRecord, sameCloudLaw } from '../../../shared/cloudMotion'
import { weatherTime } from './wind'

let record: CloudRecord | null = null
/** With no record: the law the clouds are drawn by. */
let held: CloudLaw | null = null
let room: 'none' | 'old' | 'keeps' = 'none'

const lawOf = (l: CloudLaw): CloudLaw => ({ seed: l.seed, speed: l.speed, storminess: l.storminess, heading: l.heading })

/** A room's welcome. `clouds` is its record, null while it has none, and absent from a room that keeps none. */
export function cloudsOfRoom(clouds: unknown): void {
  room = clouds === undefined ? 'old' : 'keeps'
  held = null
  record = cleanCloudRecord(clouds, weatherTime())
}

/** The room has a new record, or null: none, and what was kept is of no use either. */
export function takeRoomClouds(raw: unknown): void {
  if (raw === null) { forgetClouds(); return }
  record = cleanCloudRecord(raw, weatherTime()) ?? record
}

/** The world was reset, or the clouds no longer come from the clock: whatever was kept is of no use. */
export function forgetClouds(): void { record = null; held = null }

/** There is no room to ask any more: this player's own game goes on from what the last one said. */
export function cloudsAlone(): void { room = 'none' }

/**
 * What moves the clouds now, with the sliders at `law`. Asked once a frame while the clouds come from the clock. `fresh`: they
 * have only now begun to, so a law held from an earlier while says nothing.
 */
export function cloudMotion(law: CloudLaw, t: number, fresh = false): CloudMotion {
  if (fresh) held = null
  if (record && record.seed !== law.seed) record = null
  if (record) {
    if (room === 'none' && !sameCloudLaw(record, law)) record = nextCloudRecord(record, law, t)
    return record
  }
  if (!held || held.seed !== law.seed) held = lawOf(law)
  if (sameCloudLaw(held, law) || room === 'keeps') return held
  if (room === 'none') return record = nextCloudRecord(held, law, t)
  return held = lawOf(law)
}
