/**
 * What `?meet=<animal>` asks of the first start of a visit (#1065), and `&time=HH` of its light.
 *
 * The link is read once, when the page starts. Without the switch nothing here does anything. With it:
 *
 * - The first start of a visit that opens the link is the link's. A page that was reloaded is the same visit: it resumes where
 *   the player had driven to, as every reload does, and the link's start is used only when there is no such place to resume
 *   (`orSaved`, asked on both arrival paths in main.ts).
 * - The start is asked for once (`take`). After it the game moves nobody: a rebuild, another world or a later arrival behaves
 *   as it always has. Entering another planet first does not use it up.
 * - A link that goes to the lobby opens the card of its animal's planet there, once (`card`), and that card says who lives on
 *   it for as long as the start still waits (`says`).
 *
 * The light. The sun on this round planet is local: at the planet's noon one side of the world is dark. So the visitor who
 * opens the room has the hour set by the sun WHERE THE ANIMAL IS: in daylight, or at the hour `&time=HH` names. Somebody
 * joining a room that already runs changes nothing: the hour is the room's.
 */
import { cleanRecipeId, type RecipeId } from '../../shared/recipes'
import { MEET, MEET_ANIMALS, meetAnimal } from './creatures/meet'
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
  terrain: Pick<Terrain, 'meetStart' | 'meetSettle' | 'wrapSize' | 'size'>
  /** This visitor opened the room, or plays alone, and may set its hour. */
  opens: boolean
  /** Set the planet's hour, as the sky card's slider does. */
  setHour(planetHour: number): void
  /** Server-assigned arrival slot index (0..N-1) so simultaneous arrivals pick distinct scenic spots before states arrive (#1274). */
  slot?: number
  /** The screen's width over its height. */
  aspect?: number
  /** The planet arrived at. Absent, it is taken to be the link's. */
  planet?: string
  /** The people who stand somewhere already, as far as they have been heard from: the start and its lens keep clear of them. */
  others?: readonly { x: number; y: number; z: number }[]
  /** Where the visitor's vehicle stands now, when the start is asked for again: it stays while that place is clear. */
  mine?: { x: number; z: number }
  /** The cover is about to lift: the last time a start is asked for, with every plant of the world in its place. */
  lifting?: boolean
}

export interface LinkStart {
  /** The link names a start of its own. */
  readonly asks: boolean
  /** The planet whose card the lobby opens by itself. Undefined for a link that names a room or a world of its own, or no animal of its planet. */
  readonly card?: RecipeId
  /**
   * One line for a planet's card: who lives there. Only the link's planet, and only until its start is used. The card's button to them
   * leads to the planet's own public world, where they do live; a new world has a seed of its own, and may be without them.
   */
  says(planet: string): string | undefined
  /**
   * Whether the place this tab saved is restored at an arrival. `saved` does the restoring. On a page that opened a link that
   * names a start it is not even asked; on one that was reloaded it is, and once it has restored, the link's start is spent.
   */
  orSaved(saved: () => boolean): boolean
  /** The link's start, at the first arrival. Undefined then when the pad is to be used, and always afterwards. */
  take(world: LinkWorld): MeetStart | undefined
  /**
   * The same start once more, before the player has seen it: somebody was heard from only after it was taken, and stands there, or the
   * cover is about to lift, and plants that were set out only after it was taken stand there. The hour is left alone. Undefined unless the link's start was the one used, and when it is to stay as it is. Null when there is no room for
   * one more beside the animal: then theirs is the start everybody has. As the cover lifts it is asked for once, and with nowhere
   * better the first answer stays.
   */
  again(world: LinkWorld): MeetStart | null | undefined
  /** Look for what `again` will be asked, a little in every frame. Undefined where nothing will be. */
  settle(world: LinkWorld): Promise<void> | undefined
}

/** Read the link once. `reloaded`: this page is a reload, and not a visit that has just opened the link. `log` is the console. */
export function readLinkStart(query: URLSearchParams, log: (line: string) => void = line => console.info(line), reloaded = false): LinkStart {
  const raw = query.get('meet'), animal = meetAnimal(raw), asked = linkHour(query.get('time'))
  if (raw && !animal) log(`[meet] "${raw}" is not an animal this link knows (${MEET_ANIMALS.join(', ')}); starting at the pad`)
  let taken = false, restored = false, used = false
  // A room, a seed or a world in the link is the world it means, whichever that is. Else it is its planet's public one.
  const own = ['room', 'seed', 'world'].some(key => query.has(key)), its = animal && MEET[animal]
  const planet = own || !its ? undefined : cleanRecipeId(query.get('planet')?.trim().toLowerCase()) ?? its.planet
  const card = its && planet === its.planet ? planet : undefined
  return {
    asks: animal !== undefined,
    card,
    says: on => card !== undefined && on === card && !taken ? `${its!.lives} here.` : undefined,
    orSaved: saved => {
      // Restored already, the later of the two arrival paths asks again and is told the same.
      if (animal !== undefined && !restored && (taken || !reloaded)) return false
      const back = saved()
      // Spent: a later arrival of this visit never takes the player from where they are to the animal.
      if (back) restored = taken = true
      return back
    },
    take({ terrain, opens, setHour, aspect, planet: at, others, slot }) {
      if (taken || animal === undefined) return undefined
      if (planet !== undefined && at !== undefined && at !== planet) { log(`[meet] the link's ${animal} is on another planet; starting at the pad`); return undefined }
      taken = true
      // Where it is depends on nobody's number: the visitor's own place is looked for once, when the hour is set.
      const ask = (own = !opens) => terrain.meetStart?.(animal, aspect, others, own ? slot : undefined)
      let start = ask()
      if (!start) { log(`[meet] no ${animal} lives in this world; starting at the pad`); return undefined }
      let light = 'the hour is left alone, this room was already running'
      if (opens) {
        const hour = asked ?? start.hour ?? LINK_HOUR
        // They keep the hours of the sun over their home, so the one asked for may be elsewhere at the new hour: it is asked
        // again, and a second round settles what the first left.
        for (let round = 0; round < 2; round++) {
          setHour(planetHourFor(start.home, terrain.wrapSize ?? terrain.size, hour))
          start = ask(round > 0) ?? start
        }
        light = `it is ${hour.toFixed(1)} by the sun there`
      }
      const a = start.animal, where = `${animal} at ${a.x.toFixed(0)}, ${a.z.toFixed(0)}`
      if (!start.position) { log(`[meet] ${where}; nowhere within reach of it to start; starting at the pad; ${light}`); return undefined }
      log(`[meet] ${where}; starting at ${start.position.x.toFixed(0)}, ${start.position.z.toFixed(0)}: ${start.note}; ${light}`)
      used = true
      return start as MeetStart
    },
    settle: ({ terrain, aspect, others, slot, mine }) => used && animal !== undefined ? terrain.meetSettle?.(animal, aspect, others, slot, mine) : undefined,
    again({ terrain, aspect, others, lifting, slot, mine }) {
      const start = used && animal !== undefined ? terrain.meetStart?.(animal, aspect, others, slot, mine) : undefined
      if (!start) return undefined
      if (!start.position && lifting) { log('[meet] the cover lifts, and nowhere beside it is clear of everything; staying at the start chosen before'); return undefined }
      if (!start.position) { log('[meet] somebody is there already, and there is no room for one more; starting at the pad'); return null }
      log(`[meet] ${lifting ? 'the cover lifts' : 'somebody is there already'}; starting at ${start.position.x.toFixed(0)}, ${start.position.z.toFixed(0)}: ${start.note}`)
      return start as MeetStart
    },
  }
}
