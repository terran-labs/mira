/**
 * The world a plain first visit opens with (#866).
 *
 * With no link and no session a tab draws a random seed (startWorld.ts), but Play and a tap on the
 * planet in front both enter that planet's public room, which uses its lobby preview
 * (publicWorlds.ts). So the public world is the one to build: the draw would be built and never
 * entered. The draw is kept for every other entry: a room of the player's own, or another planet.
 *
 * There is one rule and no list of settings. The two worlds are kept whole, and a move from one to
 * the other changes only the settings in which they differ and which still have the value of the
 * side being left. What the player changed stays as they left it.
 */
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { createdPublicRoom } from '../../shared/publicRooms'
import { applyPlanet, currentPlanet } from '../world/planets'
import { joinRoom, publicRoomFor, type PublicPreviews } from './publicWorlds'

type World = ReturnType<typeof params.snapshot>

/** Every world setting now. `sun.dayEpoch` is a moment on the clock, not part of the world. */
function worldNow(): World {
  const { 'sun.dayEpoch': _, ...world } = params.snapshot('world')
  return world
}

export class FirstVisit {
  private readonly planet = currentPlanet().id
  private readonly own = worldNow()
  private readonly shared: World
  /** The draw was another world, so entering the public one resets every setting. */
  private readonly drawn: boolean
  /** The side the room field stands for. */
  private side: World

  constructor(private readonly previews: PublicPreviews) {
    const { seed, nameSeed } = previews.get(publicRoomFor(this.planet))
    this.drawn = worldSeed.value !== seed || worldNameSeed.value !== nameSeed
    if (this.drawn) applyPlanet(this.planet, seed, { nameSeed, source: 'preset', resetWorld: true })
    this.side = this.shared = worldNow()
  }

  /** The room field changed: the public room has the public world, any other room the draw. */
  nameRoom(asked: string): void {
    // A tap on another planet is waiting: its entry reads the room itself.
    if (currentPlanet().id !== this.planet) return
    const to = this.sideOf(asked)
    this.move(this.side, to)
    this.side = to
  }

  /** Entering that room. A public room starts from its preview, whatever was tried in the lobby. */
  enter(asked: string): void {
    // Another card already applied its own identity. Even equal name seeds belong to different planets.
    if (currentPlanet().id !== this.planet) return
    const to = this.sideOf(asked)
    // The directory can replace the lobby draw while the world is being made. Restoring
    // the old seed even briefly would queue a second terrain build at the end of the dive.
    if (to === this.shared) {
      const { seed, nameSeed } = this.previews.get(joinRoom(asked, this.planet).room)
      if (seed !== to['world.seed'] || nameSeed !== to['world.nameSeed']) {
        applyPlanet(this.planet, seed, { nameSeed, source: 'preset', resetWorld: true })
        return
      }
    }
    this.move(this.side, to)
    if (to === this.shared && this.drawn) params.applySnapshot(to, 'preset')
  }

  private sideOf(asked: string): World {
    const { room, recipe } = joinRoom(asked, currentPlanet().id)
    if (!recipe || createdPublicRoom(room)) return this.own
    return recipe === this.planet && currentPlanet().id === this.planet ? this.shared : this.own
  }

  private move(from: World, to: World): void {
    const next: World = {}
    for (const id in to) if (from[id] !== to[id] && params.get(id)?.value === from[id]) next[id] = to[id]
    params.applySnapshot(next, 'preset')
  }
}
