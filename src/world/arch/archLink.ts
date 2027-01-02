/**
 * World arch (#993): `?arch=1`, a link that opens its world with the arch standing.
 *
 * It turns the `world.arch` setting on for a visit that opens a room of its own: a link that names
 * its world by a seed, or names a room. It is on before the first ground is built, so the ring is
 * part of that ground and nothing is rebuilt for it later. The room then holds the setting like any
 * other, for everyone who joins.
 *
 * A planet's shared world is the same for everyone who picks that planet, and a room that is already
 * open keeps the world it has. There the link changes nothing, and says so once in the console.
 * A reload puts back the world the tab was in, with the arch as its host left it.
 *
 * Read once at start. Absent, nothing here does anything.
 */
import { params, worldSeed } from '../../../shared/params'
import { joinRoom, namesItsOwnWorld } from '../../core/publicWorlds'
import { isDefaultRoom, roomFromQuery } from '../../core/roomAddress'
import { worldArch } from './params'

export class ArchLink {
  /** This link turned the setting on. */
  private raised = false
  /** What an early tap set, until the entry itself: a guess, and nobody's choice. */
  private guess: boolean | null = null
  /** Turned off by hand in the lobby. A planet picked there puts the setting back to its default too, and that is no such choice. */
  private refused = false
  private unsubscribe?: () => void

  constructor(private asked: boolean, private readonly say: (line: string) => void = line => console.info(line)) {}

  private finish(): void {
    this.asked = false
    this.unsubscribe?.()
    this.unsubscribe = undefined
  }

  /** The start world is chosen and its ground is not built yet. `resumed`: a reload brought its own world back. */
  start(query: URLSearchParams, recipe: string, resumed: boolean): void {
    if (resumed) this.finish()
    if (!this.asked) return
    this.unsubscribe?.()
    this.unsubscribe = params.onChange((id, value, source) => { if (id === worldArch.def.id && source === 'local') this.refused = value === false })
    const room = roomFromQuery(query)
    // The same question `join` in main.ts asks: a seed with no room opens a private room of that world.
    if (joinRoom(room, recipe).recipe === null || (isDefaultRoom(room) && namesItsOwnWorld(query, worldSeed.value))) this.raise()
  }

  /**
   * Somebody asked to enter while the first world is still going up, and that world is now made the one
   * they asked for (firstWorld.ts). The arch is set as `join` will set it at the entry, or the world would
   * be built once without it and once with it. Asked again for every tap, each time from the settings the
   * page opened with, so it decides nothing for good.
   */
  choose(own: boolean, fromSave = false): void {
    this.guess = null
    // A saved world already supplied its setting. Another tap can still choose a fresh planet.
    if (fromSave || !this.asked || own === this.raised || worldArch.value === own) return
    this.guess = own
    params.set(worldArch.def.id, own, 'preset')
  }

  /** The room to join is settled, and its hello not sent. `own`: it is not a planet's shared world. */
  join(own: boolean, fromSave = false): void {
    if (fromSave) this.finish()
    if (!this.asked) return
    if (own) {
      if (this.refused) this.finish()
      else if (!worldArch.value) this.raise()
      return
    }
    // The player chose a shared world in the lobby after all. It must not be opened with an arch for everyone.
    if ((this.raised || this.guess) && worldArch.value) params.set(worldArch.def.id, false, 'preset')
    this.nothing('a planet\'s shared world is the same for everyone. Add a seed or a room name to the link to open one of your own.')
  }

  /**
   * The room has answered and its world is in force. Whether the arch stands in it is all that is asked: who
   * runs the room is not known yet in this step, and somebody who finds the arch there has what they came for.
   */
  welcome(): void {
    if (!this.asked) return
    if (!worldArch.value) this.nothing('this room was already open and keeps the world it has.')
    this.finish()
  }

  private raise(): void {
    this.raised = true
    params.set(worldArch.def.id, true, 'preset')
  }

  private nothing(why: string): void {
    this.finish()
    this.say(`Mira: ?arch=1 did nothing: ${why}`)
  }
}
