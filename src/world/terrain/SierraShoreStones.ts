/**
 * Draws the Alpine lake's shore granite (issue 762): rounded boulders, stones in the shallows
 * and cobble aprons planted by sierraShoreStoneLayout.ts.
 *
 * Two smooth welded shapes, instanced per 96 m block of ground: a boulder (fine within 60 m of
 * the block, coarse to the draw distance) and a cobble (fine within 28 m, coarse to 90 m,
 * nothing beyond). Discrete levels of detail, switched per block; nothing is built in play.
 * Which stones draw is an instance count: each block's stones are sorted by rank and draw while
 * their rank is at or under `terrain.sierraShoreStones` (a PRESET_TABLE row), so a stone a level
 * leaves out costs nothing and a change of level builds nothing. Solid stones have rank 0 and
 * draw at every level, so what a vehicle hits is always seen. `terrain.sierraShoreNear` sets how
 * close a boulder must be for its fine form; at phone Minimal it is 0, coarse forms only.
 * The surface is the glacial erratics' granite, darkened where it is wet.
 */
import * as THREE from 'three/webgpu'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { terrainSierraShoreNear, terrainSierraShoreStones } from '../../../shared/previewParams'
import { resolvedQualityProfile } from '../../core/quality'
import { freezeMatrix } from '../staticMatrix'
import { markStaticCurveTree } from '../curve'
import { perlin, smoothstep } from './noise'
import { createSierraErraticMaterial } from './sierraErratics'
import type { ShoreForm, SierraShoreStone } from './sierraShoreStoneLayout'

export const SHORE_BLOCK = 96
export const SHORE_BOULDER_NEAR = 60
export const SHORE_COBBLE_NEAR = 28
export const SHORE_COBBLE_FAR = 90
/** Icosphere subdivisions for each mesh: boulder fine and coarse, cobble fine and coarse. */
export const SHORE_DETAIL = { boulderFine: 3, boulderCoarse: 1, boulderFar: 0, cobbleFine: 1, cobbleCoarse: 0 } as const
/**
 * Beyond this a boulder draws its far form, where 20 triangles read the same as 80: further out
 * at levels that draw fine boulders further (`terrain.sierraShoreNear`), 50 m at phone Minimal.
 */
export const shoreBoulderMid = (near: number) => 50 + 1.5 * near

/** Triangles in an icosphere of this detail (three.js IcosahedronGeometry). */
export const icosphereTriangles = (detail: number) => 20 * (detail + 1) ** 2

export function shoreShareNow(): number {
  const value = Number(terrainSierraShoreStones.value)
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1))
}

/** Metres within which a boulder uses its fine form, for the current level. */
export function shoreNearNow(): number {
  const value = Number(terrainSierraShoreNear.value)
  return Math.max(0, Number.isFinite(value) ? value : SHORE_BOULDER_NEAR)
}

/** How many of these ascending ranks are at or under the share. */
export function shoreDrawCount(ranks: Float32Array, share: number): number {
  let lo = 0, hi = ranks.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ranks[mid] <= share) lo = mid + 1; else hi = mid }
  return lo
}

/** Boulder forms: 0 a rounded loaf, 1 a flat-topped slab, 2 a taller block with eased edges, 3 a split boulder. */
export const SHORE_FORMS = 4

/**
 * A rounded granite stone: an icosphere eased toward a loaf, a slab, a block or a split boulder,
 * with broad smooth lumps and a flatter, tucked underside so it beds into the ground. Welded,
 * smooth normals: every form is rounded and never faceted (docs/ART-STYLE.md), and every form
 * of a detail has the same triangles. The vertical extent stays the same for every form (about
 * 0.62 below the origin and 0.9 above), so the layout seats them alike.
 */
export function buildShoreStoneGeometry(detail: number, kind: 0 | 1, form: ShoreForm = 0): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail)
  raw.deleteAttribute('uv')
  raw.deleteAttribute('normal')
  const geometry = mergeVertices(raw, 1e-4)
  raw.dispose()
  const p = geometry.getAttribute('position')
  const seed = kind === 0 ? 7623 + 17 * form : 7629
  // How far toward a box each form is eased: a loaf a little, a slab and a block more.
  const ease = [0.16, 0.3, 0.42, 0.16][form]
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i)
    let y = p.getY(i)
    // A slab's upper half rises fast to a broad, gently domed top.
    if (form === 1 && y > 0) y = Math.min(1, y * 1.7) * (0.9 + 0.1 * y)
    // A superellipsoid: glacially rounded, never a ball and never faceted.
    const loaf = 1 + ease * (1 / Math.max(Math.abs(x), Math.abs(y), Math.abs(z), 0.58) - 1)
    const lump = 1 + 0.10 * perlin(x * 1.3 + y * 0.7 + 3.1, z * 1.3 - y * 0.6, seed)
      + (kind === 0 ? 0.035 * perlin(x * 3.1 - z, z * 2.9 + y * 1.7, seed + 1) : 0)
    // A split boulder: a smooth, rounded cleft across its top, down to about half its height.
    const cleft = form === 3 ? 1 - 0.2 * Math.exp(-(((x + 0.12 * z) / 0.2) ** 2)) * smoothstep(-0.1, 0.7, y) : 1
    const r = loaf * lump * cleft
    // Flatter below the middle and slightly drawn in: it sits in the ground, not on it.
    const below = 1 - smoothstep(-0.05, 0.35, y)
    const tuck = 1 - 0.12 * below
    p.setXYZ(i, x * r * tuck, (y < 0 ? y * 0.62 : y * 0.94) * r, z * r * tuck)
  }
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

/** One shape's stones in a block: its fine, coarse and (for boulders) far meshes, sharing matrices. */
interface Lods { fine: THREE.InstancedMesh; coarse: THREE.InstancedMesh; far?: THREE.InstancedMesh; ranks: Float32Array }

interface Block {
  group: THREE.Group
  /** One entry per boulder form present in the block. */
  boulders: Lods[]
  cobbles?: Lods
  x: number
  z: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/** Counts for the current world, for tests and the report. */
export interface ShoreStoneStats {
  boulders: number
  cobbles: number
  solid: number
  blocks: number
}

export class SierraShoreStones {
  readonly group = new THREE.Group()
  private readonly boulderGeometries = Array.from({ length: SHORE_FORMS }, (_, form) => ({
    fine: buildShoreStoneGeometry(SHORE_DETAIL.boulderFine, 0, form as ShoreForm),
    coarse: buildShoreStoneGeometry(SHORE_DETAIL.boulderCoarse, 0, form as ShoreForm),
    far: buildShoreStoneGeometry(SHORE_DETAIL.boulderFar, 0, form as ShoreForm),
  }))
  private readonly cobbleGeometries = {
    fine: buildShoreStoneGeometry(SHORE_DETAIL.cobbleFine, 1),
    coarse: buildShoreStoneGeometry(SHORE_DETAIL.cobbleCoarse, 1),
  }
  private readonly material: THREE.MeshStandardNodeMaterial
  private blocks: Block[] = []
  private size = 0
  private lastCamX = NaN
  private lastCamZ = NaN
  private farSq = 260 * 260
  private lastShare = NaN
  private lastNear = NaN
  stats: ShoreStoneStats = { boulders: 0, cobbles: 0, solid: 0, blocks: 0 }

  constructor(parent: THREE.Object3D) {
    this.group.name = 'sierra-shore-stones'
    freezeMatrix(this.group)
    parent.add(this.group)
    const material = createSierraErraticMaterial({ shore: true })
    material.name = 'Sierra shore granite'
    this.material = material
  }

  /** A form's coarse boulder shape, for the convex colliders of solid stones. */
  colliderShape(form: ShoreForm = 0): THREE.BufferGeometry {
    return this.boulderGeometries[form].coarse
  }

  setDrawDistance(far: number): void {
    this.farSq = far * far
    this.lastCamX = NaN
  }

  rebuild(stones: readonly SierraShoreStone[], size: number): void {
    this.clear()
    this.size = size
    const byBlock = new Map<number, { bx: number; bz: number; boulders: SierraShoreStone[][]; cobbles: SierraShoreStone[] }>()
    for (const stone of stones) {
      const bx = Math.floor(stone.x / SHORE_BLOCK), bz = Math.floor(stone.z / SHORE_BLOCK)
      const key = (bx + 32768) * 65536 + (bz + 32768)
      let bucket = byBlock.get(key)
      if (!bucket) { bucket = { bx, bz, boulders: Array.from({ length: SHORE_FORMS }, () => []), cobbles: [] }; byBlock.set(key, bucket) }
      ;(stone.kind === 0 ? bucket.boulders[stone.form] : bucket.cobbles).push(stone)
      if (stone.kind === 0) this.stats.boulders++
      else this.stats.cobbles++
      if (stone.solid) this.stats.solid++
    }
    const mobile = resolvedQualityProfile() === 'mobile'
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3()
    for (const { bx, bz, boulders, cobbles } of byBlock.values()) {
      const cx = (bx + 0.5) * SHORE_BLOCK, cz = (bz + 0.5) * SHORE_BLOCK
      const group = new THREE.Group()
      group.position.set(cx, 0, cz)
      const block: Block = { group, boulders: [], x: cx, z: cz, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity }
      const build = (unsorted: SierraShoreStone[], fineGeometry: THREE.BufferGeometry, coarseGeometry: THREE.BufferGeometry, shadows: boolean, farGeometry?: THREE.BufferGeometry): Lods => {
        // Ascending rank, so the stones a level draws are always the first `count` instances.
        const list = [...unsorted].sort((a, b) => a.rank - b.rank)
        const ranks = new Float32Array(list.length)
        const fine = new THREE.InstancedMesh(fineGeometry, this.material, list.length)
        for (let i = 0; i < list.length; i++) {
          const s = list[i]
          e.set(s.pitch, s.yaw, s.roll, 'YXZ')
          q.setFromEuler(e)
          m.compose(v.set(s.x - cx, s.y, s.z - cz), q, sc.set(s.sx, s.sy, s.sz))
          fine.setMatrixAt(i, m)
          ranks[i] = s.rank
          block.minX = Math.min(block.minX, s.x - cx - s.radius)
          block.maxX = Math.max(block.maxX, s.x - cx + s.radius)
          block.minZ = Math.min(block.minZ, s.z - cz - s.radius)
          block.maxZ = Math.max(block.maxZ, s.z - cz + s.radius)
        }
        fine.instanceMatrix.needsUpdate = true
        const coarse = new THREE.InstancedMesh(coarseGeometry, this.material, list.length)
        coarse.instanceMatrix = fine.instanceMatrix
        const far = farGeometry ? new THREE.InstancedMesh(farGeometry, this.material, list.length) : undefined
        if (far) far.instanceMatrix = fine.instanceMatrix
        for (const mesh of far ? [fine, coarse, far] : [fine, coarse]) {
          mesh.computeBoundingSphere()
          mesh.castShadow = shadows && mesh === fine
          mesh.receiveShadow = shadows || !mobile
          mesh.visible = false
          freezeMatrix(mesh)
          group.add(mesh)
        }
        return { fine, coarse, far, ranks }
      }
      boulders.forEach((list, form) => {
        const g = this.boulderGeometries[form]
        if (list.length) block.boulders.push(build(list, g.fine, g.coarse, true, g.far))
      })
      if (cobbles.length) block.cobbles = build(cobbles, this.cobbleGeometries.fine, this.cobbleGeometries.coarse, false)
      freezeMatrix(group)
      this.group.add(group)
      this.blocks.push(block)
    }
    this.stats.blocks = this.blocks.length
    markStaticCurveTree(this.group)
  }

  /** One mesh of each shape and detail, for the covered preparation. All share one material. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const seen = new Set<THREE.BufferGeometry>()
    for (const b of this.blocks) {
      for (const lods of b.cobbles ? [...b.boulders, b.cobbles] : b.boulders) {
        for (const mesh of [lods.fine, lods.coarse, lods.far]) {
          if (mesh && !seen.has(mesh.geometry)) { seen.add(mesh.geometry); yield mesh }
        }
      }
    }
  }

  /** Choose each block's level of detail for the camera. */
  update(camX: number, camZ: number): void {
    const share = shoreShareNow(), near = shoreNearNow()
    const levelChanged = share !== this.lastShare || near !== this.lastNear
    if (!this.blocks.length || (!levelChanged && camX === this.lastCamX && camZ === this.lastCamZ)) return
    this.lastCamX = camX
    this.lastCamZ = camZ
    if (levelChanged) {
      this.lastShare = share
      this.lastNear = near
      for (const b of this.blocks) {
        for (const l of b.boulders) l.fine.count = l.coarse.count = l.far!.count = shoreDrawCount(l.ranks, share)
        if (b.cobbles) b.cobbles.fine.count = b.cobbles.coarse.count = shoreDrawCount(b.cobbles.ranks, share)
      }
    }
    const size = this.size, half = size * 0.5, invSize = size > 0 ? 1 / size : 0
    for (const b of this.blocks) {
      let dx = b.x - camX, x = b.x
      if (size > 0 && (dx > half || dx < -half)) { dx -= Math.round(dx * invSize) * size; x = camX + dx }
      let dz = b.z - camZ, z = b.z
      if (size > 0 && (dz > half || dz < -half)) { dz -= Math.round(dz * invSize) * size; z = camZ + dz }
      // Distance from the camera to the block's stones, not its centre.
      const ex = Math.max(dx + b.minX, -dx - b.maxX, 0)
      const ez = Math.max(dz + b.minZ, -dz - b.maxZ, 0)
      const d2 = ex * ex + ez * ez
      const boulderFine = d2 < near * near
      const boulderCoarse = !boulderFine && d2 < Math.min(this.farSq, shoreBoulderMid(near) ** 2)
      const boulderFar = !boulderFine && !boulderCoarse && d2 < this.farSq
      const cobbleFine = d2 < SHORE_COBBLE_NEAR * SHORE_COBBLE_NEAR
      const cobbleCoarse = !cobbleFine && d2 < SHORE_COBBLE_FAR * SHORE_COBBLE_FAR
      for (const l of b.boulders) {
        l.fine.visible = boulderFine
        l.coarse.visible = boulderCoarse
        l.far!.visible = boulderFar
      }
      if (b.cobbles) {
        b.cobbles.fine.visible = cobbleFine
        b.cobbles.coarse.visible = cobbleCoarse
      }
      if ((boulderFine || boulderCoarse || boulderFar || cobbleFine || cobbleCoarse) && (b.group.position.x !== x || b.group.position.z !== z)) {
        b.group.position.set(x, 0, z)
        b.group.updateMatrix()
        b.group.updateMatrixWorld()
      }
    }
  }

  clear(): void {
    for (const b of this.blocks) {
      this.group.remove(b.group)
      for (const lods of b.cobbles ? [...b.boulders, b.cobbles] : b.boulders) {
        for (const mesh of [lods.fine, lods.coarse, lods.far]) mesh?.dispose()
      }
    }
    this.blocks = []
    this.stats = { boulders: 0, cobbles: 0, solid: 0, blocks: 0 }
    this.lastCamX = NaN
    this.lastShare = NaN
  }

  dispose(): void {
    this.clear()
    for (const g of this.boulderGeometries) { g.fine.dispose(); g.coarse.dispose(); g.far.dispose() }
    this.cobbleGeometries.fine.dispose()
    this.cobbleGeometries.coarse.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
