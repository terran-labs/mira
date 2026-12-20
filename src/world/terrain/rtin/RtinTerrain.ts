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
 * entirely inside the near rings is not drawn. Levels are built under the entry cover; a phone keeps
 * only the levels its budget can choose.
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { markStaticCurveTree } from '../../curve'
import type { HeightSampler } from '../sampler'
import { CHUNK_CELLS, RTIN_LEVELS, type RtinChunk, buildRtinChunks } from './rtinMesh'
import { rtinOn, rtinPixels } from './rtinParams'

/** Levels a phone keeps: the finest is beyond any phone budget's reach. */
const PHONE_LEVELS: readonly number[] = [8, 4, 2]

export interface RtinStats {
  chunks: number
  drawn: number
  triangles: number
  /** Chunks drawn at each bound, metres. */
  byBound: Record<string, number>
  buildMs: number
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
  stats: RtinStats = { chunks: 0, drawn: 0, triangles: 0, byBound: {}, buildMs: 0, bytes: 0 }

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
  ) {
    this.group.name = 'terrain-rtin'
    this.group.matrixAutoUpdate = false
    scene.add(this.group)
  }

  private clear(): void {
    for (const e of this.entries) for (const m of e.meshes) { this.group.remove(m); m.geometry.dispose(); retire(m) }
    this.entries = []
    this.built = false
    this.stats = { chunks: 0, drawn: 0, triangles: 0, byBound: {}, buildMs: 0, bytes: 0 }
  }

  /** Build the chunks for the current terrain. Runs under the entry cover. */
  rebuild(): void {
    this.clear()
    const material = this.materialOf()
    if (!material || rtinOn.value <= 0.5) return
    const levels = resolvedQualityProfile() === 'mobile' ? PHONE_LEVELS : RTIN_LEVELS
    const build = buildRtinChunks(this.sampler.data, levels)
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
    this.built = true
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
    if (on && !this.built) this.rebuild()
    this.group.visible = on && this.built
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
    let drawn = 0, triangles = 0
    const byBound: Record<string, number> = {}
    for (const e of this.entries) {
      const c = e.chunk
      const ix = c.x0 - size * Math.round((c.x0 + chunkSpan / 2 - cam.x) / size)
      const iz = c.z0 - size * Math.round((c.z0 + chunkSpan / 2 - cam.z) / size)
      // A chunk entirely inside the near rings' square is theirs.
      const inside = ix >= cam.x - reach + 4 && ix + chunkSpan <= cam.x + reach - 4 && iz >= cam.z - reach + 4 && iz + chunkSpan <= cam.z + reach - 4
      let pick = -1
      if (!inside) {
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
    this.clear()
    this.scene.remove(this.group)
  }
}
