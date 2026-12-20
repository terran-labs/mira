/**
 * Draws the far terrain as static, error-bounded RTIN chunks (#762; rtinMesh.ts says why).
 *
 * The clipmap keeps its exact near rings (the grid's own spacing and finer, clipmap.ts); these
 * chunks draw the rest, through the clipmap's own material as far insets (clipmapField.ts), so there
 * is no second terrain program to compile and the far ground is lit and coloured as the near is.
 * Inside the near rings' reach a chunk's vertices sink out of sight under them.
 *
 * Each frame every chunk is placed at its tile image nearest the camera (the world wraps) and shows
 * the coarsest level whose bound stays within `terrain.rtinPixels` on screen at its distance. A chunk
 * entirely inside the near rings or outside the view is not drawn. Levels are built under the entry
 * cover, down to the quality level's `terrain.rtinFinest` only.
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { retire } from '../../../core/retire'
import { horizonState, markStaticCurveTree } from '../../curve'
import type { HeightSampler } from '../sampler'
import { insetHoleCells } from '../terrainInsets'
import type { TerrainWorkerLike } from '../terrainWorkerClient'
import { CHUNK_CELLS, RTIN_LEVELS, type RtinBuild, type RtinChunk, buildRtinChunks } from './rtinMesh'
import { rtinDrawn, rtinFinest, rtinOn, rtinPixels } from './rtinParams'
import { requestRtin } from './rtinWorkerClient'

/** terrain.rtinFinest as a level bound. */
const finestWanted = () => Math.max(1, Number(rtinFinest.value) || 1)

/** How far a chunk's vertices sink under the near rings (clipmapField.ts farSink), metres. */
const FAR_SINK = 60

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

interface ChunkEntry {
  chunk: RtinChunk
  meshes: THREE.Mesh[]
  shown: number
  imgX: number
  imgZ: number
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
  /** The finest bound the held meshes were built down to (terrain.rtinFinest at the build). */
  private builtFinest = 0
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly box = new THREE.Box3()
  stats: RtinStats = { chunks: 0, drawn: 0, triangles: 0, byBound: {}, buildMs: 0, bytes: 0, worker: false }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.PerspectiveCamera | undefined,
    /** The clipmap's ground material (shared, not owned), or null without a clipmap. */
    private readonly materialOf: () => THREE.Material | null,
    /** The near rings' square reach round the eye (metres, clipmapField farReach). */
    private readonly nearReachOf: () => number,
    /** Drawing buffer height in pixels, for the screen error budget. */
    private readonly viewHeightOf: () => number = () => 900,
    /** The terrain worker, or null to build on the main thread (tests, no Worker, a broken one). */
    private readonly workerOf: () => TerrainWorkerLike | null = () => null,
  ) {
    this.group.name = 'terrain-rtin'
    this.group.matrixAutoUpdate = false
    scene.add(this.group)
  }

  private clear(): void {
    for (const e of this.entries) for (const m of e.meshes) { this.group.remove(m); m.geometry.dispose(); retire(m) }
    this.entries = []
    this.built = false
    rtinDrawn.ready = false
    // A build still in the worker is for the old terrain: its answer is dropped.
    this.generation++
    this.requested = 0
    this.stats = { chunks: 0, drawn: 0, triangles: 0, byBound: {}, buildMs: 0, bytes: 0, worker: false }
  }

  /**
   * Build the chunks for the current terrain: in the terrain worker when there is one (the build
   * arrives a few hundred milliseconds later, while the near rings still draw to the horizon), else
   * here. Runs under the entry cover, and on a quality change that moves the finest level.
   */
  rebuild(): void {
    this.clear()
    if (!this.materialOf() || rtinOn.value <= 0.5) return
    // Only the levels the quality level can choose: a phone at Medium holds 8 m and 4 m.
    const finest = finestWanted()
    const kept = RTIN_LEVELS.filter(b => b >= finest)
    const levels = kept.length ? kept : [RTIN_LEVELS[0]]
    const data = this.sampler.data
    // The cells caves and other insets draw themselves, left out of the chunks (as the clipmap sinks them).
    const holes = insetHoleCells(data)
    const generation = this.generation
    this.requested = finest
    const worker = this.workerOf()
    if (!worker) { this.adopt(buildRtinChunks(data, levels, holes), finest, false); return }
    const started = performance.now()
    void requestRtin(worker, `rtin:${generation}`, data, levels, holes).then(build => {
      if (generation !== this.generation || this.disposed) return
      if (build) this.adopt(build, finest, true, performance.now() - started)
      else this.adopt(buildRtinChunks(data, levels, holes), finest, false)
    })
  }

  /** Make the meshes for a finished build. */
  private adopt(build: RtinBuild, finest: number, worker: boolean, waitMs = 0): void {
    const material = this.materialOf()
    if (!material) { this.requested = 0; return }
    const t0 = performance.now()
    for (const chunk of build.chunks) {
      const meshes = chunk.levels.map(level => {
        const g = new THREE.BufferGeometry()
        g.name = `terrain-rtin-${level.bound}m`
        g.setAttribute('position', new THREE.BufferAttribute(level.positions, 3))
        g.setAttribute('insetFrame', new THREE.BufferAttribute(level.frame, 4))
        g.setIndex(new THREE.BufferAttribute(level.indices, 1))
        g.computeBoundingBox()
        g.computeBoundingSphere()
        const mesh = new THREE.Mesh(g, material)
        mesh.name = g.name
        mesh.userData.clipmapInset = 2
        // Like the clipmap's rings: the land's own shadow is the heightfield's (weather/terrainShade.ts
        // landSunlight), not the shadow map's, so the ground receives the cascades and casts none.
        mesh.castShadow = false
        mesh.receiveShadow = true
        mesh.matrixAutoUpdate = false
        mesh.visible = false
        mesh.position.set(chunk.x0, 0, chunk.z0)
        mesh.updateMatrix()
        mesh.updateMatrixWorld(true)
        this.group.add(mesh)
        return mesh
      })
      this.entries.push({ chunk, meshes, shown: -1, imgX: chunk.x0, imgZ: chunk.z0 })
    }
    this.stats.chunks = build.chunks.length
    this.stats.buildMs = build.ms
    this.stats.bytes = build.bytes
    this.stats.worker = worker
    this.stats.waitMs = waitMs
    this.stats.adoptMs = performance.now() - t0
    this.built = true
    this.builtFinest = finest
    // Set here as well as each frame, so the clipmap cuts its rings back on the frame the chunks show.
    rtinDrawn.ready = rtinOn.value > 0.5
    markStaticCurveTree(this.group)
  }

  /** The terrain made its materials anew (a clipmap rebuild): wear the new one. */
  refreshMaterial(): void {
    const material = this.materialOf()
    if (!material) return
    for (const e of this.entries) for (const m of e.meshes) m.material = material
  }

  update(): void {
    const on = rtinOn.value > 0.5
    // A quality change that moves the finest level rebuilds (behind the settings veil).
    if (on && this.requested !== finestWanted()) this.rebuild()
    this.group.visible = on && this.built
    rtinDrawn.ready = this.group.visible
    if (!this.group.visible || !this.camera) {
      this.stats.drawn = 0; this.stats.triangles = 0; this.stats.byBound = {}
      return
    }
    const cam = this.camera.position
    const size = this.sampler.data.size
    const chunkSpan = size / Math.max(1, Math.round((this.sampler.data.resolution - 1) / CHUNK_CELLS))
    const reach = this.nearReachOf()
    // Metres of error per metre of distance that make one pixel.
    const perPixel = 2 * Math.tan((this.camera.fov * Math.PI) / 360) / Math.max(1, this.viewHeightOf())
    const budget = rtinPixels.value * perPixel
    // The renderer cannot cull these: on a round world the curve walk turns frustum culling off
    // (curve.ts walkCurve), as the limb drop moves vertices off their flat bounds. So cull here, as
    // trees.ts does: each chunk's box padded down by the curve drop at its farthest corner from the
    // bend anchor and by the sink under the near rings, and by a margin for a frame of camera motion.
    this.projScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projScreen)
    const hs = horizonState()
    const inv2R = hs.invR > 0 ? 0.5 / hs.R : 0
    let drawn = 0, triangles = 0
    const byBound: Record<string, number> = {}
    for (const e of this.entries) {
      const c = e.chunk
      const ix = c.x0 - size * Math.round((c.x0 + chunkSpan / 2 - cam.x) / size)
      const iz = c.z0 - size * Math.round((c.z0 + chunkSpan / 2 - cam.z) / size)
      // A chunk entirely inside the near rings' square is theirs.
      const inside = ix >= cam.x - reach + 4 && ix + chunkSpan <= cam.x + reach - 4 && iz >= cam.z - reach + 4 && iz + chunkSpan <= cam.z + reach - 4
      let pick = -1
      let seen = !inside
      if (seen) {
        const fx = Math.max(Math.abs(ix - hs.x), Math.abs(ix + chunkSpan - hs.x))
        const fz = Math.max(Math.abs(iz - hs.z), Math.abs(iz + chunkSpan - hs.z))
        const drop = inv2R > 0 ? Math.min(hs.R, (fx * fx + fz * fz) * inv2R) : 0
        const pad = 12
        this.box.min.set(ix - pad, c.yMin - FAR_SINK - drop - pad, iz - pad)
        this.box.max.set(ix + chunkSpan + pad, c.yMax + pad, iz + chunkSpan + pad)
        seen = this.frustum.intersectsBox(this.box)
      }
      if (seen) {
        const dx = Math.max(ix - cam.x, 0, cam.x - ix - chunkSpan)
        const dz = Math.max(iz - cam.z, 0, cam.z - iz - chunkSpan)
        const dy = Math.max(c.yMin - cam.y, 0, cam.y - c.yMax)
        const allowed = budget * Math.hypot(dx, dy, dz)
        // The coarsest level within the budget, else the finest held.
        pick = c.levels.length - 1
        for (let k = 0; k < c.levels.length; k++) if (c.levels[k].bound <= allowed) { pick = k; break }
      }
      if (ix !== e.imgX || iz !== e.imgZ) {
        e.imgX = ix; e.imgZ = iz
        for (const m of e.meshes) { m.position.set(ix, 0, iz); m.updateMatrix(); m.updateMatrixWorld(true) }
      }
      if (pick !== e.shown) {
        if (e.shown >= 0) e.meshes[e.shown].visible = false
        if (pick >= 0) e.meshes[pick].visible = true
        e.shown = pick
      }
      if (pick >= 0) {
        drawn++
        triangles += c.levels[pick].triangles
        const key = `${c.levels[pick].bound}`
        byBound[key] = (byBound[key] ?? 0) + 1
      }
    }
    this.stats.drawn = drawn
    this.stats.triangles = triangles
    this.stats.byBound = byBound
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const e of this.entries) if (e.meshes[0]) yield e.meshes[0]
  }

  dispose(): void {
    this.disposed = true
    this.clear()
    this.scene.remove(this.group)
  }
}
