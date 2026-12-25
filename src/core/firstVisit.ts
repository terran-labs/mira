/**
 * The world a plain first visit opens with (#866).
 *
 * With no link and no session a tab draws a random seed (startWorld.ts), but Play and a tap on the
 * planet in front both enter that planet's public room, which is always its canonical world
 * (publicWorlds.ts). So the public world is the one to build: the draw would be built and never
 * entered. The draw is kept for every other entry: a room of the player's own, or another planet.
 *
 * There is one rule and no list of settings. The two worlds are kept whole, and a move from one to
 * the other changes only the settings in which they differ and which still have the value of the
 * side being left. What the player changed stays as they left it.
 */
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { createdPublicRoom } from '../../shared/publicRooms'
import { applyPlanet, currentPlanet } from '../world/planets'
import { canonicalNameSeed, canonicalSeed, joinRoom } from './publicWorlds'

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
  /** What another planet's public room starts from: the draw's settings, with the bases of every public world. */
  private readonly elsewhere: World
  /** The draw was another world, so entering the public one resets every setting. */
  private readonly drawn: boolean
  /** The side the room field stands for. */
  private side: World

  constructor(query: URLSearchParams) {
    const seed = canonicalSeed(this.planet), nameSeed = canonicalNameSeed(this.planet)
    this.drawn = worldSeed.value !== seed || worldNameSeed.value !== nameSeed
    if (this.drawn) applyPlanet(this.planet, seed, { nameSeed, source: 'preset', resetWorld: true })
    if (!query.has('world.spaceBases')) params.set(worldSpaceBases.def.id, 2, 'preset')
    this.side = this.shared = worldNow()
    this.elsewhere = { ...this.own, [worldSpaceBases.def.id]: this.shared[worldSpaceBases.def.id] }
  }

  /** The room field changed: the public room has the public world, any other room the draw. */
  nameRoom(asked: string): void {
    // A tap on another planet is waiting: its entry reads the room itself.
    if (currentPlanet().id !== this.planet) return
    const to = this.sideOf(asked)
    this.move(this.side, to)
    this.side = to
  }

  /** Entering that room. A public room starts from its canonical world, whatever was tried in the lobby. */
  enter(asked: string): void {
    const to = this.sideOf(asked)
    this.move(this.side, to)
    if (to === this.shared && this.drawn) params.applySnapshot(to, 'preset')
  }

  private sideOf(asked: string): World {
    const { room, recipe } = joinRoom(asked, currentPlanet().id)
    if (!recipe || createdPublicRoom(room)) return this.own
    return recipe === this.planet && currentPlanet().id === this.planet ? this.shared : this.elsewhere
  }

  private move(from: World, to: World): void {
    const next: World = {}
    for (const id in to) if (from[id] !== to[id] && params.get(id)?.value === from[id]) next[id] = to[id]
    params.applySnapshot(next, 'preset')
  }
}
