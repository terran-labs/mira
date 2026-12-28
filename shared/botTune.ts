/**
 * Bots play a tune on their horns together (issue 1023), agreed by the room so everyone hears
 * the same bots play the same tune. Each client starts it on the next half bar of its own music,
 * so players hear it up to two seconds apart, and more as their tempos follow their speeds.
 *
 * One small message starts a whole tune. The host, which drives the bots, names the tune and
 * who plays, first in line first; the room checks that and relays it to everyone, the host
 * included. Each client then sounds the notes itself, from each bot where it is drawn, in the
 * key and time of its own music (src/audio/hornTunes.ts). No note is ever sent.
 *
 * On the wire it is a JSON tuple, like every rare message (shared/protocol.ts):
 *   [tune, start, bot, bot, ...]
 * tune is an index into HORN_TUNES, and a client that does not have it plays nothing; start is
 * in room seconds.
 *
 * No browser or Node dependencies: the client, the Node server and the Worker share it.
 */
import { isBotId } from './protocol'

/** The most bots in one tune. */
export const TUNE_BAND_MAX = 4
/** How far ahead of the room clock the host starts a tune, seconds, so it reaches everyone first. */
export const TUNE_LEAD = 0.5
/** The room refuses a start further than this from its own clock, seconds. */
export const TUNE_WINDOW = 2
/** The room relays no second tune within this many seconds: longer than any tune lasts. */
export const TUNE_ROOM_GAP = 20

export interface HornTuneEvent {
  tune: number
  /** Room seconds. */
  start: number
  /** Who plays, by id, first in line first. */
  band: number[]
}
export type HornTuneWire = number[]

export const encodeHornTune = (e: HornTuneEvent): HornTuneWire => [e.tune, e.start, ...e.band]

/** A record off the wire, checked for shape and range only, or null. */
export function decodeHornTune(raw: unknown): HornTuneEvent | null {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 2 + TUNE_BAND_MAX) return null
  const [tune, start, ...band] = raw as unknown[]
  if (!Number.isInteger(tune) || (tune as number) < 0 || (tune as number) > 255) return null
  if (typeof start !== 'number' || !Number.isFinite(start)) return null
  if (!band.every((id): id is number => Number.isInteger(id) && isBotId(id as number)) || new Set(band).size !== band.length) return null
  return { tune: tune as number, start, band }
}
