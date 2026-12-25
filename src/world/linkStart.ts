/**
 * What a link asks of the first start of a visit (#1065): `?meet=<animal>` to start beside an
 * animal, `?start=X,Z,HEADING` to start at a place, and `&time=HH` for the light.
 *
 * The link is read once, when the page starts. Without either switch nothing here does anything.
 * With one, three things hold, and `tests/world/meet-1065.test.ts` holds them:
 *
 * - The first start of a visit that opens the link is the link's. A page that was reloaded is the
 *   same visit: it resumes where the player had driven to, as every reload does, and the link's
 *   start is used only when there is no such place to resume (`orSaved`, asked on both arrival
 *   paths in main.ts).
 * - The start is asked for once (`take`). After it the game moves nobody: a rebuild, another
 *   world or a later arrival behaves as it always has.
 * - Both switches in one link: the animal wins, and the console says so.
 *
 * The light. The sun on this round planet is local: at the planet's noon one side of the world is
 * dark, and the first goat link opened at dusk. So the visitor who opens the room has the hour set
 * to mid morning by the sun WHERE THE ANIMAL OR THE PLACE IS. `&time=HH` asks for another hour,
 * also by the sun at that place and not the planet's own. Somebody joining a room that already
 * runs changes nothing: the hour is the room's.
 */
import { wrapDistance } from '../../shared/wrap'
import { MEET_ANIMALS, MEET_PLACES, meetAfloat, meetAnimal, startAsked, type StartAsk } from './creatures/meet'
import { currentHour, dayNow } from './sky/dayCycle'
import { hourWhere } from './sky/hourWhere'
import { wrapHour } from './sky/skyMath'
import type { MeetPose, SpawnPoint, Terrain } from './Terrain'

/** The hour by the sun, at the place, that a link's visit opens at when it names none. */
export const LINK_HOUR = 10

/** `&time=HH` as a link gives it: an hour by the sun at the place, 0 to 24. Undefined when absent or not an hour. */
export function linkHour(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === '') return undefined
  const hour = Number(raw)
  return Number.isFinite(hour) && hour >= 0 && hour <= 24 ? hour : undefined
}

/**
 * The planet's hour (`sun.timeOfDay`, set at room time `now`) that makes it `wanted` o'clock by
 * the sun at x on a world `size` metres round. The same arithmetic as `hourWhere`, turned about.
 */
export function planetHourFor(x: number, size: number, wanted: number, now: number = dayNow()): number {
  return wrapHour(currentHour(now) + wanted - hourWhere(x, size, now))
}

/** An hour as a clock shows it: 9.5 is 09:30. */
export function clockOf(hour: number): string {
  const minutes = Math.round(wrapHour(hour) * 60) % 1440
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** What the start asks of the game at the moment of the first arrival. */
export interface LinkWorld {
  terrain: Pick<Terrain, 'meetStart' | 'startAt' | 'wrapSize' | 'size'>
  /** The vehicle's kind: a hovercraft and a jet float. */
  kind: string
  /** This visitor opened the room, or plays alone, and may set its hour. */
  opens: boolean
  /** Set the planet's hour, as the sky card's slider does. */
  setHour(planetHour: number): void
  /** The screen's width over its height: an animal is put where this screen shows it left of the vehicle. */
  aspect?: number
}

/** A start a link names, and the line the chase camera is given there when that is not the vehicle's heading. */
export type LinkPoint = SpawnPoint & {
  look?: number; tip?: number; arm?: number
  /** A small animal's portrait: the lens that stands beside it, where the animal was planned to be, and which of its kind it is. */
  pose?: MeetPose; animal?: { x: number; y: number; z: number }; subject?: { name: string; nth: number }
}

export interface LinkStart {
  /** The link names a start of its own. */
  readonly asks: boolean
  /** The link names an animal of the water: a link that names no vehicle is given one that floats. */
  readonly afloat: boolean
  /**
   * Whether the place this tab saved is restored at an arrival. `saved` does the restoring. On a
   * page that opened a link that names a start it is not even asked; on one that was reloaded it
   * is, and once it has restored, the link's start is spent.
   */
  orSaved(saved: () => boolean): boolean
  /** The link's start, at the first arrival. Undefined then when the pad is to be used, and always afterwards. */
  take(world: LinkWorld): LinkPoint | undefined
}

/** Read the link once. `reloaded`: this page is a reload, and not a visit that has just opened the link. `log` is the console. */
export function readLinkStart(query: URLSearchParams, log: (line: string) => void = line => console.info(line), reloaded = false): LinkStart {
  const meetRaw = query.get('meet'), startRaw = query.get('start')
  const animal = meetAnimal(meetRaw), place = startAsked(startRaw)
  if (meetRaw && !animal) log(`[meet] "${meetRaw}" is not an animal this link knows (${[...MEET_ANIMALS, ...MEET_PLACES].join(', ')}); starting at the pad`)
  if (startRaw && !place) log(`[start] "${startRaw}" is not a place: it wants X,Z or X,Z,HEADING in metres and compass degrees; starting at the pad`)
  const hour = linkHour(query.get('time')) ?? LINK_HOUR
  const asks = animal !== undefined || place !== undefined
  let taken = false, restored = false

  const meet = (name: string, world: LinkWorld): LinkPoint | undefined => {
    const { terrain, kind, aspect } = world, floats = kind === 'hovercraft' || kind === 'jet'
    let start = terrain.meetStart?.(name, floats, aspect)
    if (!start) {
      log(`[meet] no ${name} lives in this world; starting at the pad`)
      return undefined
    }
    // Many animals keep the hours of the sun over their home, so the one asked for may be
    // elsewhere at the new hour: it is asked again, and a second round settles what the first left.
    let light = '; the hour is left alone, this room was already running'
    if (world.opens) {
      for (let round = 0; round < 2; round++) {
        world.setHour(planetHourFor(start.animal.x, terrain.wrapSize ?? terrain.size, hour))
        start = terrain.meetStart?.(name, floats, aspect) ?? start
      }
      light = `; it is ${clockOf(hour)} by the sun there`
    }
    const a = start.animal, where = `${name} at ${a.x.toFixed(0)}, ${a.z.toFixed(0)}, ${a.y.toFixed(0)} m up`
    if (!('position' in start)) {
      log(`[meet] ${where}; nowhere within reach of it that a ${kind} can start (${start.refused}); starting at the pad${light}`)
      return undefined
    }
    const p = start.position
    const off = wrapDistance(a.x, a.z, p.x, p.z, terrain.wrapSize ?? 0)
    const above = p.y - a.y > 3 ? `, ${(p.y - a.y).toFixed(0)} m above it` : ''
    log(`[meet] ${where}; starting ${off.toFixed(0)} m from it at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}${above}${start.note ? ` (${start.note})` : ''}${light}`)
    return start
  }

  const at = (asked: StartAsk, world: LinkWorld): SpawnPoint | undefined => {
    const { terrain, kind } = world
    const start = terrain.startAt?.(asked, kind === 'hovercraft' || kind === 'jet')
    if (!start) {
      log(`[start] nowhere within reach of ${asked.x}, ${asked.z} that a ${kind} can start; starting at the pad`)
      return undefined
    }
    let light = '; the hour is left alone, this room was already running'
    if (world.opens) {
      world.setHour(planetHourFor(start.position.x, terrain.wrapSize ?? terrain.size, hour))
      light = `; it is ${clockOf(hour)} by the sun there`
    }
    const p = start.position
    const moved = start.moved > 0 ? `, ${start.moved.toFixed(0)} m from the asked place, which was refused for ${start.why ?? 'its footing'}` : ''
    log(`[start] starting at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}, facing ${asked.degrees ?? 0} degrees${moved}${light}`)
    return start
  }

  return {
    asks,
    afloat: animal !== undefined && meetAfloat(animal),
    orSaved: saved => {
      // Restored already, the later of the two arrival paths asks again and is told the same.
      if (asks && !restored && (taken || !reloaded)) return false
      const back = saved()
      // Spent: a later arrival of this visit never takes the player from where they are to the link's start.
      if (back) restored = taken = true
      return back
    },
    take(world) {
      if (taken) return undefined
      taken = true
      if (animal !== undefined) {
        if (place) log(`[start] the link names ?meet=${animal} too, and the animal wins: ?start= is not used`)
        return meet(animal, world)
      }
      return place ? at(place, world) : undefined
    },
  }
}
