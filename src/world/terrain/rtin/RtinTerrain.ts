/**
 * Draws the far terrain as static, error-bounded RTIN chunks (#762; rtinMesh.ts says why).
 *
 * The clipmap keeps its exact near rings (the grid's own spacing and finer, clipmap.ts); these
 * chunks draw the rest, through the clipmap's own material as far insets (clipmapField.ts), so there
 * is no second terrain program to compile and the far ground is lit and coloured as the near is.
 * Inside the near rings' reach a chunk's vertices sink out of sight under them.
 *
 * The world wraps. Each frame a chunk is drawn at every tile image that reaches into the square of
 * half a tile round the camera, the square the clipmap's rings fill to the edge, so the far terrain
 * covers all of it however the chunk grid falls and no chunk jumps from ahead to behind in view (up
 * to four images, sharing the chunk's geometry). Each image shows the coarsest level whose bound
 * stays within `terrain.rtinPixels` on screen at its distance. An image entirely inside the near
 * rings or outside the view is not drawn. Levels are built under the entry
 * cover, down to the quality level's `terrain.rtinFinest` only.
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { startRatio, type QualityController } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, type SliceStep } from '../../../core/sliced'
import { horizonState, markStaticCurveTree, overHorizon } from '../../curve'
import { iceLight } from '../../sky/glacialOrbitNodes'
import { snapRing } from '../clipmapGrid'
import { sameValue } from '../groundTiles'
import type { HeightSampler } from '../sampler'
import { insetHoleCellsSteps } from '../terrainInsets'
import type { TerrainWorkerLike } from '../terrainWorkerClient'
import { type RtinBuild, type RtinChunk, buildRtinChunks, chunkCellsFor, levelsDownTo, maxFinestCellsFor, skirtDepth } from './rtinMesh'
import { rtinDrawn, rtinFinest, rtinOn, rtinPixels } from './rtinParams'
import { requestRtin } from './rtinWorkerClient'

/** terrain.rtinFinest as a level bound. */
const finestWanted = () => Math.max(1, Number(rtinFinest.value) || 1)

/** How far a chunk's vertices sink under the near rings (clipmapField.ts farSink), metres. */
const FAR_SINK = 500
/** How long a frame may look for the cells caves draw themselves, before another level's pieces are asked for (ms). */
const CELLS_MS = 2
/** Hysteresis factor when coarsening an already-shown chunk level (1.39x distance deadband). */
const COARSEN_HYSTERESIS = 0.72

/**
 * The tile images of a chunk spanning [x0, x0 + span) along one axis that reach into the camera's
 * square [eye - size / 2, eye + size / 2]: images x0 + k * size for k from the first to the last
 * returned (none when first > last). Every point of the square is in exactly one chunk's image, so
 * the far terrain covers the square the clipmap's rings fill, whatever the chunk grid's phase.
 */
export function imageRange(x0: number, span: number, size: number, eye: number): [number, number] {
  const half = size / 2
  return [Math.ceil((eye - half - span - x0) / size + 1e-9), Math.floor((eye + half - x0) / size)]
}

export interface RtinStats {
  chunks: number
  drawn: number
  triangles: number
  /** Chunks drawn at each bound, metres. */
  byBound: Record<string, number>
  buildMs: number
  /** Built in the terrain worker; how long the answer took; main-thread ms making the meshes. */
  worker: boolean
  waitMs?: number
  adoptMs?: number
  /** Vertex and index bytes held for every level of every chunk. */
  bytes: number
}

/** One tile image of a chunk: a mesh per level (made when first needed), the level shown, where. */
interface ChunkImage {
  meshes: (THREE.Mesh | undefined)[]
  shown: number
  imgX: number
  imgZ: number
}

interface ChunkEntry {
  chunk: RtinChunk
  geometries: THREE.BufferGeometry[]
  /** At most four: a chunk can reach into the camera's square across both wraps. */
  images: ChunkImage[]
}

/**
 * The box round a level of a chunk, and the sphere round that box, from the heights the builder read: nobody walks the
 * corners again. That walk held one frame for 138 ms at a phone's speed each time the game lowered its own graphics
 * level in play (#542).
 */
export function bound(g: THREE.BufferGeometry, chunk: Pick<RtinChunk, 'yMin' | 'yMax'>, span: number, finest: number): void {
  g.boundingBox = new THREE.Box3(new THREE.Vector3(0, chunk.yMin - skirtDepth(finest), 0), new THREE.Vector3(span, chunk.yMax, span))
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere())
}

export class RtinTerrain implements System {
  private readonly group = new THREE.Group()
  private entries: ChunkEntry[] = []
  private built = false
  private disposed = false
  /** Bumped by every clear: a worker answer for an older generation is dropped. */
  private generation = 0
  /** The finest level asked for by the build held or in flight (0: none). */
  private requested = 0
  /** The finest level of the chunks that stand. */
  private builtFinest = 0
  /**
   * Another level's pieces, come from the worker between two frames. `update` puts them up and picks which of them show:
   * a game paused before that keeps what stands, where new pieces nobody had picked from left the horizon bare.
   */
  private arrived: { generation: number; putUp: () => void } | null = null
  /** Another level's pieces, about to be asked for: the cells caves draw themselves are found a cave at a time (#1559). */
  private asking: { generation: number; cells: Generator<SliceStep, Uint8Array | null>; ask: (holes: Uint8Array | null) => void } | null = null
  /** Chunks the terrain worker built with the world's heights (ProceduralTerrain.prepare), for rebuild. */
  private offered: { build: RtinBuild; finest: number; data: unknown } | null = null
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly box = new THREE.Box3()
  private readonly viewport = new THREE.Vector2()
  stats: RtinStats = { chunks: 0, drawn: 0, triangles: 0, byBound: {}, buildMs: 0, bytes: 0, worker: false }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.PerspectiveCamera | undefined,
    /** The clipmap's ground material (shared, not owned), or null without a clipmap. */
    private readonly materialOf: () => THREE.Material | null,
    /** The near rings' square reach round the eye (metres, clipmapField farReach). */
    private readonly nearReachOf: () => number,
    private readonly view?: {
      renderer: Pick<THREE.WebGPURenderer, 'getSize' | 'getPixelRatio'>
      quality: Pick<QualityController, 'governor' | 'isUltraCapturing'>
    },
    /** The terrain worker, or null to build on the main thread (tests, no Worker, a broken one). */
    private readonly workerOf: () => TerrainWorkerLike | null = () => null,
  ) {
    this.group.name = 'terrain-rtin'
    this.group.matrixAutoUpdate = false
    scene.add(this.group)
  }

  private drop(e: ChunkEntry): void {
    for (const img of e.images) for (const m of img.meshes) if (m) { this.group.remove(m); retire(m) }
    for (const g of e.geometries) g.dispose()
  }

  /** Keep the preset's pixel budget across governor steps (#1022). Only an Ultra Shot
   * deliberately sizes detail to its temporary output resolution. */
  private viewHeight(): number {
    if (!this.view?.renderer?.getSize) return 900
    const { renderer, quality } = this.view
    const height = renderer.getSize(this.viewport).y
    if (!quality?.governor) return height
    const g = quality.governor
    const ratio = quality.isUltraCapturing ? renderer.getPixelRatio()
      : startRatio(g.level, g.devicePixelRatio, null, g.ratioCap())
    return height * ratio
  }

  private clear(): void {
    for (const e of this.entries) this.drop(e)
    this.entries = []
    this.built = false
    rtinDrawn.ready = false
    // A build still in the worker is for the old terrain: its answer is dropped.
    this.generation++
    this.requested = 0
    this.stats = { chunks: 0, drawn: 0, triangles: 0, byBound: {}, buildMs: 0, bytes: 0, worker: false }
  }

  /** Chunks built by the terrain worker together with `data`'s heights: the next rebuild takes them. */
  offer(build: RtinBuild, finest: number, data: unknown): void {
    this.offered = { build, finest, data }
  }

  /**
   * Build the chunks for the current terrain: in the terrain worker when there is one (the build
   * arrives a few hundred milliseconds later, while the near rings still draw to the horizon), else
   * here. Runs under the entry cover, and on a quality change that moves the finest level.
   */
  rebuild(): void {
    // A stroke of a brush moves the ground in one or two chunks: the others are kept as they are (#542).
    const old = this.built && this.materialOf() && rtinOn.value > 0.5 && this.offered?.data === this.sampler.data ? this.entries.splice(0) : []
    this.clear()
    if (!this.materialOf() || rtinOn.value <= 0.5) return
    // Only the levels the quality level can choose: a phone at Medium holds 8 m and 4 m.
    const finest = finestWanted()
    const data = this.sampler.data
    // Built with these heights in the worker's terrain job: no second request, nothing to wait for.
    const offered = this.offered
    this.offered = null
    // The game may have changed its level since it asked for them. Over ground that stands they are taken at the level
    // they were made for, and `update` asks for the other one: thrown away, all of the far ground went with them.
    if (offered && offered.data === data && (offered.finest === finest || old.length)) {
      this.adopt(offered.build, offered.finest, true, 0, old)
      this.requested = offered.finest
      return
    }
    this.build(finest)
  }

  /** Ask for the chunks down to `finest`. What stands is drawn until they are here. */
  private build(finest: number): void {
    const data = this.sampler.data, levels = levelsDownTo(finest)
    const generation = ++this.generation
    this.requested = finest
    // The cells caves and other insets draw themselves, left out of the chunks (as the clipmap sinks them).
    const cells = insetHoleCellsSteps(data)
    const ask = (holes: Uint8Array | null) => this.ask(finest, generation, data, levels, holes)
    // Finding them for all of a world's caves at once held a frame for 10 to 18 ms on a fast computer, in play.
    if (this.built) this.asking = { generation, cells, ask }
    else ask(drain(cells))
  }

  /** A little of what `build` left to do in play. */
  private findCells(): void {
    const asking = this.asking
    if (!asking) return
    if (asking.generation !== this.generation) { this.asking = null; return }
    for (const start = performance.now(); performance.now() - start < CELLS_MS;) {
      const step = asking.cells.next()
      if (!step.done) continue
      this.asking = null
      asking.ask(step.value)
      return
    }
  }

  private ask(finest: number, generation: number, data: HeightSampler['data'], levels: number[], holes: Uint8Array | null): void {
    const worker = this.workerOf()
    const swap = (build: RtinBuild, made: boolean, waitMs = 0) => this.adopt(build, finest, made, waitMs, this.materialOf() ? this.entries.splice(0) : [])
    if (!worker) { swap(buildRtinChunks(data, levels, holes), false); return }
    const started = performance.now()
    void requestRtin(worker, `rtin:${generation}`, data, levels, holes).then(build => {
      if (generation !== this.generation || this.disposed) return
      const waited = performance.now() - started
      const putUp = () => build ? swap(build, true, waited) : swap(buildRtinChunks(data, levels, holes), false)
      if (this.built) this.arrived = { generation, putUp }
      else putUp()
    })
  }

  /** Make the meshes for a finished build. */
  private adopt(build: RtinBuild, finest: number, worker: boolean, waitMs = 0, old: ChunkEntry[] = []): void {
    const material = this.materialOf()
    if (!material) { this.requested = 0; return }
    const t0 = performance.now()
    const span = this.sampler.data.size / Math.sqrt(build.chunks.length)
    const standing = new Map(old.map(e => [`${e.chunk.x0},${e.chunk.z0}`, e]))
    for (const chunk of build.chunks) {
      const at = `${chunk.x0},${chunk.z0}`, stands = standing.get(at)
      if (stands && sameValue(stands.chunk, chunk)) {
        standing.delete(at)
        this.entries.push(stands)
        continue
      }
      const geometries = chunk.levels.map(level => {
        const g = new THREE.BufferGeometry()
        g.name = `terrain-rtin-${level.bound}m`
        g.setAttribute('position', new THREE.BufferAttribute(level.positions, 3))
        g.setAttribute('insetFrame', new THREE.BufferAttribute(level.frame, 4))
        g.setIndex(new THREE.BufferAttribute(level.indices, 1))
        bound(g, chunk, span, level.bound)
        return g
      })
      const entry: ChunkEntry = { chunk, geometries, images: [] }
      // The first image's meshes now, for the precompile walk; the rest when a wrap first needs them.
      this.image(entry, 0, material)
      for (let k = 0; k < geometries.length; k++) this.mesh(entry.images[0], geometries, k, material)
      this.entries.push(entry)
    }
    for (const e of standing.values()) this.drop(e)
    this.stats.chunks = build.chunks.length
    this.stats.buildMs = build.ms
    this.stats.bytes = build.bytes
    this.stats.worker = worker
    this.stats.waitMs = waitMs
    this.stats.adoptMs = performance.now() - t0
    this.built = true
    // Set here as well as each frame, so the clipmap cuts its rings back on the frame the chunks show.
    rtinDrawn.ready = rtinOn.value > 0.5
    rtinDrawn.finest = this.builtFinest = finest
    markStaticCurveTree(this.group)
  }

  private image(e: ChunkEntry, n: number, _material: THREE.Material): ChunkImage {
    while (e.images.length <= n) e.images.push({ meshes: [], shown: -1, imgX: e.chunk.x0, imgZ: e.chunk.z0 })
    return e.images[n]
  }

  /** The image's mesh for level k, made on first use (shares the chunk's geometry). */
  private mesh(img: ChunkImage, geometries: THREE.BufferGeometry[], k: number, material: THREE.Material): THREE.Mesh {
    let mesh = img.meshes[k]
    if (mesh) return mesh
    mesh = new THREE.Mesh(geometries[k], material)
    mesh.name = geometries[k].name
    mesh.userData.clipmapInset = 2
    // Like the clipmap's rings: the land's own shadow is the heightfield's (weather/terrainShade.ts
    // landSunlight), not the shadow map's, so the ground receives the cascades and casts none.
    mesh.castShadow = false
    mesh.receiveShadow = true
    mesh.matrixAutoUpdate = false
    mesh.visible = false
    mesh.position.set(img.imgX, 0, img.imgZ)
    mesh.updateMatrix()
    mesh.updateMatrixWorld(true)
    img.meshes[k] = mesh
    this.group.add(mesh)
    // The curve walk skips a static tree it has synced: a new child needs it walked again.
    markStaticCurveTree(this.group)
    return mesh
  }

  /** The terrain made its materials anew (a clipmap rebuild): wear the new one. */
  refreshMaterial(): void {
    const material = this.materialOf()
    if (!material) return
    for (const e of this.entries) for (const img of e.images) for (const m of img.meshes) if (m) m.material = material
  }

  update(): void {
    const on = rtinOn.value > 0.5
    // Another finest level of the same ground. The game lowers its own graphics level in play, with nothing over the
    // view: the pieces that stand stay until the new ones are here, where the near rings used to draw the whole land
    // to the horizon on a device that was too slow already (#1511).
    const finest = finestWanted()
    if (on && this.requested !== finest) {
      if (!this.built) this.rebuild()
      else if (this.builtFinest !== finest) this.build(finest)
      // Back to what stands before the others came: those are not wanted any more.
      else { this.generation++; this.requested = finest }
    }
    this.findCells()
    const arrived = this.arrived
    this.arrived = null
    if (arrived?.generation === this.generation) arrived.putUp()
    this.group.visible = on && this.built
    rtinDrawn.ready = this.group.visible
    if (!this.group.visible || !this.camera) {
      this.stats.drawn = 0; this.stats.triangles = 0; this.stats.byBound = {}
      return
    }
    const cam = this.camera.position
    if (!Number.isFinite(cam.x + cam.y + cam.z)) return
    const size = this.sampler.data.size
    const cell = this.sampler.data.cell
    const chunkSpan = size / Math.max(1, Math.round((this.sampler.data.resolution - 1) / chunkCellsFor(cell)))
    const halfChunk = chunkSpan * 0.5
    const chunkRadius = chunkSpan * Math.SQRT1_2
    const collarMargin = maxFinestCellsFor(cell) * cell
    const reach = this.nearReachOf()
    // Reconstruct the exact snapped outer rectangle of the clipmap's terminal ring (clipmap.ts)
    // so inside-culling and boundary finest-level forcing match clipmapField.ts farBox exactly.
    const ringHalfSpan = reach > 0 ? reach + 2 * cell : 0
    const clipOx = snapRing(cam.x, cell), clipOz = snapRing(cam.z, cell)
    const clipMinX = clipOx - ringHalfSpan, clipMaxX = clipOx + ringHalfSpan
    const clipMinZ = clipOz - ringHalfSpan, clipMaxZ = clipOz + ringHalfSpan
    // Metres of error per metre of distance that make one pixel.
    const perPixel = 2 * Math.tan((this.camera.fov * Math.PI) / 360) / Math.max(1, this.viewHeight())
    const budget = rtinPixels.value * perPixel
    // The renderer cannot cull these: on a round world the curve walk turns frustum culling off
    // (curve.ts walkCurve), as the limb drop moves vertices off their flat bounds. So cull here, as
    // trees.ts does: first reject chunks completely over the curved planet's horizon, then test each
    // chunk's box padded down by the curve drop at its farthest corner from the bend anchor and by
    // the sink under the near rings, and by a margin for a frame of camera motion.
    this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projScreen)
    const hs = horizonState()
    const inv2R = hs.invR > 0 ? 0.5 / hs.R : 0
    // During the Glacial pullback the sphere draws distant chunks inward as
    // well as down. Their flat XZ boxes can miss the camera while the bent
    // ridges are still in view. Keep the horizon test and the usual LOD budget.
    const orbital = hs.invR > 0 && iceLight.value.x > 0
    let drawn = 0, triangles = 0
    const byBound: Record<string, number> = {}
    const material = this.materialOf()
    for (const e of this.entries) {
      const c = e.chunk
      // Every tile image of the chunk that reaches into the camera's square of half a tile.
      const [kx0, kx1] = imageRange(c.x0, chunkSpan, size, cam.x)
      const [kz0, kz1] = imageRange(c.z0, chunkSpan, size, cam.z)
      let n = 0
      for (let kz = kz0; kz <= kz1; kz++) for (let kx = kx0; kx <= kx1; kx++) {
        const ix = c.x0 + kx * size, iz = c.z0 + kz * size
        const img = this.image(e, n++, material!)
        // An image entirely inside the near rings' exact snapped square is theirs.
        const inside = ringHalfSpan > 0 && ix >= clipMinX && ix + chunkSpan <= clipMaxX && iz >= clipMinZ && iz + chunkSpan <= clipMaxZ
        let pick = -1
        let seen = !inside
        if (seen && hs.invR > 0 && overHorizon(ix + halfChunk, iz + halfChunk, chunkRadius, c.yMax)) {
          seen = false
        }
        if (seen && !orbital) {
          const fx = Math.max(Math.abs(ix - hs.x), Math.abs(ix + chunkSpan - hs.x))
          const fz = Math.max(Math.abs(iz - hs.z), Math.abs(iz + chunkSpan - hs.z))
          const drop = inv2R > 0 ? Math.min(hs.R, (fx * fx + fz * fz) * inv2R) : 0
          const pad = 12
          this.box.min.set(ix - pad, c.yMin - FAR_SINK - drop - pad, iz - pad)
          this.box.max.set(ix + chunkSpan + pad, c.yMax + pad, iz + chunkSpan + pad)
          seen = this.frustum.intersectsBox(this.box)
        }
        if (seen) {
          // Any chunk overlapping the clipmap's outer border + 16 m collar MUST draw its finest
          // level (MAX_FINEST_CELLS = 4 -> <= 16 m triangles) so clipmapField.ts's deferred 60 m
          // sink never pulls an exterior straddling triangle.
          const touchesClip = ringHalfSpan > 0 &&
            ix < clipMaxX + collarMargin && ix + chunkSpan > clipMinX - collarMargin &&
            iz < clipMaxZ + collarMargin && iz + chunkSpan > clipMinZ - collarMargin
          if (touchesClip) {
            pick = c.levels.length - 1
          } else {
            const dx = Math.max(ix - cam.x, 0, cam.x - ix - chunkSpan)
            const dz = Math.max(iz - cam.z, 0, cam.z - iz - chunkSpan)
            const dy = Math.max(c.yMin - cam.y, 0, cam.y - c.yMax)
            const allowed = budget * Math.hypot(dx, dy, dz)
            // The coarsest level within the budget, else the finest held.
            pick = c.levels.length - 1
            for (let k = 0; k < c.levels.length; k++) if (c.levels[k].bound <= allowed) { pick = k; break }
            // Hysteresis deadband when coarsening an already-shown image at the same tile copy so
            // chunks never flicker across LOD thresholds as the camera bobs or turns.
            const prev = (ix === img.imgX && iz === img.imgZ) ? img.shown : -1
            if (prev >= 0 && prev < c.levels.length && pick < prev) {
              const coarsenAllowed = allowed * COARSEN_HYSTERESIS
              let kept = prev
              for (let k = 0; k < prev; k++) if (c.levels[k].bound <= coarsenAllowed) { kept = k; break }
              pick = kept
            }
          }
        }
        if (ix !== img.imgX || iz !== img.imgZ) {
          img.imgX = ix; img.imgZ = iz
          for (const m of img.meshes) if (m) { m.position.set(ix, 0, iz); m.updateMatrix(); m.updateMatrixWorld(true) }
        }
        if (pick !== img.shown) {
          if (img.shown >= 0) img.meshes[img.shown]!.visible = false
          if (pick >= 0 && material) this.mesh(img, e.geometries, pick, material).visible = true
          img.shown = material ? pick : -1
        }
        if (img.shown >= 0) {
          drawn++
          triangles += c.levels[pick].triangles
          const key = `${c.levels[pick].bound}`
          byBound[key] = (byBound[key] ?? 0) + 1
        }
      }
      // Images this frame does not need.
      for (let k = n; k < e.images.length; k++) {
        const img = e.images[k]
        if (img.shown >= 0) { img.meshes[img.shown]!.visible = false; img.shown = -1 }
      }
    }
    this.stats.drawn = drawn
    this.stats.triangles = triangles
    this.stats.byBound = byBound
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const e of this.entries) { const m = e.images[0]?.meshes[0]; if (m) yield m }
  }

  dispose(): void {
    this.disposed = true
    this.clear()
    this.scene.remove(this.group)
  }
}
