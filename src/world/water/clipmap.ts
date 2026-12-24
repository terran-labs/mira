/**
 * A geometry clipmap for liquid that stretches to the horizon: nested square rings round the
 * camera, each with cells twice the size of the ring inside it.
 *
 * Why: waves only look like waves if the mesh under them is fine enough to carry them, four
 * cells to a wavelength at least. A grid over the whole tile has the same cell everywhere, so
 * on a 4 km planet it cannot draw a 36 m swell, while the water at your wheels and the water
 * at the horizon are drawn at the same density. Here resolution follows distance instead: at
 * High a wave of length L is geometry out to about 8 L from the camera, on any size of planet,
 * for about a third of the vertices the tile grid used.
 *
 * Layout. Every level is the same (N + 1)^2 grid of vertices, stored as integer cell indices
 * -N/2..N/2 in x and z, so one vertex buffer serves every level. Level l has cell `base * 2^l`
 * and its centre snaps to two of its own cells, so a vertex only ever moves by whole wave
 * samples (no swimming). The finer level's square then always lies on the coarser level's grid
 * lines, offset from its centre by -1, 0 or 1 coarse cells per axis; the coarser level leaves
 * that square out with one of nine prebuilt index buffers.
 *
 * Seams. Over the outer quarter of each level its odd vertices slide onto their even
 * neighbours (`morph`), so at the edge it has exactly the coarser level's vertices and the two
 * meet without cracks. The same morph widens the cell used to fade out waves too short for the
 * mesh, so both sides of a seam keep the same components.
 */
import * as THREE from 'three/webgpu'
import { clamp, float, fract, positionGeometry, uniform, vec2 } from 'three/tsl'
import { retire } from '../../core/retire'
import { type Steps, finishSteps } from '../../core/steps'
import { resolvedQualityProfile } from '../../core/quality'
import { IceShore, iceShoreAttribute } from '../terrain/iceShore'
import type { HeightSampler } from '../terrain/sampler'

/** Cells per side of every level. A multiple of 8 keeps the hole and the morph on even cells. */
export interface ClipmapLayout { cells: number; base: number; levels: number }

/**
 * Clipmap per quality level (0 Minimal .. 5 Ultra): cell at the camera and ring count.
 * The outermost ring reaches `cells / 2 * base * 2^(levels - 1)` from the camera; every layout
 * reaches at least 8 km, past the fog and over the horizon of every planet.
 */
export const CLIPMAP_LAYOUTS: readonly ClipmapLayout[] = [
  { cells: 32, base: 2, levels: 9 },
  { cells: 48, base: 1, levels: 10 },
  { cells: 64, base: 1, levels: 9 },
  { cells: 64, base: 0.5, levels: 10 },
  { cells: 64, base: 0.5, levels: 10 },
  { cells: 64, base: 0.25, levels: 11 },
]

/**
 * Mobile clipmap budgets: same >8 km horizon reach with ~2.8x fewer water vertices at High/Cinematic
 * (fragment normals carry all fine wave detail on phone screens).
 */
export const MOBILE_CLIPMAP_LAYOUTS: readonly ClipmapLayout[] = [
  { cells: 32, base: 2, levels: 9 },
  { cells: 32, base: 1.5, levels: 10 },
  { cells: 32, base: 1, levels: 10 },
  { cells: 32, base: 1, levels: 10 },
  { cells: 40, base: 0.8, levels: 10 },
  { cells: 48, base: 0.75, levels: 10 },
]

export function clipmapLayoutFor(level: number): ClipmapLayout {
  const table = resolvedQualityProfile() === 'mobile' ? MOBILE_CLIPMAP_LAYOUTS : CLIPMAP_LAYOUTS
  return table[Math.max(0, Math.min(5, Math.round(level)))]
}

/** The most rings this level or any below it draws: what `Clipmap` keeps, so a step down needs no new mesh. */
export function clipmapRingsUpTo(level: number): number {
  let rings = 0
  for (let l = 0; l <= Math.max(0, Math.min(5, Math.round(level))); l++) rings = Math.max(rings, clipmapLayoutFor(l).levels)
  return rings
}

/** Distance from the camera to the outer edge of the outermost ring, metres. */
export const clipmapReach = (l: ClipmapLayout) => (l.cells / 2) * l.base * 2 ** (l.levels - 1)

/** Vertices drawn for a layout: the full inner level and every ring. */
export function clipmapVertices(l: ClipmapLayout): number {
  return (l.cells + 1) ** 2 * l.levels
}

/**
 * Shortest wave the clipmap draws as geometry at distance `d` from the camera, metres: four
 * cells of the level that covers that distance.
 */
export function shortestGeometricWave(l: ClipmapLayout, d: number): number {
  let cell = l.base
  for (let i = 0; i < l.levels - 1 && Math.abs(d) > (l.cells / 2) * cell * 0.75; i++) cell *= 2
  return 4 * cell
}

/**
 * Index buffer for a level: every cell of the (cells x cells) grid except the square
 * [ox - cells/4, ox + cells/4] x [oz - cells/4, oz + cells/4] (in this level's cells), which
 * the finer level covers. `hole` false keeps every cell (the innermost level).
 */
export function clipmapIndices(cells: number, ox: number, oz: number, hole: boolean): number[] {
  const h = cells * 0.5
  const q = cells * 0.25
  const row = cells + 1
  const holeMinX = ox - q
  const holeMaxX = ox + q - 1
  const holeMinZ = oz - q
  const holeMaxZ = oz + q - 1
  const skipMinX = Math.max(-h, holeMinX)
  const skipMaxX = Math.min(h - 1, holeMaxX)
  const skipMinZ = Math.max(-h, holeMinZ)
  const skipMaxZ = Math.min(h - 1, holeMaxZ)
  const skipped = hole && skipMaxX >= skipMinX && skipMaxZ >= skipMinZ
    ? (skipMaxX - skipMinX + 1) * (skipMaxZ - skipMinZ + 1)
    : 0
  const index = new Array<number>((cells * cells - skipped) * 6)
  let w = 0
  for (let iz = -h; iz < h; iz++) {
    const inHoleZ = hole && iz >= holeMinZ && iz <= holeMaxZ
    const rowBase = (iz + h) * row
    for (let ix = -h; ix < h; ix++) {
      if (inHoleZ && ix >= holeMinX && ix <= holeMaxX) continue
      const a = rowBase + (ix + h)
      const b = a + row
      // Alternate the diagonal so long rows do not all lean one way.
      if ((ix + iz) & 1) {
        index[w] = a; index[w + 1] = b; index[w + 2] = a + 1
        index[w + 3] = a + 1; index[w + 4] = b; index[w + 5] = b + 1
      } else {
        index[w] = a; index[w + 1] = b; index[w + 2] = b + 1
        index[w + 3] = a; index[w + 4] = b + 1; index[w + 5] = a + 1
      }
      w += 6
    }
  }
  return index
}

/** The shared vertex buffer: integer cell indices in x and z, y zero. */
function gridPositions(cells: number): THREE.Float32BufferAttribute {
  const h = cells * 0.5
  const side = cells + 1
  const out = new Float32Array(side * side * 3)
  let w = 0
  for (let iz = -h; iz <= h; iz++) {
    for (let ix = -h; ix <= h; ix++) {
      out[w] = ix
      out[w + 2] = iz
      w += 3
    }
  }
  return new THREE.Float32BufferAttribute(out, 3)
}

/** Per-object data the vertex stage reads: this level's cell size and reciprocal half cell count. */
interface LevelData { cell: number; half: number; invHalf: number }
const levelData = (object: THREE.Object3D | undefined | null): LevelData | undefined => (object?.userData as { clipmap?: LevelData } | undefined)?.clipmap

/**
 * Node helpers for a material drawn on clipmap levels. Nothing is baked into the graph, so a
 * quality change that swaps the layout reuses the same material. `cell` is the drawn level's cell size,
 * set per object as it renders; `grid` the morphed cell index; `world` the morphed world xz.
 * `fadeCell` is the cell size to judge drawable wavelengths by (it doubles across the morph).
 */
export function clipmapNodes() {
  // Pack (cell, invHalf, centre.x, centre.z) into one vec4 uniform to cut 3 per-ring onObjectUpdate callbacks to 1.
  const packed = new THREE.Vector4(1, 1 / 32, 0, 0)
  let lastObj: THREE.Object3D | null | undefined = null
  let lastData: LevelData | undefined
  const clip = uniform(packed).onObjectUpdate(({ object }) => {
    if (object !== lastObj) { lastObj = object; lastData = levelData(object) }
    return packed.set(lastData?.cell ?? 1, lastData?.invHalf ?? (1 / 32), object?.position.x ?? 0, object?.position.z ?? 0)
  })
  const cell = clip.x
  const invHalf = clip.y
  const g = positionGeometry.xz
  const edge = g.x.abs().max(g.y.abs()).mul(invHalf)
  const mt = clamp(edge.sub(0.75).mul(1 / 0.22), 0, 1).toVar()
  const morph = mt.mul(mt).mul(float(3).sub(mt.mul(2))).toVar()
  // Odd indices slide toward the even neighbour below (fract(g/2) is 0.5 for odd, 0 for even).
  const grid = g.sub(fract(g.mul(0.5)).mul(morph.mul(2)))
  const local = grid.mul(cell).toVar()
  const world = vec2(clip.z, clip.w).add(local).toVar()
  const fadeCell = cell.mul(float(1).add(morph)).toVar()
  return { cell, local, world, fadeCell, morph }
}

/** [level][variant]: variant = (ox + 1) * 3 + (oz + 1). Level 0 has one. */
export interface PreparedRings { layout: ClipmapLayout; geometries: THREE.BufferGeometry[][] }

/**
 * The meshes. One per level, sharing a vertex buffer, each swapping between nine index
 * buffers as the finer level's square moves inside it. `update` re-centres on the camera.
 */
export class Clipmap {
  readonly group = new THREE.Group()
  layout!: ClipmapLayout
  private readonly meshes: THREE.Mesh[] = []
  /** [level][variant]: variant = (ox + 1) * 3 + (oz + 1). Level 0 has one. */
  private geometries: THREE.BufferGeometry[][] = []
  private lastSnapX!: Float64Array
  private lastSnapZ!: Float64Array
  private lastSnapY!: Float64Array
  private _material: THREE.Material
  private _renderOrder = 0
  private lastMinGround: ((cx: number, cz: number, halfExtent: number) => number) | undefined
  private lastInX = Number.NaN
  private lastInZ = Number.NaN
  private lastInY = Number.NaN
  private readonly outerOut = { x: 0, z: 0, half: 0 }
  private iceGround?: HeightSampler
  private shore?: IceShore

  /** Only frozen rings need shore data. All nine index variants of one level
   * share its field. Different levels have different centres and cell sizes. */
  setIceGround(ground?: HeightSampler) {
    if (ground === this.iceGround) return
    this.iceGround = ground
    this.shore = undefined
    if (!ground) return
    let offshore: THREE.BufferAttribute | undefined
    for (let l = 0; l < this.geometries.length; l++) {
      const variants = this.geometries[l], p = variants[0].getAttribute('position')
      if (!variants[0].hasAttribute('iceShore')) {
        const a = this.layout.base * 2 ** l <= 4 ? iceShoreAttribute(p.count) : (offshore ??= iceShoreAttribute(p.count))
        for (const g of variants) g.setAttribute('iceShore', a)
      }
      if (Number.isFinite(this.lastSnapY[l])) this.bakeIceRing(l, this.lastSnapX[l], this.lastSnapZ[l], this.lastSnapY[l])
    }
  }

  private bakeIceRing(level: number, cx: number, cz: number, y: number) {
    const cell = this.layout.base * 2 ** level
    if (!this.iceGround || cell > 4) return
    if (this.shore?.level !== y) this.shore = new IceShore(this.iceGround, y)
    const g = this.geometries[level][0], p = g.getAttribute('position')
    const out = g.getAttribute('iceShore') as THREE.BufferAttribute
    const invHalf = 2 / this.layout.cells
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i)
      // Match clipmapNodes, including the slide of negative odd grid indices.
      const t = Math.min(1, Math.max(0, (Math.max(Math.abs(x), Math.abs(z)) * invHalf - 0.75) / 0.22))
      const m = t * t * (3 - 2 * t)
      this.shore.writeSea(out.array as Int16Array, i, cx + (x - (x & 1) * m) * cell, cz + (z - (z & 1) * m) * cell)
    }
    out.needsUpdate = true
  }

  constructor(layout: ClipmapLayout, material: THREE.Material, private readonly ringsKept = 0) {
    this._material = material
    this.group.name = 'liquid-clipmap'
    this.take(finishSteps(Clipmap.prepare(layout)))
  }

  /**
   * A layout's geometry, made in steps. Every ring shares one vertex buffer and nine index buffers:
   * only the ring's bounds differ.
   */
  static *prepare(layout: ClipmapLayout): Steps<PreparedRings> {
    const positions = gridPositions(layout.cells)
    // Shared settled-water vertex attributes (~108 KB total across all clipmap rings and hole
    // variants) so Ocean, horizon apron, and Inland water share one vertex layout and one 166 KB
    // GPURenderPipeline. Distinct BufferAttributes/arrays keep separate WebGPU vertex buffer slots
    // matching buildRiverSurface/buildStillSurface.
    const vCount = positions.count
    const flowZero = new THREE.BufferAttribute(new Float32Array(vCount), 1)
    const slopeZero = new THREE.BufferAttribute(new Float32Array(vCount), 1)
    const churnZero = new THREE.BufferAttribute(new Float32Array(vCount), 1)
    const zero2 = new THREE.BufferAttribute(new Float32Array(vCount * 2), 2)
    const ones2 = new THREE.BufferAttribute(new Float32Array(vCount * 2).fill(1), 2)
    const far1 = new THREE.BufferAttribute(new Float32Array(vCount).fill(1e4), 1)
    const index = (ox: number, oz: number, hole: boolean) => {
      // Never more than 65 x 65 vertices.
      return new THREE.BufferAttribute(new Uint16Array(clipmapIndices(layout.cells, ox, oz, hole)), 1)
    }
    yield
    const whole = index(-1, -1, false), holed: THREE.BufferAttribute[] = []
    for (let v = 0; v < 9; v++) { yield; holed.push(index(((v / 3) | 0) - 1, (v % 3) - 1, true)) }
    yield
    const geometries: THREE.BufferGeometry[][] = []
    for (let l = 0; l < layout.levels; l++) {
      const variants: THREE.BufferGeometry[] = []
      const radius = layout.cells * 0.5 * layout.base * 2 ** l * 1.5 + 10
      for (const indices of l === 0 ? [whole] : holed) {
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', positions)
        geometry.setAttribute('uv', zero2)
        geometry.setAttribute('flowSpeed', flowZero)
        geometry.setAttribute('slope', slopeZero)
        geometry.setAttribute('churn', churnZero)
        geometry.setAttribute('edge', far1)
        geometry.setAttribute('confluence', ones2)
        geometry.setIndex(indices)
        // Displacement is in the vertex shader: give culling a sphere round the whole level.
        geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius)
        variants.push(geometry)
      }
      geometries.push(variants)
    }
    return { layout, geometries }
  }

  /**
   * Wear another layout on the meshes there are. The renderer keeps what it holds for each mesh, its
   * shader included; a new mesh made it look the shader up again, and sometimes build it, in view (#1034).
   * The caller re-centres it (`update`) before the next draw.
   */
  take({ layout, geometries }: PreparedRings): void {
    const old = this.geometries
    this.layout = layout
    this.geometries = geometries
    this.lastSnapX = new Float64Array(layout.levels).fill(Number.NaN)
    this.lastSnapZ = new Float64Array(layout.levels).fill(Number.NaN)
    this.lastSnapY = new Float64Array(layout.levels).fill(Number.NaN)
    this.lastInX = this.lastInZ = this.lastInY = Number.NaN
    const cullLimit = clipmapReach(layout) * 0.125
    const halfCells = layout.cells * 0.5, invHalf = 2 / layout.cells
    for (let l = 0; l < Math.max(layout.levels, this.ringsKept, this.meshes.length); l++) {
      const at = Math.min(l, layout.levels - 1), cell = layout.base * 2 ** at
      let mesh = this.meshes[l]
      if (mesh) mesh.geometry = geometries[at][0]
      else {
        mesh = new THREE.Mesh(geometries[at][0], this._material)
        mesh.name = `liquid-clipmap-${l}`
        mesh.renderOrder = this._renderOrder
        mesh.userData.clipmap = {}
        this.meshes.push(mesh)
        this.group.add(mesh)
      }
      // Changed in place: the material's per-object uniform holds on to this record.
      Object.assign(mesh.userData.clipmap, { cell, half: halfCells, invHalf } satisfies LevelData)
      // Outer levels are as big as the world: never culled.
      mesh.frustumCulled = halfCells * cell < cullLimit
      mesh.visible = l < layout.levels
    }
    for (const variants of old) for (const g of variants) g.dispose()
    const ice = this.iceGround
    if (ice) { this.iceGround = undefined; this.setIceGround(ice) }
  }

  /** Rings this layout has no use for but a lower level's has, to be drawn once behind a cover (`ringsKept`). */
  get spareRings(): readonly THREE.Mesh[] { return this.meshes.slice(this.layout.levels) }

  get renderOrder(): number {
    return this._renderOrder
  }

  set renderOrder(order: number) {
    if (order === this._renderOrder) return
    this._renderOrder = order
    for (let i = 0; i < this.meshes.length; i++) this.meshes[i].renderOrder = order
  }

  get material(): THREE.Material {
    return this._material
  }

  set material(m: THREE.Material) {
    if (m === this._material) return
    this._material = m
    for (let i = 0; i < this.meshes.length; i++) {
      if (this.meshes[i].material !== m) this.meshes[i].material = m
    }
  }

  /**
   * Centre every level on (x, z) at height `y`. Returns the outermost level's centre.
   * When `minGround` is supplied, inner rings strictly buried beneath opaque land (`minGround > y + 8`)
   * are hidden to skip underground wave vertex work while keeping the outer ring visible.
   */
  update(
    x: number,
    z: number,
    y: number,
    minGround?: (cx: number, cz: number, halfExtent: number) => number,
  ): { x: number; z: number; half: number } {
    if (!Number.isFinite(x + z + y)) return this.outerOut
    const groundChanged = minGround !== this.lastMinGround
    if (!groundChanged && x === this.lastInX && z === this.lastInZ && y === this.lastInY) return this.outerOut
    this.lastInX = x; this.lastInZ = z; this.lastInY = y
    this.lastMinGround = minGround
    const { base, levels, cells } = this.layout
    const halfCells = cells * 0.5
    let fx = 0
    let fz = 0
    let prevMoved = false
    let cell = base
    let invCell = 1 / base
    for (let l = 0; l < levels; l++) {
      const twoCell = 2 * cell
      const invTwoCell = 0.5 * invCell
      const cx = Math.round(x * invTwoCell) * twoCell
      const cz = Math.round(z * invTwoCell) * twoCell
      const mesh = this.meshes[l]
      const moved = cx !== this.lastSnapX[l] || cz !== this.lastSnapZ[l] || y !== this.lastSnapY[l]
      if (moved) {
        mesh.position.set(cx, y, cz)
        this.lastSnapX[l] = cx
        this.lastSnapZ[l] = cz
        this.lastSnapY[l] = y
        if (this.iceGround) this.bakeIceRing(l, cx, cz, y)
      }
      if (l > 0 && (moved || prevMoved)) {
        // Where the finer level sits inside this one, in this level's cells.
        const ox = Math.round((fx - cx) * invCell)
        const oz = Math.round((fz - cz) * invCell)
        const geometry = this.geometries[l][(ox + 1) * 3 + (oz + 1)]
        if (mesh.geometry !== geometry) mesh.geometry = geometry
      }
      if (minGround && l < levels - 1) {
        if (moved || groundChanged) {
          const want = minGround(cx, cz, halfCells * cell) <= y + 8
          if (mesh.visible !== want) mesh.visible = want
        }
      } else if (!mesh.visible) {
        mesh.visible = true
      }
      fx = cx
      fz = cz
      prevMoved = moved
      cell *= 2
      invCell *= 0.5
    }
    this.outerOut.x = fx
    this.outerOut.z = fz
    this.outerOut.half = halfCells * (cell * 0.5)
    return this.outerOut
  }

  get vertexCount(): number { return clipmapVertices(this.layout) }

  dispose(): void {
    for (let l = 0; l < this.geometries.length; l++) {
      const variants = this.geometries[l]
      for (let v = 0; v < variants.length; v++) variants[v].dispose()
    }
    this.group.removeFromParent()
    retire(this.group)
  }
}
