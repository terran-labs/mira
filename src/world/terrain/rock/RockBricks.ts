/**
 * Draws a world's rock bricks and gives them colliders (#762, stage S3b).
 *
 * A world's bricks (brickLayout.ts) are laid out once per terrain, while the world is built under
 * the entry cover. Each brick is meshed one 32 m cube at a time (brickField.ts) at one of three
 * discrete levels, 1, 2 or 4 m, chosen per cube by distance under the quality level's hard triangle
 * budget (brickBudget.ts, brickParams.ts). Nothing is thinned: a cube changes level by swapping to
 * another mesh.
 *
 * Building:
 *  - Under cover (`rebuild`), every cube the budget draws from where the player starts is built,
 *    at its level within PREPARE_REACH and at 4 m beyond, and every collider round the start. The
 *    first frame shows the walls whole and the player can touch them.
 *  - In play, refinements and newly reached cubes are meshed in a worker (../terrainWorker.ts),
 *    at most IN_FLIGHT at a time. A cube keeps drawing its old level until the new one arrives, so
 *    nothing opens up while it waits. Only geometry is made in play: the one material is the
 *    world's cave rock, compiled under cover (`precompileMeshes`).
 *
 * Collision is the same on every client, whatever its quality level: colliders are always built
 * from the 2 m mesh, for cubes near any vehicle (the player's or a mover's), at most COLLIDER_CAP
 * at once, nearest first. The rock stands proud of the height grid (brickField.ts), so the grid is
 * never changed and `heightAt` is the floor it always was.
 *
 * Material: the clipmap's own ground graph fed by brick meshes (brickLook.ts), so granite, snow,
 * baked cavity light, fog and lighting come from the same functions as on the slope beside it.
 * Without a clipmap, the terrain's mesh material. (The cave rock at skin 1 was tried first: its
 * reduced ground colour drew Sierra granite blue-grey with horizontal strata.)
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import { ROAD_DIST_CAP } from '../generate'
import type { HeightSampler } from '../sampler'
import { type BrickCubeCost, type BrickLevelBudget, assignBrickDetail, currentBrickBudget } from './brickBudget'
import { type BrickMesh, BrickPatchField, type BrickVoxel, brickSlabs, buildBrick } from './brickField'
import { BRICK_SIZE, type BrickPatch, type BrickPlacement, brickPatch, layoutBricks } from './brickLayout'
import { rockBricksOn } from './brickParams'
import type { RockBrickReply, RockBrickRequest } from './brickWorker'

/** Every client collides with the 2 m rock. */
export const COLLIDER_VOXEL: BrickVoxel = 2
/** A cube gets a collider while a vehicle is within this many metres of its column, horizontally. */
const COLLIDER_REACH = 40
/** ...and drops it beyond this. */
const COLLIDER_DROP = 64
/** Most colliders at once (about 1,000 triangles each). */
export const COLLIDER_CAP = 40
/** Cubes this near the start are built at their drawn level under cover; the rest at 4 m. */
const PREPARE_REACH = 90
/** The camera moves this far before detail is handed out again (metres). */
const REASSIGN_STEP = 6
/** Worker requests outstanding at once. */
const IN_FLIGHT = 2
/** A cube's 4 m triangles before any of its meshes is known. */
const FAR_GUESS = 220

interface Brick {
  placement: BrickPlacement
  patch: BrickPatch
  field: BrickPatchField | null
}

interface Cube {
  brick: number
  slab: number
  /** Triangles at 4 m (estimated from whichever level was built last). */
  far: number
  /** The surface does not cross this cube: nothing to draw or collide with. */
  empty: boolean
  levels: Map<BrickVoxel, THREE.Mesh>
  want: BrickVoxel | 0
  pending: Set<BrickVoxel>
  /** The 2 m mesh, kept while the cube has or wants a collider. */
  collision: BrickMesh | null
  collider: RAPIER.Collider | null
  needsCollider: boolean
  /** The tile image the meshes are drawn at and the one the collider is at. */
  imgX: number
  imgZ: number
  colX: number
  colZ: number
  distance: number
}

export interface RockBrickStats {
  bricks: number
  cubes: number
  /** Cubes drawn at 1, 2 and 4 m, and their triangles. */
  drawn: Record<BrickVoxel, number>
  triangles: number
  colliders: number
  colliderTriangles: number
  /** Meshes built, with total and slowest build time per level (ms). */
  builds: Record<BrickVoxel, { count: number; ms: number; slowest: number; mostTriangles: number }>
  /** Milliseconds the layout took and the cover build took. */
  layoutMs: number
  prepareMs: number
  /** Every cube the budget draws shows its wanted level and no build is waiting. */
  settled: boolean
  /** Builds sent to the worker and not yet back; worker failures (each falls back to this thread). */
  pending: number
  workerFailures: number
}

function emptyStats(): RockBrickStats {
  const level = () => ({ count: 0, ms: 0, slowest: 0, mostTriangles: 0 })
  return {
    bricks: 0, cubes: 0, drawn: { 1: 0, 2: 0, 4: 0 }, triangles: 0, colliders: 0, colliderTriangles: 0,
    builds: { 1: level(), 2: level(), 4: level() }, layoutMs: 0, prepareMs: 0, settled: true, pending: 0, workerFailures: 0,
  }
}

/**
 * The attributes the terrain's mesh material reads (mesh.ts chunks, Caverns' hill surface): no
 * volcanic ground, and road distance at its cap, since bricks never stand within reach of a road.
 */
function groundGeometry(name: string, positions: Float32Array, normals: Float32Array, indices: Uint32Array): THREE.BufferGeometry {
  const count = positions.length / 3
  const g = new THREE.BufferGeometry()
  g.name = name
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  g.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(count), 1))
  g.setAttribute('road', new THREE.BufferAttribute(new Float32Array(count).fill(ROAD_DIST_CAP), 1))
  g.setIndex(new THREE.BufferAttribute(indices, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent<RockBrickReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  onmessageerror: ((event: MessageEvent) => void) | null
}
/** A worker build not back in this long is given up on and built on this thread (ms). */
const WORKER_PATIENCE = 4000

export class RockBricks implements System {
  private readonly group = new THREE.Group()
  private bricks: Brick[] = []
  private cubes: Cube[] = []
  private readonly byKey = new Map<string, { cube: Cube; voxel: BrickVoxel; generation: number }>()
  private generation = 0
  private inFlight = 0
  private worker: WorkerLike | null | undefined
  private camX = NaN
  private camZ = NaN
  private lastBudget = ''
  private drawDistance = Infinity
  private dirty = true
  private warm: THREE.Mesh | null = null
  stats: RockBrickStats = emptyStats()

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera | undefined,
    /**
     * The material bricks wear: the clipmap's ground fed by brick meshes (brickLook.ts), or the
     * terrain's mesh material without a clipmap. Shared, not owned; asked again on `refreshMaterial`.
     */
    private readonly materialOf: () => THREE.Material,
    /** Mesh in a worker in play; off in tests, which build on the calling thread. */
    private readonly useWorker: boolean = typeof Worker !== 'undefined',
  ) {
    this.group.name = 'rock-bricks'
    this.group.matrixAutoUpdate = false
    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    if (metres !== this.drawDistance) { this.drawDistance = metres; this.dirty = true }
  }

  /** Every drawn cube's mesh, for diagnostics and the capture tool. */
  meshes(): THREE.Mesh[] {
    const out: THREE.Mesh[] = []
    for (const cube of this.cubes) for (const m of cube.levels.values()) if (m.visible) out.push(m)
    return out
  }

  private budget(): BrickLevelBudget {
    const b = currentBrickBudget()
    if (this.drawDistance < b.farReach) b.farReach = this.drawDistance
    return b
  }

  private clear(): void {
    this.generation++
    this.byKey.clear()
    this.sentAt.clear()
    this.inFlight = 0
    for (const cube of this.cubes) {
      for (const mesh of cube.levels.values()) this.dropMesh(mesh)
      cube.levels.clear()
      if (cube.collider?.isValid()) this.world.removeCollider(cube.collider, true)
    }
    this.cubes = []
    this.bricks = []
    this.stats = emptyStats()
  }

  /** Lay the world's bricks out and build what the start needs. Runs while the world is covered. */
  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    const start = performance.now()
    const layout = layoutBricks(data)
    this.stats.layoutMs = performance.now() - start
    if (!layout.bricks.length) return
    for (const placement of layout.bricks) {
      const patch = brickPatch(data, placement, layout.isChosen)
      const index = this.bricks.length
      this.bricks.push({ placement, patch, field: null })
      const { first, last } = brickSlabs(patch)
      for (let slab = first; slab <= last; slab++) {
        this.cubes.push({
          brick: index, slab, far: FAR_GUESS, empty: false, levels: new Map(), want: 0, pending: new Set(),
          collision: null, collider: null, needsCollider: false,
          imgX: placement.x0, imgZ: placement.z0, colX: placement.x0, colZ: placement.z0, distance: Infinity,
        })
      }
    }
    this.stats.bricks = this.bricks.length
    this.stats.cubes = this.cubes.length
    // Build under cover what the start shows and touches.
    const prepStart = performance.now()
    const at = this.camera?.position ?? new THREE.Vector3(data.layout.spawns[0]?.x ?? 0, 0, data.layout.spawns[0]?.z ?? 0)
    this.assign(at.x, at.y, at.z, true)
    for (const cube of this.cubes) {
      if (!cube.want) continue
      const level: BrickVoxel = cube.distance <= PREPARE_REACH ? cube.want : 4
      this.install(cube, level, this.buildNow(cube, level))
    }
    this.assign(at.x, at.y, at.z, true)
    this.syncColliders(at.x, at.z, undefined, true)
    this.stats.prepareMs = performance.now() - prepStart
    markStaticCurveTree(this.group)
  }

  private fieldOf(brick: Brick): BrickPatchField {
    if (!brick.field) brick.field = new BrickPatchField(brick.patch)
    return brick.field
  }

  private buildNow(cube: Cube, voxel: BrickVoxel): BrickMesh {
    const brick = this.bricks[cube.brick]
    return buildBrick(brick.patch, voxel, cube.slab, this.fieldOf(brick))
  }

  private record(mesh: BrickMesh): void {
    const s = this.stats.builds[mesh.stats.voxel]
    s.count++
    s.ms += mesh.stats.ms
    if (mesh.stats.ms > s.slowest) s.slowest = mesh.stats.ms
    if (mesh.stats.triangles > s.mostTriangles) s.mostTriangles = mesh.stats.triangles
  }

  /** A mesh of `cube` at `voxel` has arrived: draw it if wanted, keep it for collision if needed. */
  private install(cube: Cube, voxel: BrickVoxel, mesh: BrickMesh): void {
    this.record(mesh)
    if (mesh.stats.triangles === 0) {
      cube.empty = true
      cube.want = 0
      this.dirty = true
      this.showLevels(cube)
      return
    }
    cube.far = Math.max(1, Math.round(mesh.stats.triangles / (voxel === 4 ? 1 : voxel === 2 ? 4 : 16)))
    if (voxel === COLLIDER_VOXEL && (cube.needsCollider || cube.collider)) cube.collision = mesh
    // The wanted level, or any level as a stand-in while a cube has nothing drawn yet.
    if ((cube.want === voxel || (cube.want !== 0 && cube.levels.size === 0)) && !cube.levels.has(voxel)) {
      const geometry = groundGeometry(`rock-brick-${voxel}m`, mesh.positions, mesh.normals, mesh.indices)
      const drawn = new THREE.Mesh(geometry, this.materialOf())
      drawn.name = `rock-brick-${voxel}m`
      drawn.castShadow = true
      drawn.receiveShadow = resolvedQualityProfile() !== 'mobile'
      drawn.matrixAutoUpdate = false
      drawn.position.set(cube.imgX, 0, cube.imgZ)
      drawn.updateMatrix()
      drawn.updateMatrixWorld(true)
      this.group.add(drawn)
      cube.levels.set(voxel, drawn)
      markStaticCurveTree(this.group)
      this.showLevels(cube)
    }
    if (cube.needsCollider && cube.collision && !cube.collider) this.addCollider(cube)
  }

  /** Draw the wanted level if built, else keep the nearest built one; drop the rest once it shows. */
  private showLevels(cube: Cube): void {
    const ready = cube.want !== 0 && cube.levels.has(cube.want)
    for (const [voxel, mesh] of cube.levels) {
      if (ready) {
        if (voxel === cube.want) mesh.visible = true
        else { this.dropMesh(mesh); cube.levels.delete(voxel) }
      } else if (cube.want === 0) {
        this.dropMesh(mesh); cube.levels.delete(voxel)
      }
      // Not ready: whatever is built stays as it is until the wanted level arrives.
    }
  }

  private dropMesh(mesh: THREE.Mesh): void {
    this.group.remove(mesh)
    mesh.geometry.dispose()
    retire(mesh)
  }

  /** Hand out detail under the budget from a camera position, and re-seat meshes across the wrap. */
  private assign(x: number, y: number, z: number, force = false): void {
    const budget = this.budget()
    const key = `${budget.triangles}|${budget.finest}|${budget.nearReach}|${budget.middleReach}|${budget.farReach}`
    const dx = x - this.camX, dz = z - this.camZ
    if (!force && !this.dirty && key === this.lastBudget && dx * dx + dz * dz < REASSIGN_STEP * REASSIGN_STEP) return
    this.camX = x; this.camZ = z; this.lastBudget = key; this.dirty = false
    const size = this.sampler.data.size
    const costs: BrickCubeCost[] = new Array(this.cubes.length)
    for (let i = 0; i < this.cubes.length; i++) {
      const cube = this.cubes[i]
      const p = this.bricks[cube.brick].placement
      const ix = p.x0 - size * Math.round((p.x0 + BRICK_SIZE / 2 - x) / size)
      const iz = p.z0 - size * Math.round((p.z0 + BRICK_SIZE / 2 - z) / size)
      if (ix !== cube.imgX || iz !== cube.imgZ) {
        cube.imgX = ix; cube.imgZ = iz
        for (const mesh of cube.levels.values()) { mesh.position.set(ix, 0, iz); mesh.updateMatrix(); mesh.updateMatrixWorld(true) }
      }
      // Distance to the nearest point of the cube.
      const y0 = cube.slab * BRICK_SIZE
      const ex = Math.max(ix - x, 0, x - ix - BRICK_SIZE)
      const ey = Math.max(y0 - y, 0, y - y0 - BRICK_SIZE)
      const ez = Math.max(iz - z, 0, z - iz - BRICK_SIZE)
      cube.distance = Math.sqrt(ex * ex + ey * ey + ez * ez)
      costs[i] = cube.empty ? { distance: Infinity, far: 0 } : { distance: cube.distance, far: cube.far }
    }
    const want = assignBrickDetail(costs, budget)
    for (let i = 0; i < this.cubes.length; i++) {
      const cube = this.cubes[i]
      cube.want = want[i]
      this.showLevels(cube)
    }
    this.countDrawn()
  }

  private countDrawn(): void {
    const drawn: Record<BrickVoxel, number> = { 1: 0, 2: 0, 4: 0 }
    let triangles = 0
    for (const cube of this.cubes) {
      for (const [voxel, mesh] of cube.levels) {
        if (!mesh.visible) continue
        drawn[voxel]++
        triangles += (mesh.geometry.index?.count ?? 0) / 3
      }
    }
    this.stats.drawn = drawn
    this.stats.triangles = triangles
  }

  private readonly sentAt = new Map<string, number>()

  /** Stop using the worker; rebuild what it owed on this thread, a cube a frame. */
  private abandonWorker(): void {
    this.stats.workerFailures++
    this.worker?.terminate()
    this.worker = null
    for (const job of this.byKey.values()) job.cube.pending.delete(job.voxel)
    this.byKey.clear()
    this.sentAt.clear()
    this.inFlight = 0
  }

  update(): void {
    if (!this.cubes.length) return
    const on = rockBricksOn.value > 0.5
    if (this.group.visible !== on) this.group.visible = on
    const cam = this.camera?.position
    if (cam) this.assign(cam.x, cam.y, cam.z)
    if (this.sentAt.size) {
      const now = performance.now()
      for (const t of this.sentAt.values()) if (now - t > WORKER_PATIENCE) { this.abandonWorker(); break }
    }
    this.dispatch()
    let settled = this.inFlight === 0
    for (let i = 0; settled && i < this.cubes.length; i++) {
      const cube = this.cubes[i]
      if (cube.want && !cube.levels.has(cube.want)) settled = false
    }
    this.stats.settled = settled
    this.stats.pending = this.inFlight
  }

  /** Send the most urgent missing meshes to the worker: colliders first, then the nearest drawn. */
  private dispatch(): void {
    if (this.inFlight >= IN_FLIGHT) return
    const jobs: { cube: Cube; voxel: BrickVoxel; rank: number }[] = []
    for (const cube of this.cubes) {
      if (cube.needsCollider && !cube.collision && !cube.pending.has(COLLIDER_VOXEL)) jobs.push({ cube, voxel: COLLIDER_VOXEL, rank: cube.distance - 1e6 })
      if (cube.want && !cube.levels.has(cube.want) && !cube.pending.has(cube.want)) jobs.push({ cube, voxel: cube.want, rank: cube.distance })
    }
    if (!jobs.length) return
    jobs.sort((a, b) => a.rank - b.rank)
    // Without a worker, one build a frame on this thread, so a fallback never stalls a frame long.
    const local = !this.useWorker || this.worker === null
    for (const job of jobs) {
      if (this.inFlight >= IN_FLIGHT) break
      this.request(job.cube, job.voxel)
      if (local) break
    }
  }

  private request(cube: Cube, voxel: BrickVoxel): void {
    if (!this.useWorker) {
      this.install(cube, voxel, this.buildNow(cube, voxel))
      this.countDrawn()
      return
    }
    if (this.worker === undefined) {
      try {
        const w = new Worker(new URL('../terrainWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike
        w.onmessage = event => this.receive(event.data)
        // A worker that cannot load or throws must never leave rock unbuilt: fall back to this thread.
        w.onerror = w.onmessageerror = () => this.abandonWorker()
        this.worker = w
      } catch { this.worker = null }
    }
    if (!this.worker) {
      this.install(cube, voxel, this.buildNow(cube, voxel))
      this.countDrawn()
      return
    }
    const key = `${this.generation}:${cube.brick}:${cube.slab}:${voxel}`
    this.byKey.set(key, { cube, voxel, generation: this.generation })
    cube.pending.add(voxel)
    this.inFlight++
    this.sentAt.set(key, performance.now())
    const brick = this.bricks[cube.brick]
    const message: RockBrickRequest = { type: 'rockBrick', key, patch: brick.patch, voxel, slabs: [cube.slab, cube.slab] }
    this.worker.postMessage(message)
  }

  private receive(reply: RockBrickReply): void {
    const job = this.byKey.get(reply.key)
    if (!job) return
    this.byKey.delete(reply.key)
    this.sentAt.delete(reply.key)
    if (reply.error) {
      // The worker answered but could not build this one: build it here.
      this.inFlight = Math.max(0, this.inFlight - 1)
      job.cube.pending.delete(job.voxel)
      this.stats.workerFailures++
      if (job.generation === this.generation) this.install(job.cube, job.voxel, this.buildNow(job.cube, job.voxel))
      return
    }
    this.inFlight = Math.max(0, this.inFlight - 1)
    job.cube.pending.delete(job.voxel)
    if (job.generation !== this.generation) return
    const mesh = reply.cubes?.find(c => c.slab === job.cube.slab)
    // A cube the surface does not cross comes back with no mesh: install marks it empty.
    this.install(job.cube, job.voxel, mesh ?? {
      positions: new Float32Array(0), normals: new Float32Array(0), rock: new Float32Array(0), indices: new Uint32Array(0),
      stats: { voxel: job.voxel, voxels: 0, triangles: 0, vertices: 0, ms: reply.ms ?? 0 },
    })
    this.countDrawn()
  }

  /**
   * Colliders for the cubes near any vehicle, at the tile image nearest it. `now` builds missing
   * 2 m meshes on this thread (under cover); otherwise they are asked of the worker.
   */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[], now = false): void {
    if (!this.cubes.length) return
    const size = this.sampler.data.size
    const points: { x: number; y: number; z: number }[] = [{ x: px, y: NaN, z: pz }]
    if (movers) for (const body of movers) if (body.isValid()) points.push(body.translation())
    const near: { cube: Cube; d: number; x: number; z: number }[] = []
    for (const cube of this.cubes) {
      if (cube.empty) continue
      const p = this.bricks[cube.brick].placement
      let best = Infinity, bx = 0, bz = 0
      for (const v of points) {
        const ix = p.x0 - size * Math.round((p.x0 + BRICK_SIZE / 2 - v.x) / size)
        const iz = p.z0 - size * Math.round((p.z0 + BRICK_SIZE / 2 - v.z) / size)
        const ex = Math.max(ix - v.x, 0, v.x - ix - BRICK_SIZE), ez = Math.max(iz - v.z, 0, v.z - iz - BRICK_SIZE)
        // The player's height is not known here: its column counts whatever the cube's height.
        const y0 = cube.slab * BRICK_SIZE
        const ey = Number.isNaN(v.y) ? 0 : Math.max(y0 - v.y, 0, v.y - y0 - BRICK_SIZE)
        const d = Math.sqrt(ex * ex + ez * ez + ey * ey)
        if (d < best) { best = d; bx = ix; bz = iz }
      }
      if (best <= COLLIDER_REACH || (cube.collider && best <= COLLIDER_DROP)) near.push({ cube, d: best, x: bx, z: bz })
      else if (cube.collider || cube.needsCollider) this.removeCollider(cube)
    }
    near.sort((a, b) => a.d - b.d)
    for (let i = 0; i < near.length; i++) {
      const { cube, x, z } = near[i]
      if (i >= COLLIDER_CAP) { this.removeCollider(cube); continue }
      cube.needsCollider = true
      if (cube.collider && (cube.colX !== x || cube.colZ !== z)) {
        cube.colX = x; cube.colZ = z
        cube.collider.setTranslation({ x, y: 0, z })
      }
      cube.colX = x; cube.colZ = z
      if (!cube.collision && now) this.install(cube, COLLIDER_VOXEL, this.buildNow(cube, COLLIDER_VOXEL))
      if (cube.collision && !cube.collider) this.addCollider(cube)
    }
    this.stats.colliders = 0
    this.stats.colliderTriangles = 0
    for (const cube of this.cubes) {
      if (!cube.collider) continue
      this.stats.colliders++
      this.stats.colliderTriangles += (cube.collision?.indices.length ?? 0) / 3
    }
  }

  private addCollider(cube: Cube): void {
    const m = cube.collision
    if (!m || m.indices.length < 3) return
    const desc = RAPIER.ColliderDesc.trimesh(m.positions, m.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(1)
      .setTranslation(cube.colX, 0, cube.colZ)
    cube.collider = this.world.createCollider(desc)
  }

  private removeCollider(cube: Cube): void {
    if (cube.collider?.isValid()) this.world.removeCollider(cube.collider, true)
    cube.collider = null
    cube.needsCollider = false
    cube.collision = null
  }

  /** The terrain mesh material's pipelines with this geometry's attributes, compiled under cover. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.cubes.length) return
    for (const mesh of this.meshes()) yield mesh
    if (!this.warm) {
      const geometry = groundGeometry('rock-brick-warm', new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), new Uint32Array([0, 1, 2]))
      this.warm = new THREE.Mesh(geometry, this.materialOf())
      this.warm.name = 'rock-brick-warm'
      this.warm.castShadow = true
    }
    this.warm.receiveShadow = resolvedQualityProfile() !== 'mobile'
    yield this.warm
  }

  /** The terrain made its materials anew (a clipmap rebuild): wear the new one. */
  refreshMaterial(): void {
    const material = this.materialOf()
    for (const cube of this.cubes) for (const mesh of cube.levels.values()) mesh.material = material
    if (this.warm) this.warm.material = material
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  dispose(): void {
    this.clear()
    this.worker?.terminate()
    this.worker = null
    this.warm?.geometry.dispose()
    this.warm = null
    this.scene.remove(this.group)
  }
}
