import {
  Box3, BufferAttribute, BufferGeometry, type Camera, type Material, Matrix4, Mesh, MeshBasicNodeMaterial,
  Frustum, StreamDrawUsage,
} from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { qualityBudget, resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { applyCurve, horizonState, overHorizon } from '../../curve'
import { lodFadeValue } from '../../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind, solidMask } from '../../lod/lodTransitions'
import { freezeMatrix } from '../../staticMatrix'
import { PLANT_SHADOW_LAYER } from '../plantShadows'
import { bakeGlass, glassSources, type GlassSources } from './ember'
import type { Fall } from './falls'
import { bladeSurface } from './surface'

export const OBSIDIAN_LOD = registerLodKind({
  id: 'fire.obsidian', levels: ['fractures', 'facets', 'silhouette'], transition: 'dither', shadow: 'separate',
  reaches: () => {
    const quality = qualityBudget()
    return [125 * quality.detail, 365 * quality.detail]
  },
})

interface Span {
  first: number
  count: number
  vertex: number
  end: number
  fade: number
  dx: number
  dz: number
}

export interface Bounds {
  x: number
  z: number
  radius: number
  topY: number
  bottom: number
  fall?: Fall
}

/** As in OutcropBatch, the immutable index list describes the whole
 * world. Only rewrite the visible prefix when a site or a level changes. */
class Selection {
  readonly mesh: Mesh<BufferGeometry, Material>
  private previous: Span[] = []
  private n = 0
  private length = 0
  private dirty = false

  constructor(private readonly source: Uint16Array | Uint32Array, geometry: BufferGeometry, material: Material) {
    geometry.setIndex(new BufferAttribute(source instanceof Uint16Array ? new Uint16Array(source.length) : new Uint32Array(source.length), 1).setUsage(StreamDrawUsage))
    this.mesh = new Mesh(geometry, material)
    this.mesh.frustumCulled = false
    freezeMatrix(this.mesh)
  }

  begin() {
    this.n = this.length = 0
    this.dirty = false
  }

  add(span: Span) {
    if (this.dirty || this.previous[this.n] !== span) {
      this.dirty = true
      this.previous[this.n] = span
      const target = this.mesh.geometry.index!.array
      for (let i = 0; i < span.count; i++) target[this.length + i] = this.source[span.first + i]
    }
    this.n++
    this.length += span.count
  }

  finish() {
    this.previous.length = this.n
    const g = this.mesh.geometry
    if (this.dirty) {
      g.index!.addUpdateRange(0, this.length)
      g.index!.needsUpdate = true
    }
    this.mesh.visible = this.length > 0
    g.setDrawRange(0, this.length)
    return this.length / 3
  }
}

interface Packed {
  geometry: BufferGeometry
  source: Uint16Array | Uint32Array
  shapes: Span[][]
}

/** Copy each site's buffers straight into their final storage. Joining all
 * the index arrays through a temporary JS array held up a whole frame. */
export function* packObsidian(levels: BufferGeometry[][], sites: Bounds[], size: number, heat?: GlassSources): Generator<void, Packed> {
  let vertices = 0, indices = 0
  for (const list of levels) for (const part of list) {
    vertices += part.getAttribute('position').count
    indices += part.index!.count
  }
  const source = vertices < 65535 ? new Uint16Array(indices) : new Uint32Array(indices)
  const position = new Float32Array(vertices * 3), normal = new Float32Array(vertices * 3)
  const fracture = new Float32Array(vertices * 4)
  const light = new Float32Array(vertices)
  const sources = heat && glassSources(heat)
  const shapes: Span[][] = []
  let first = 0, vertex = 0
  for (const list of levels) {
    const firstVertex = vertex
    shapes.push(list.map(part => {
      const count = part.index!.count, end = vertex + part.getAttribute('position').count
      const span = { first, count, vertex, end, fade: 1, dx: 0, dz: 0 }
      position.set(part.getAttribute('position').array, 3 * vertex)
      normal.set(part.getAttribute('normal').array, 3 * vertex)
      fracture.set(part.getAttribute('fracture').array, 4 * vertex)
      const index = part.index!.array
      for (let i = 0; i < count; i++) source[first + i] = vertex + index[i]
      first += count
      vertex = end
      return span
    }))
    if (sources) bakeGlass(sources, size, sites[shapes.length - 1], firstVertex, vertex, position, normal, light)
    list.length = 0
    yield
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setAttribute('normal', new BufferAttribute(normal, 3))
  geometry.setAttribute('ember', new BufferAttribute(light, 1))
  geometry.setAttribute('fracture', new BufferAttribute(fracture, 4))
  return { geometry, source, shapes }
}

/** The shelves and every level of every blade share one opaque draw.
 * Shadows use their own index list on the same position buffer. */
export class ObsidianDraw {
  private readonly shapes: Span[][]
  private readonly levels: LodField
  private readonly colour: Selection
  private readonly shadow: Selection
  private readonly fade?: BufferAttribute
  private readonly position: BufferAttribute
  private readonly frustum = new Frustum()
  private readonly box = new Box3()
  private readonly view = new Matrix4()
  readonly meshes: Mesh<BufferGeometry, Material>[]
  readonly stats = { triangles: 0, shadowTriangles: 0, draws: 0 }

  constructor(private readonly sites: Bounds[], packed: Packed) {
    this.levels = new LodField(OBSIDIAN_LOD, sites.length)
    const masked = solidMask(resolvedQualityProfile() === 'mobile')
    const { geometry: g, source, shapes } = packed
    this.shapes = shapes
    this.position = g.getAttribute('position') as BufferAttribute
    if (masked) {
      this.fade = new BufferAttribute(new Float32Array(this.position.count).fill(1), 1).setUsage(StreamDrawUsage)
      g.setAttribute('lodFade', this.fade)
    }
    this.colour = new Selection(source, g, bladeSurface(masked, true))
    this.colour.mesh.name = 'Obsidian blades and shelves'
    this.colour.mesh.receiveShadow = true
    const material = new MeshBasicNodeMaterial()
    applyCurve(material)
    this.shadow = new Selection(source, new BufferGeometry().setAttribute('position', this.position), material)
    this.shadow.mesh.name = 'Obsidian shadows'
    this.shadow.mesh.layers.set(PLANT_SHADOW_LAYER)
    this.shadow.mesh.castShadow = true
    this.meshes = [this.colour.mesh, this.shadow.mesh]
  }

  private wrap(span: Span, dx: number, dz: number) {
    if (span.dx === dx && span.dz === dz) return
    const p = this.position
    for (let i = span.vertex; i < span.end; i++) {
      p.setXYZ(i, p.getX(i) + (dx - span.dx), p.getY(i), p.getZ(i) + (dz - span.dz))
    }
    span.dx = dx
    span.dz = dz
    p.addUpdateRange(3 * span.vertex, 3 * (span.end - span.vertex))
    p.needsUpdate = true
  }

  private show(span: Span, dx: number, dz: number, weight: number) {
    this.wrap(span, dx, dz)
    if (this.fade && span.fade !== weight) {
      this.fade.array.fill(weight, span.vertex, span.end)
      this.fade.addUpdateRange(span.vertex, span.end - span.vertex)
      this.fade.needsUpdate = true
      span.fade = weight
    }
    this.colour.add(span)
  }

  update(camera: Camera, size: number, distance: number, dt: number) {
    const eye = camera.position, sky = horizonState()
    const scale = lodViewFactor('fov' in camera ? Number(camera.fov) : 80)
    const reaches = OBSIDIAN_LOD.reaches()
    const budget = qualityBudget()
    this.frustum.setFromProjectionMatrix(this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    this.colour.begin()
    this.shadow.begin()
    this.levels.begin()
    for (let i = 0; i < this.sites.length; i++) {
      const s = this.sites[i], parts = this.shapes[i]
      const x = nearestImage(s.x, eye.x, size), z = nearestImage(s.z, eye.z, size)
      const dx = x - s.x, dz = z - s.z
      const d = Math.hypot(x - eye.x, z - eye.z)
      // A caster can stand behind the eye. Keep its level independent
      // of view direction, zoom and the handover in the colour pass.
      const range = Math.hypot(d, Math.max(0, eye.y - s.topY, s.bottom - eye.y))
      if (budget.shadows && range < 190 + s.radius + s.topY - s.bottom) {
        const caster = parts[1]
        this.wrap(caster, dx, dz)
        this.shadow.add(caster)
      }
      const r = s.radius + 5
      if (d > distance + r || overHorizon(x, z, r, s.topY + 2)) continue
      const far = Math.hypot(x - sky.x, z - sky.z) + r
      const drop = sky.invR > 0 ? Math.min(sky.R, 0.5 * sky.invR * far * far) : 0
      this.box.min.set(x - r, s.bottom - drop - 5, z - r)
      this.box.max.set(x + r, s.topY + 5, z + r)
      if (!this.frustum.intersectsBox(this.box)) continue
      const metric = range * scale / (s.radius / 40)
      const k = Math.min(parts.length - 1, this.levels.step(i, metric, dt, reaches))
      const from = Math.min(parts.length - 1, this.levels.from[i])
      const mix = this.levels.mix[i]
      if (this.fade && mix < 1 && from !== k) {
        this.show(parts[from], dx, dz, lodFadeValue(mix, true))
        this.show(parts[k], dx, dz, lodFadeValue(mix, false))
      } else this.show(parts[k], dx, dz, 1)
    }
    this.stats.triangles = this.colour.finish()
    this.stats.shadowTriangles = this.shadow.finish()
    this.stats.draws = Number(this.colour.mesh.visible) + Number(this.shadow.mesh.visible)
  }

  dispose() {
    for (const mesh of this.meshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.material.dispose()
      retire(mesh)
    }
  }
}
