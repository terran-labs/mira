/**
 * What wheels and hulls stand on in one cave (#1130), at full detail or coarse: its collider, cut into tiles.
 *
 * Rapier builds a triangle mesh in one call, 49 ms for the largest cave, so the cave is cut into tiles
 * of about a millisecond each and a few are made a frame. They are made switched off, and `show` switches
 * all of them on at once: half a cave is never solid, nor a cave twice.
 *
 * A tile has the triangles whose middle is over it, and none is in two. Neighbours meet on the same
 * corners, so a wheel finds the same ground either side of a joint, and a hull slides over one as it does
 * over an edge inside a tile (tests/world/cave-surface-1130.test.ts).
 */
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'

/** Width (m) of a tile. */
export const SURFACE_TILE = 16
/** And of the coarse surface, which has a quarter of the triangles. */
export const COARSE_TILE = 32
/** Tiles made in one turn. */
export const TILES_PER_TURN = 2
/** Triangles sorted between two looks at the clock. */
const SORT_TURN = 4096

export interface SurfaceMesh { vertices: Float32Array; indices: Uint32Array }

/** Cut a mesh into tiles, a piece at a time. */
export function* cutSurfaceSteps(mesh: SurfaceMesh, size = SURFACE_TILE): Generator<undefined, SurfaceMesh[]> {
  const { vertices, indices } = mesh, count = indices.length / 3
  const tiles = new Map<number, number[]>()
  for (let t = 0; t < count; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3
    const ix = Math.floor((vertices[a] + vertices[b] + vertices[c]) / (3 * size))
    const iz = Math.floor((vertices[a + 2] + vertices[b + 2] + vertices[c + 2]) / (3 * size))
    const key = (iz + 32768) * 65536 + ix + 32768
    const tile = tiles.get(key)
    if (tile) tile.push(t); else tiles.set(key, [t])
    if (t % SORT_TURN === SORT_TURN - 1) yield
  }
  // Each tile's own corners. `at` holds a corner's place in the tile `of` says it was last put in.
  const at = new Uint32Array(vertices.length / 3), of = new Int32Array(vertices.length / 3).fill(-1)
  const out: SurfaceMesh[] = []
  let sorted = 0
  for (const tile of tiles.values()) {
    const own = new Uint32Array(tile.length * 3), corners: number[] = []
    for (let k = 0; k < own.length; k++) {
      const i = indices[tile[(k / 3) | 0] * 3 + k % 3]
      if (of[i] !== out.length) { of[i] = out.length; at[i] = corners.length / 3; corners.push(vertices[i * 3], vertices[i * 3 + 1], vertices[i * 3 + 2]) }
      own[k] = at[i]
    }
    out.push({ vertices: new Float32Array(corners), indices: own })
    if ((sorted += tile.length) >= SORT_TURN) { sorted = 0; yield }
  }
  return out
}

export class CaveSurface {
  private cutting: Generator<undefined, SurfaceMesh[]> | null
  /** Tiles still to make. */
  private left: SurfaceMesh[] = []
  private readonly colliders: RAPIER.Collider[] = []
  private shown = false

  constructor(private readonly world: RAPIER.World, mesh: SurfaceMesh, private x: number, private z: number, size = SURFACE_TILE) {
    this.cutting = cutSurfaceSteps(mesh, size)
  }

  /** True while it can be driven on. */
  get solid(): boolean { return this.shown }
  /** True once every tile is made. */
  get whole(): boolean { return !this.cutting && this.left.length === 0 }
  /** Colliders made so far, on or off. */
  get made(): number { return this.colliders.length }

  /** Go on for one turn: sort for about `budgetMs`, or make the next few tiles. True once all are made. */
  step(budgetMs: number): boolean {
    const until = performance.now() + budgetMs
    if (this.cutting) {
      do {
        const turn = this.cutting.next()
        if (turn.done) { this.left = turn.value; this.cutting = null }
      } while (this.cutting && performance.now() < until)
      return false
    }
    // Rapier builds a tile atomically. A dense first tile can spend the whole turn.
    for (let n = 0; n < TILES_PER_TURN && this.left.length; n++) {
      this.make(this.left.pop()!)
      if (performance.now() >= until) break
    }
    return this.whole
  }

  private make(tile: SurfaceMesh): void {
    this.colliders.push(this.world.createCollider(
      RAPIER.ColliderDesc.trimesh(tile.vertices, tile.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(1).setTranslation(this.x, 0, this.z).setEnabled(false)))
  }

  /** Switch the whole surface on at (x, z), making whatever is still to make. */
  show(x: number, z: number): void {
    while (!this.step(Infinity));
    this.place(x, z)
    this.shown = true
    for (const c of this.colliders) c.setEnabled(true)
  }

  /** Move it to another image of the cave: the world wraps. */
  place(x: number, z: number): void {
    if (x === this.x && z === this.z) return
    this.x = x; this.z = z
    for (const c of this.colliders) c.setTranslation({ x, y: 0, z })
  }

  remove(): void {
    for (const c of this.colliders) if (c.isValid()) this.world.removeCollider(c, true)
    this.colliders.length = this.left.length = 0
    this.cutting = null
    this.shown = false
  }
}
