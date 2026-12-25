/**
 * What `?meet=<animal>` asks of the first start of a visit (#1065), and `&time=HH` of its light.
 *
 * The link is read once, when the page starts. Without the switch nothing here does anything. With it:
 *
 * - The first start of the visit is the link's, and a pose saved by an earlier visit is never restored over it (`orSaved`,
 *   asked on both arrival paths in main.ts).
 * - The start is asked for once (`take`). After it the game moves nobody: a rebuild, another world or a later arrival behaves
 *   as it always has.
 *
 * The light. The sun on this round planet is local: at the planet's noon one side of the world is dark. So the visitor who
 * opens the room has the hour set by the sun WHERE THE ANIMAL IS: in daylight, or at the hour `&time=HH` names. Somebody
 * joining a room that already runs changes nothing: the hour is the room's.
 */
import { MEET_ANIMALS, meetAnimal } from './creatures/meet'
import { currentHour, dayNow } from './sky/dayCycle'
import { hourWhere } from './sky/hourWhere'
import { wrapHour } from './sky/skyMath'
import type { MeetStart, Terrain } from './Terrain'

/** The hour by the sun, at the animal, that a link's visit opens at when neither it nor the animal names one. */
export const LINK_HOUR = 10

/** `&time=HH` as a link gives it: an hour by the sun at the place, 0 to 24. Undefined when absent or not an hour. */
export function linkHour(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === '') return undefined
  const hour = Number(raw)
  return Number.isFinite(hour) && hour >= 0 && hour <= 24 ? hour : undefined
}

/**
 * The planet's hour (`sun.timeOfDay`, set at room time `now`) that makes it `wanted` o'clock by the sun at x on a world `size`
 * metres round. The same arithmetic as `hourWhere`, turned about.
 */
export function planetHourFor(x: number, size: number, wanted: number, now: number = dayNow()): number {
  return wrapHour(currentHour(now) + wanted - hourWhere(x, size, now))
}

/** What the start asks of the game at the moment of the first arrival. */
export interface LinkWorld {
  terrain: Pick<Terrain, 'meetStart' | 'wrapSize' | 'size'>
  /** This visitor opened the room, or plays alone, and may set its hour. */
  opens: boolean
  /** Set the planet's hour, as the sky card's slider does. */
  setHour(planetHour: number): void
  /** The screen's width over its height. */
  aspect?: number
}

export interface LinkStart {
  /** The link names a start of its own. */
  readonly asks: boolean
  /**
   * Whether a pose saved by an earlier visit is restored at an arrival. Never when the link names a start: `saved`, which does
   * the restoring, is not even asked.
   */
  orSaved(saved: () => boolean): boolean
  /** The link's start, at the first arrival. Undefined then when the pad is to be used, and always afterwards. */
  take(world: LinkWorld): MeetStart | undefined
}

/** Read the link once. `log` is the console. */
export function readLinkStart(query: URLSearchParams, log: (line: string) => void = line => console.info(line)): LinkStart {
  const raw = query.get('meet'), animal = meetAnimal(raw), asked = linkHour(query.get('time'))
  if (raw && !animal) log(`[meet] "${raw}" is not an animal this link knows (${MEET_ANIMALS.join(', ')}); starting at the pad`)
  let taken = false
  return {
    asks: animal !== undefined,
    orSaved: saved => animal === undefined && saved(),
    take({ terrain, opens, setHour, aspect }) {
      if (taken || animal === undefined) return undefined
      taken = true
      const ask = () => terrain.meetStart?.(animal, aspect)
      let start = ask()
      if (!start) { log(`[meet] no ${animal} lives in this world; starting at the pad`); return undefined }
      let light = 'the hour is left alone, this room was already running'
      if (opens) {
        const hour = asked ?? start.hour ?? LINK_HOUR
        // They keep the hours of the sun over their home, so the one asked for may be elsewhere at the new hour: it is asked
        // again, and a second round settles what the first left.
        for (let round = 0; round < 2; round++) {
          setHour(planetHourFor(start.home, terrain.wrapSize ?? terrain.size, hour))
          start = ask() ?? start
        }
        light = `it is ${hour.toFixed(1)} by the sun there`
      }
      const a = start.animal, where = `${animal} at ${a.x.toFixed(0)}, ${a.z.toFixed(0)}`
      if (!start.position) { log(`[meet] ${where}; nowhere within reach of it to start; starting at the pad; ${light}`); return undefined }
      log(`[meet] ${where}; starting at ${start.position.x.toFixed(0)}, ${start.position.z.toFixed(0)}: ${start.note}; ${light}`)
      return start as MeetStart
    },
  }
}
