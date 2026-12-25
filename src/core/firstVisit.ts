/**
 * The world a plain first visit opens with (#866).
 *
 * With no link and no session a tab draws a random seed (startWorld.ts), but Play and a tap on the
 * planet in front both enter that planet's public room, which is always its canonical world
 * (publicWorlds.ts). So the public world is the one to build: the draw would be built and never
 * entered. The draw is kept for a room of the player's own, named in the lobby before entering.
 */
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { applyPlanet, currentPlanet } from '../world/planets'
import { canonicalNameSeed, canonicalSeed, joinRoom } from './publicWorlds'

const basesIn = (ownRoom: boolean) => ownRoom ? worldSpaceBases.def.default : 2

export class FirstVisit {
  private readonly planet = currentPlanet().id
  private readonly draw = { seed: worldSeed.value, nameSeed: worldNameSeed.value }
  /** Every world setting of the public world, as entering its room sets them. */
  private readonly publicWorld: ReturnType<typeof params.snapshot>
  private readonly bases: boolean
  private own = false

  constructor(query: URLSearchParams) {
    applyPlanet(this.planet, canonicalSeed(this.planet), { nameSeed: canonicalNameSeed(this.planet), source: 'preset', resetWorld: true })
    this.bases = !query.has('world.spaceBases')
    if (this.bases) params.set(worldSpaceBases.def.id, 2, 'preset')
    this.publicWorld = params.snapshot('world')
    // A moment on the clock, not part of the world.
    delete this.publicWorld['sun.dayEpoch']
  }

  /**
   * The room field changed: a planet's public room has its public world, any other room the draw,
   * or the world the player picked. Space bases come with the public worlds only.
   */
  nameRoom(asked: string): void {
    const own = !joinRoom(asked, this.planet).recipe
    if (own === this.own) return
    const unchosen = this.unchosen(), bases = this.bases && worldSpaceBases.value === basesIn(this.own)
    this.own = own
    params.applySnapshot({
      ...(unchosen ? {
        [worldSeed.def.id]: own ? this.draw.seed : canonicalSeed(this.planet),
        [worldNameSeed.def.id]: own ? this.draw.nameSeed : canonicalNameSeed(this.planet),
      } : {}),
      ...(bases ? { [worldSpaceBases.def.id]: basesIn(own) } : {}),
    }, 'preset')
  }

  /** Entering: a public room starts from its canonical world, whatever was tried in the lobby. */
  enter(asked: string): void {
    this.nameRoom(asked)
    if (!this.own && this.unchosen()) params.applySnapshot(this.publicWorld, 'preset')
  }

  /** The player has not picked another world since the page opened. */
  private unchosen(): boolean {
    return currentPlanet().id === this.planet && worldSeed.value === (this.own ? this.draw.seed : canonicalSeed(this.planet))
  }
}
