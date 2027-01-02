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
import { bakeGlassSteps, glassSources, type GlassSources } from './ember'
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
  shelf?: boolean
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
  yield
  const shapes: Span[][] = []
  let first = 0, vertex = 0
  for (const list of levels) {
    // An empty list refers to a site that keeps its current GPU range.
    if (!list.length) { shapes.push([]); continue }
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
    if (sources) yield* bakeGlassSteps(sources, size, sites[shapes.length - 1], firstVertex, vertex, position, normal, light)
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

const attributes = ['position', 'normal', 'fracture', 'ember'] as const

function copySpan(from: Packed, p: Span, to: Packed, vertex: number, first: number, upload: boolean) {
  for (const name of attributes) {
    const dst = to.geometry.getAttribute(name) as BufferAttribute
    const src = from.geometry.getAttribute(name)
    const stride = dst.itemSize
    dst.array.set(src.array.subarray(p.vertex * stride, p.end * stride), vertex * stride)
    if (upload) {
      dst.addUpdateRange(vertex * stride, (p.end - p.vertex) * stride)
      dst.needsUpdate = true
    }
  }
  for (let i = 0; i < p.count; i++) to.source[first + i] = from.source[p.first + i] - p.vertex + vertex
}

export type ShelfGround = () => { material: Material; clipmap: boolean }

/** All sites share positions and a single shadow draw. Select the caps
 * into one terrain draw so they can use the already bound ground pack. */
export class ObsidianDraw {
  private shapes: Span[][]
  private spare: Span[][] = []
  private levels: LodField
  private readonly colour: Selection
  private readonly shadow: Selection
  private readonly caps?: Selection
  private readonly fade?: BufferAttribute
  private readonly position: BufferAttribute
  private readonly frustum = new Frustum()
  private readonly box = new Box3()
  private readonly view = new Matrix4()
  readonly meshes: Mesh<BufferGeometry, Material>[]
  readonly stats = { triangles: 0, shadowTriangles: 0, draws: 0 }

  constructor(private sites: Bounds[], private packed: Packed, private readonly ground?: ShelfGround) {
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
    if (ground) {
      const caps = new BufferGeometry().setAttribute('position', this.position)
      this.caps = new Selection(source, caps, ground().material)
      this.caps.mesh.name = 'Obsidian launch lips'
      this.caps.mesh.receiveShadow = true
      this.meshes.push(this.caps.mesh)
      this.refreshGround()
    }
  }

  refreshGround() {
    if (!this.caps || !this.ground) return
    const mesh = this.caps.mesh
    const { material, clipmap } = this.ground()
    const g = mesh.geometry, shared = this.packed.geometry
    mesh.material = material
    mesh.userData.clipmapInset = clipmap ? 4 : 0
    // Match the ground vertex layout exactly to reuse its pipeline.
    if (clipmap) {
      g.deleteAttribute('normal').deleteAttribute('road').deleteAttribute('volcanic')
      g.setAttribute('insetFrame', shared.getAttribute('fracture'))
    } else {
      g.deleteAttribute('insetFrame')
      g.setAttribute('normal', shared.getAttribute('normal'))
      g.setAttribute('road', new BufferAttribute(new Float32Array(this.position.count).fill(1024), 1))
      g.setAttribute('volcanic', new BufferAttribute(new Float32Array(this.position.count).fill(1), 1))
    }
  }

  /** Sculpting normally changes only heights. A placed piece can also
   * hide a site, with the same ranges available again on undo. Reuse the
   * two meshes and update just the changed ranges in either case. */
  revise(sites: Bounds[], patch: Packed): ObsidianDraw {
    const kept = new Map(this.sites.map((s, i) => [s, this.shapes[i]]))
    const live = new Set(sites)
    const spare = this.spare.slice()
    this.sites.forEach((s, i) => { if (!live.has(s)) spare.push(this.shapes[i]) })
    const slots: Span[][] = []
    for (let i = 0; i < sites.length; i++) {
      const prior = kept.get(sites[i])
      if (prior) { slots.push(prior); continue }
      const list = patch.shapes[i]
      const found = spare.findIndex(a => a.length === list.length && list.every((p, j) =>
        p.count === a[j].count && p.end - p.vertex === a[j].end - a[j].vertex))
      // A new site or a newly exposed fall can require more space than
      // the original buffer held. Copy the surviving spans as they are.
      if (found < 0) return this.repack(sites, patch, kept)
      slots.push(spare.splice(found, 1)[0])
    }
    this.shapes = slots.map((slot, i) => slot.map((dest, j) => {
      const src = patch.shapes[i][j]
      if (!src) return dest
      copySpan(patch, src, this.packed, dest.vertex, dest.first, true)
      // A new identity tells both selections to refresh their indices.
      return { ...dest, dx: 0, dz: 0, fade: -1 }
    }))
    this.spare = spare
    if (this.sites.length !== sites.length) this.levels = new LodField(OBSIDIAN_LOD, sites.length)
    this.sites = sites
    this.packed.shapes = this.shapes
    return this
  }

  private repack(sites: Bounds[], patch: Packed, kept: Map<Bounds, Span[]>) {
    const lists = sites.map((s, i) => kept.get(s) ?? patch.shapes[i])
    let n = 0, m = 0
    for (const list of lists) for (const p of list) { n += p.end - p.vertex; m += p.count }
    const geometry = new BufferGeometry()
    for (const name of attributes) {
      const stride = this.packed.geometry.getAttribute(name).itemSize
      geometry.setAttribute(name, new BufferAttribute(new Float32Array(n * stride), stride))
    }
    const next: Packed = { geometry, source: n < 65535 ? new Uint16Array(m) : new Uint32Array(m), shapes: [] }
    let vertex = 0, first = 0
    next.shapes = lists.map((list, i) => list.map(p => {
      copySpan(kept.has(sites[i]) ? this.packed : patch, p, next, vertex, first, false)
      const end = vertex + p.end - p.vertex
      const span = { ...p, first, vertex, end, fade: 1 }
      vertex = end
      first += p.count
      return span
    }))
    return new ObsidianDraw(sites, next, this.ground)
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
    this.caps?.begin()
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
      if (s.shelf && this.caps) {
        // Both resolutions have the same deck. Never draw it twice.
        const cap = parts[mix < .5 ? from : k]
        this.wrap(cap, dx, dz)
        this.caps.add(cap)
      } else if (this.fade && mix < 1 && from !== k) {
        this.show(parts[from], dx, dz, lodFadeValue(mix, true))
        this.show(parts[k], dx, dz, lodFadeValue(mix, false))
      } else this.show(parts[k], dx, dz, 1)
    }
    this.stats.triangles = this.colour.finish() + (this.caps?.finish() ?? 0)
    this.stats.shadowTriangles = this.shadow.finish()
    this.stats.draws = Number(this.colour.mesh.visible) + Number(this.shadow.mesh.visible) + Number(!!this.caps?.mesh.visible)
  }

  dispose() {
    for (const mesh of this.meshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      if (mesh !== this.caps?.mesh) mesh.material.dispose()
      retire(mesh)
    }
  }
}
