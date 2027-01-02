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
 * What the picture shows never sleeps: the terrain makes it outside `during`. Of the trees it shows
 * most, and those it leaves out sleep like the rest.
 *
 * Nobody may fall through what sleeps. The ground itself never does, but dry caves open through it and
 * their floors are the caves' own. The picture has the hill whole there, so until the caves
 * are awake and the vehicle is off their mouths, the hill is whole: each mouth is stopped with it.
 */
import { nearestImage } from '../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import { realHoleState } from '../terrain/caves/realHoles'
import type { TerrainData } from '../terrain/generate'

const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 }
const UP = { x: 0, y: 1, z: 0 }
const DOWN = { x: 0, y: -1, z: 0 }
/** How far off a stopped cave mouth the vehicle must be for it to open, metres: more than a bounce over it. */
const OFF_MOUTH = 2
/** Farther than any scenery is tall, metres. */
const OVERHEAD = 1000

/** True for what a world is made of: it hangs from nothing, or from a plant's hinge. Vehicles, animals and gear do not count. */
const isScenery = (c: RAPIER.Collider): boolean => c.parent() === null || (c.collisionGroups() >>> 16) === GROUP_TERRAIN

export class UnseenSolids {
  /** True while the picture covers the screen. After it, what sleeps is woken by `wake`. */
  hiding = true
  /** What sleeps, and whether its own system has it on. */
  private readonly asleep = new Map<RAPIER.Collider, boolean>()
  /** What stops each cave's mouths, and where its middle is. */
  private readonly stops: { hill: RAPIER.Collider; x: number; z: number; size: number }[] = []
  private plants: ReadonlySet<string> | null = null

  constructor(private readonly world: RAPIER.World) {}

  /** Just before new ground is made: nothing that stands on the old may be met on the new. */
  sleepAll(ground?: ReadonlySet<RAPIER.Collider>): void {
    this.world.colliders.forEach(c => { if (!ground?.has(c)) this.put(c) })
  }

  /** Whatever scenery `make` makes sleeps. Cheap enough for every frame: only what is made meanwhile is looked at. */
  during(make: () => void): void {
    const { world } = this, create = world.createCollider, made: RAPIER.Collider[] = []
    world.createCollider = (...of) => {
      const collider = create.apply(world, of)
      made.push(collider)
      return collider
    }
    try { make() } finally {
      world.createCollider = create
      for (const c of made) if (c.isValid()) this.put(c)
    }
  }

  /** The plants in the picture, as x, z by the world's own list. Null while they are not known: then nobody may be let go. */
  set pictured(places: ArrayLike<number> | null) {
    this.plants = places && new Set(Array.from({ length: places.length / 2 }, (_, i) => `${places[i * 2]},${places[i * 2 + 1]}`))
  }
  get known(): boolean { return this.plants !== null }

  /** A trunk was made, of the tree at (x, z) by the world's own list. */
  readonly trunk = (trunk: RAPIER.Collider, x: number, z: number): void => {
    if (!this.plants?.has(`${x},${z}`)) this.put(trunk)
  }

  /** New ground was made, with its caves' mouths open: stop them with the hill as it is drawn. */
  stopMouths(data: TerrainData): void {
    this.openMouths()
    const { heights, resolution, cell, size } = data
    for (const { insetCells: at } of realHoleState(data)?.skins.values() ?? []) {
      const across = at.cellsX + 1, x = (at.ix0 + at.cellsX / 2) * cell - size / 2, z = (at.iz0 + at.cellsZ / 2) * cell - size / 2
      const points = new Float32Array(across * (at.cellsZ + 1) * 3), faces: number[] = []
      for (let j = 0; j <= at.cellsZ; j++) for (let i = 0; i < across; i++) {
        points.set([(i - at.cellsX / 2) * cell, heights[(at.iz0 + j) * resolution + at.ix0 + i], (j - at.cellsZ / 2) * cell], (j * across + i) * 3)
      }
      // Split as the ground's own cells are (collider.ts).
      at.cells.forEach((own, k) => {
        if (!own) return
        const a = k + Math.floor(k / at.cellsX), d = a + across
        faces.push(a, d, a + 1, a + 1, d, d + 1)
      })
      const hill = RAPIER.ColliderDesc.trimesh(points, Uint32Array.from(faces), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      this.stops.push({ hill: this.world.createCollider(hill.setTranslation(x, 0, z).setFriction(1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))), x, z, size })
    }
  }

  /** Before a physics step: the stopped mouths stand in the wrap image nearest (x, z), as the ground does. */
  follow(px: number, pz: number): void {
    for (const { hill, x, z, size } of this.stops) {
      const to = { x: nearestImage(x, px, size), y: 0, z: nearestImage(z, pz, size) }, is = hill.translation()
      if (Math.abs(is.x - to.x) > 1 || Math.abs(is.z - to.z) > 1) hill.setTranslation(to)
    }
  }

  private openMouths(): void {
    for (const { hill } of this.stops.splice(0)) if (hill.isValid()) this.world.removeCollider(hill, true)
  }

  /**
   * Before a physics step: wake all that `radius` metres round the vehicle at `at` is clear of (all of it
   * without a vehicle). Once nothing is left asleep, the world is `built` and the vehicle is on none of the
   * stopped mouths, they open, all together: a cave with another beside it has both floors by then. True
   * when all of the world is as it should be.
   */
  wake(at: RAPIER.Vector | null, radius: number, built = true): boolean {
    if (this.hiding) return false
    for (const [c, on] of this.asleep) {
      // One no longer valid its system has replaced meanwhile, as all of the old world's are.
      if (c.isValid()) {
        // Some scenery stages disabled hulls over several frames. Keep
        // watching until its builder enables them so an early reveal can't
        // make a new hull solid around a moving car.
        if (!on && !built) continue
        if (on && at && this.holds(c, at, radius)) continue
        delete (c as { setEnabled?: unknown }).setEnabled
        c.setEnabled(on)
      }
      this.asleep.delete(c)
    }
    if (this.asleep.size > 0 || !built || (at && this.stops.some(({ hill }) => this.holds(hill, at, radius + OFF_MOUTH)))) return false
    this.openMouths()
    return true
  }

  /**
   * A room's setting can switch a whole system off or on while it sleeps, the natural arches for one, and
   * the system then switches its solids. What it asks for is kept until they wake: those switched off
   * must not turn solid then, with nothing drawn there, nor those switched on before they are seen.
   */
  private put(c: RAPIER.Collider): void {
    if (!isScenery(c) || this.asleep.has(c)) return
    this.asleep.set(c, c.isEnabled())
    c.setEnabled(false)
    // Over the collider's own method, which it has back when it wakes.
    c.setEnabled = on => { this.asleep.set(c, on) }
  }

  private holds(c: RAPIER.Collider, at: RAPIER.Vector, radius: number): boolean {
    if (c.intersectsShape(new RAPIER.Ball(Math.max(radius, 0.5)), at, UPRIGHT)) return true
    // A rock made of its surface alone has no inside to find: in it, there is some of it overhead and underfoot.
    return c.intersectsRay(new RAPIER.Ray(at, UP), OVERHEAD) && c.intersectsRay(new RAPIER.Ray(at, DOWN), OVERHEAD)
  }
}
