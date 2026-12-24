/**
 * World arch (#993): what is drawn is solid, and what is not drawn is not.
 *
 * A driver let go behind the far view drives over real ground and sees a picture of it. The picture has
 * the ground, the sea, the trees and the space bases. The rocks, caves, arches, reefs and plants of
 * the new world are built meanwhile and are not in it, and the old world's stand until each system
 * has its turn. Met on the way, either would be a wall nobody can see. So from the moment the ground
 * changes they sleep: they are there, and nothing touches them. They wake as the real world
 * fades in, but never on top of the driver: one the vehicle is in stays asleep until it has left it.
 *
 * What the picture shows never sleeps: the terrain makes it outside `during`.
 */
import { GROUP_TERRAIN, RAPIER } from '../../core/physics'

const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 }
const UP = { x: 0, y: 1, z: 0 }
const DOWN = { x: 0, y: -1, z: 0 }
/** Farther than any scenery is tall, metres. */
const OVERHEAD = 1000

/** True for what a world is made of: it hangs from nothing, or from a plant's hinge. Vehicles, animals and gear do not count. */
const isScenery = (c: RAPIER.Collider): boolean => c.parent() === null || (c.collisionGroups() >>> 16) === GROUP_TERRAIN

export class UnseenSolids {
  /** True while the picture covers the screen. After it, what sleeps is woken by `wake`. */
  hiding = true
  private readonly asleep: RAPIER.Collider[] = []

  constructor(private readonly world: RAPIER.World) {}

  /** Just before new ground is made: nothing that stands on the old may be met on the new. */
  sleepAll(): void {
    this.world.colliders.forEach(c => { this.put(c) })
  }

  /** Whatever scenery `make` makes sleeps. */
  during(make: () => void): void {
    const before = new Set<number>()
    this.world.colliders.forEach(c => { before.add(c.handle) })
    make()
    this.world.colliders.forEach(c => { if (!before.has(c.handle)) this.put(c) })
  }

  /**
   * Before a physics step: wake all that `radius` metres round the vehicle at `at` is clear of (all of it
   * without a vehicle). True when nothing is left asleep.
   */
  wake(at: RAPIER.Vector | null, radius: number): boolean {
    if (this.hiding) return false
    let left = 0
    for (const c of this.asleep) {
      // Its system has replaced it meanwhile, as all of the old world's are.
      if (!c.isValid()) continue
      if (at && this.holds(c, at, radius)) this.asleep[left++] = c
      else c.setEnabled(true)
    }
    this.asleep.length = left
    return left === 0
  }

  /** One its own system has switched off is left to that system. */
  private put(c: RAPIER.Collider): void {
    if (!isScenery(c) || !c.isEnabled()) return
    c.setEnabled(false)
    this.asleep.push(c)
  }

  private holds(c: RAPIER.Collider, at: RAPIER.Vector, radius: number): boolean {
    if (c.intersectsShape(new RAPIER.Ball(Math.max(radius, 0.5)), at, UPRIGHT)) return true
    // A rock made of its surface alone has no inside to find: in it, there is some of it overhead and underfoot.
    return c.intersectsRay(new RAPIER.Ray(at, UP), OVERHEAD) && c.intersectsRay(new RAPIER.Ray(at, DOWN), OVERHEAD)
  }
}
