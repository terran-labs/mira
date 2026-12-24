/**
 * A body fetched after its truck set off, on the player's own truck (#1008).
 *
 * It is the one body that mounts in view (Omega.mountsUnseen, #1025), so everything it draws with is
 * built first: a parked twin of the truck wears the body, and play builds the twin's pipelines beside
 * its own frames (core/playPreparation.ts). Trucks of one kind share them, as parked bots' do. The
 * twin stays until the truck has drawn a few frames, since the renderer frees a pipeline with its last
 * user. For a truck whose body replaces its stand-in's parts as it mounts (Omega); one whose body hangs
 * beside the stand-in prepares the body itself (Cyber.buildBeside).
 */
import type { Game } from '../core/Game'
import type { Vehicle } from './Vehicle'

/** Updates after the mount before the twin goes. */
const KEEP_UPDATES = 30

export class LateBody<V extends Vehicle> {
  private twin: V | null = null
  private left = 0
  private readonly stopped = new AbortController()

  constructor(private readonly game: Game, private readonly truck: V, private readonly expose: (twin: V, draw: () => void) => void) {}

  /** Build what the body draws with. True when it can be mounted: built, or there is no running game to build for. */
  async build(make: () => V): Promise<boolean> {
    const { game, truck, stopped } = this
    if (typeof (game as Partial<Game>).prepareInPlay !== 'function') return true
    const twin = this.twin = make()
    twin.setParked(true)
    twin.setColors(truck.colors.body, truck.colors.accent, truck.colors.trim)
    if (!await twin.waitForCoveredBody() || stopped.signal.aborted) { this.dropTwin(); return false }
    // One update settles the look it would be drawn with, as the covered warm-up does (PlayerVehicleWarm.ts).
    game.scene.add(twin.object)
    try { twin.update(0, 1) } finally { twin.object.removeFromParent() }
    const built = await game.prepareInPlay(twin.object, draw => this.expose(twin, draw), stopped.signal)
    if (!built) this.dropTwin()
    return built
  }

  /** The body is on the truck. */
  mounted(): void { this.left = KEEP_UPDATES }

  /** Once per update of the truck. */
  update(): void { if (this.left > 0 && --this.left === 0) this.dropTwin() }

  dispose(): void { this.stopped.abort(); this.dropTwin() }

  private dropTwin(): void { this.twin?.dispose(); this.twin = null }
}
