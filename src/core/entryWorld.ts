/**
 * Which room an entry from the lobby goes to, and the world it starts from there. Asked once at the
 * entry itself and, when the player taps before the first world is ready, once before (#866), so
 * the world built is the world entered.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { createdPublicRoom } from '../../shared/publicRooms'
import { parallelRoomName } from '../net/parallel'
import { applyPlanet, currentPlanet } from '../world/planets'
import type { FirstVisit } from './firstVisit'
import { joinRoom, namesItsOwnWorld, publicRoomFor, type PublicPreviews } from './publicWorlds'
import { isDefaultRoom, roomFromQuery } from './roomAddress'

interface EntryPage {
  query: URLSearchParams
  /** This tab resumes a session. */
  saved: boolean
  freshAlpineSelection: boolean
  /** The lobby: its room field, and whether a saved world is being entered. */
  shell: { readonly room: string; readonly enteringSavedWorld: boolean }
  previews: PublicPreviews
  firstVisit?: FirstVisit
}

/** An invite, a world code and a saved game each have their own destination.
 * Public invites name only the planet. A vehicle reload from the lobby adds autoplay. */
export function freshLanding(query: URLSearchParams, saved: boolean): boolean {
  return !saved && !query.has('room') && !query.has('world') && !query.has('forge')
    && !(query.has('planet') && !query.has('seed') && !query.has('autoplay'))
}

export class EntryWorld {
  /** Until the first entry, on a plain first visit. */
  firstVisit?: FirstVisit

  constructor(private readonly page: EntryPage) { this.firstVisit = page.firstVisit }

  /** Ordinary lobby entries include named rooms and occupied public rooms. */
  freshLanding(): boolean {
    const { query, saved, shell } = this.page
    return !shell.enteringSavedWorld && freshLanding(query, saved)
  }

  /** The room an entry made now asks for. */
  room(joined = false): { asked: string; newParallelAlpine: boolean } {
    const { query, saved, freshAlpineSelection, shell } = this.page
    let asked = shell.room || roomFromQuery(query)
    // A saved world is the player's own: it opens in a parallel universe of itself (net/parallel.ts),
    // never a planet's public room, whose shared world would replace it.
    if (!joined && isDefaultRoom(asked) && shell.enteringSavedWorld) asked = parallelRoomName()
    // So does a link that names its world by seed with no room (a link shared before planets had
    // public worlds): it still shows the world it names.
    const seeded = !joined && isDefaultRoom(asked) && namesItsOwnWorld(query, worldSeed.value)
    // Adding a parallel room turns a planet selection into a return link. Give it the
    // actual version before a vehicle reload can reopen it, even on the canonical seed.
    const newParallelAlpine = !joined && !saved && isDefaultRoom(asked) && !query.has('room') && !query.has('world')
      && currentPlanet().id === 'alpine'
      && ((seeded && freshAlpineSelection)
        || (!query.has('planet') && !query.has('seed') && worldSeed.value !== this.page.previews.get(publicRoomFor('alpine')).seed))
      && params.get('terrain.alpineRelief')?.value === ALPINE_SIERRA_SETTINGS['terrain.alpineRelief']
    if (seeded || newParallelAlpine) asked = parallelRoomName()
    return { asked, newParallelAlpine }
  }

  /**
   * Set the world an entry into that room starts from: a planet's public room is its lobby preview
   * (publicWorlds.ts); any other keeps the settings in hand. Done again, it changes nothing.
   */
  settle(asked: string, timeOfDay?: number): { target: ReturnType<typeof joinRoom>; appliedPreset: boolean } {
    const { query, shell } = this.page
    if (!shell.enteringSavedWorld) this.firstVisit?.enter(asked)
    const target = joinRoom(asked, currentPlanet().id)
    let appliedPreset = false
    if (target.recipe && !createdPublicRoom(target.room)) {
      const { seed, nameSeed } = this.page.previews.get(target.room)
      if (currentPlanet().id !== target.recipe || worldSeed.value !== seed || worldNameSeed.value !== nameSeed) {
        applyPlanet(target.recipe, seed, {
          nameSeed, source: 'preset',
          resetWorld: !query.has('world'),
          ...(timeOfDay !== undefined ? { timeOfDay } : {}),
        })
        appliedPreset = true
      }
    }
    return { target, appliedPreset }
  }
}
