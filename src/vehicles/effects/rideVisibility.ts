import * as T from 'three/webgpu'
import { float, length, materialOpacity, mix, screenUV, smoothstep, uniform, vec2 } from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import { retire } from '../../core/retire'
import { applyCurve } from '../../world/curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../world/water/acrossSurface'
import { arrivalSilhouette, rideAuthoredMaterials } from './arrivalLook'

export const rideVehicleVisibility = defineParam<number>({
  id: 'camera.rideVehicleVisibility', label: 'Ride vehicle visibility (%)', group: 'Camera',
  scope: 'client', default: 100, min: 0, max: 100, step: 1,
})

/**
 * Issue 653. How see-through the local vehicle's surfaces are in ride view, by where they fall in
 * the frame: `rideCentreClear` at the centre, where the vehicle blocks the view, easing out to
 * `rideEdgeClear` at the frame's edge. The falloff is an ellipse fitted to the frame, so it works
 * the same in portrait. Both are percentages of transparency on top of the visibility above.
 */
export const rideCentreClear = defineParam<number>({
  id: 'camera.rideCentreClear', label: 'Ride view: see-through at the centre of the frame (%)', group: 'Camera',
  scope: 'client', default: 0, betaDefault: 70, min: 0, max: 100, step: 1,
})
export const rideEdgeClear = defineParam<number>({
  id: 'camera.rideEdgeClear', label: 'Ride view: see-through at the edge of the frame (%)', group: 'Camera',
  scope: 'client', default: 0, betaDefault: 10, min: 0, max: 100, step: 1,
})

const storagePrefix = 'mira.camera.rideVehicleVisibility.'

/** The registry row follows the local vehicle; each vehicle kind keeps its own value. */
export class RideVisibilityPreference {
  private kind: string | undefined
  private loading = false
  private readonly values = new Map<string, number>()
  private readonly unsubscribe = params.onChange((id, value) => {
    if (id !== rideVehicleVisibility.def.id || !this.kind || this.loading || typeof value !== 'number') return
    this.values.set(this.kind, value)
    try { localStorage.setItem(storagePrefix + this.kind, String(value)) } catch { /* Storage is optional. */ }
  })

  select(kind: string | undefined): void {
    if (kind === this.kind) return
    this.kind = kind
    let value = kind ? this.values.get(kind) : undefined
    if (kind && value === undefined) {
      try {
        const raw = localStorage.getItem(storagePrefix + kind)
        const saved = raw === null || raw.trim() === '' ? NaN : Number(raw)
        if (Number.isFinite(saved) && saved >= 0 && saved <= 100) value = saved
      } catch { /* Storage is optional. */ }
    }
    this.loading = true
    try { params.set(rideVehicleVisibility.def.id, value ?? rideVehicleVisibility.def.default) }
    finally { this.loading = false }
  }

  dispose(): void { this.unsubscribe() }
}

/**
 * The solid's opacity and the wireframe's, for a ride visibility in percent (issue 653). From 100
 * down the vehicle's own surfaces simply grow see-through, evenly. Below 50% a clean wireframe of
 * its feature edges comes up as the solid goes, strongest near 10%; at exactly 0 nothing is drawn
 * (the camera hides the vehicle there). No materialization look at any value.
 */
export function rideVisibilityMix(percent: number): { solid: number; wire: number } {
  const p = T.MathUtils.clamp(percent, 0, 100)
  const smooth = (e0: number, e1: number, x: number) => { const t = T.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t) }
  return { solid: p / 100, wire: (1 - smooth(10, 50, p)) * smooth(0, 5, p) }
}

/** Faces meeting at more than this angle draw an edge; so do open boundaries. Seams of one smooth surface do not. */
const FEATURE_ANGLE = 35
/** Instanced parts with more instances than this (a track's belt links) get no wire. */
const MAX_WIRED_INSTANCES = 12
const featureCache = new WeakMap<T.BufferGeometry, T.BufferAttribute | null>()

/**
 * The index pairs of a geometry's feature edges (issue 653): where its faces meet at a sharp angle,
 * and its open boundaries. Read from the generated mesh itself, once per geometry. Vertices split
 * for normals or UVs are joined by position, so a smooth surface draws no seams. The pairs index the
 * geometry's own positions, so a mesh that deforms (the buggy's wings) moves its wire with it.
 */
export function featureEdges(geometry: T.BufferGeometry, angle = FEATURE_ANGLE): T.BufferAttribute | null {
  if (featureCache.has(geometry)) return featureCache.get(geometry)!
  const position = geometry.attributes.position as T.BufferAttribute | undefined
  let result: T.BufferAttribute | null = null
  if (position && position.count >= 3) {
    const index = geometry.index
    const triangles = (index ? index.count : position.count) / 3
    const at = (k: number) => index ? index.getX(k) : k
    // One id per distinct position.
    const ids = new Int32Array(position.count)
    const byPosition = new Map<string, number>()
    for (let i = 0; i < position.count; i++) {
      const key = `${Math.round(position.getX(i) * 1e4)},${Math.round(position.getY(i) * 1e4)},${Math.round(position.getZ(i) * 1e4)}`
      let id = byPosition.get(key)
      if (id === undefined) byPosition.set(key, id = byPosition.size)
      ids[i] = id
    }
    const ids2 = byPosition.size
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), n = new T.Vector3()
    const normals = new Float32Array(triangles * 3)
    // Per edge: its first face, the face across it (-1 none, -2 two or more), and its index pair.
    const edges = new Map<number, { f0: number; f1: number; i: number; j: number }>()
    for (let t = 0; t < triangles; t++) {
      const v = [at(3 * t), at(3 * t + 1), at(3 * t + 2)]
      a.fromBufferAttribute(position, v[0]); b.fromBufferAttribute(position, v[1]); c.fromBufferAttribute(position, v[2])
      n.subVectors(c, b).cross(a.sub(b))
      const area = n.length()
      if (!(area > 1e-12)) continue
      n.multiplyScalar(1 / area)
      normals[3 * t] = n.x; normals[3 * t + 1] = n.y; normals[3 * t + 2] = n.z
      for (let e = 0; e < 3; e++) {
        const i = v[e], j = v[(e + 1) % 3], p = ids[i], q = ids[j]
        if (p === q) continue
        const key = p < q ? p * ids2 + q : q * ids2 + p
        const edge = edges.get(key)
        if (!edge) edges.set(key, { f0: t, f1: -1, i, j })
        else edge.f1 = edge.f1 === -1 ? t : -2
      }
    }
    const cos = Math.cos(T.MathUtils.degToRad(angle))
    const pairs: number[] = []
    for (const e of edges.values()) {
      if (e.f1 === -2) continue
      if (e.f1 >= 0) {
        const d = normals[3 * e.f0] * normals[3 * e.f1] + normals[3 * e.f0 + 1] * normals[3 * e.f1 + 1] + normals[3 * e.f0 + 2] * normals[3 * e.f1 + 2]
        if (d > cos) continue
      }
      pairs.push(e.i, e.j)
    }
    if (pairs.length) result = new T.BufferAttribute(position.count > 65535 ? new Uint32Array(pairs) : new Uint16Array(pairs), 1)
  }
  featureCache.set(geometry, result)
  return result
}

type MaterialSet = T.Material | T.Material[]
type RideTarget = { object: T.Object3D; colors: { accent: T.ColorRepresentation; body: T.ColorRepresentation } }
interface Part {
  source: T.Mesh
  original: MaterialSet
  fade: MaterialSet
  /** A hidden copy wearing the faded material, so the warm-up compiles it under cover. */
  warm: T.Mesh
  /** The feature-edge wire: one per instance of an instanced mesh. */
  wires: T.LineSegments[]
  solidLayers?: number
}

export class RideVehicleLook {
  private readonly alpha = uniform(1)
  private readonly wireAlpha = uniform(0)
  private readonly centreClear = uniform(0)
  private readonly edgeClear = uniform(0)
  private readonly fades = new Map<T.Material, T.Material>()
  private readonly parts = new Map<T.Mesh, Part>()
  private readonly retireQueue: T.Object3D[] = []
  private wireMaterial?: T.LineBasicNodeMaterial
  private target?: RideTarget
  private applied = false
  private readonly instance = new T.Matrix4()

  select(target: RideTarget | undefined): void {
    if (target?.object === this.target?.object) { this.target = target; return }
    this.restore()
    for (const part of this.parts.values()) this.removePart(part)
    this.parts.clear()
    if (this.retireQueue.length) {
      retire(...this.retireQueue)
      this.retireQueue.length = 0
    }
    for (const fade of this.fades.values()) fade.dispose()
    this.fades.clear()
    this.target = target
  }

  /**
   * How much of a surface shows at a point of the frame: the visibility's share, less the
   * vignette's transparency, which runs from the centre's value to the edge's across an ellipse
   * fitted to the frame (so a portrait phone gets the same falloff).
   */
  private visibleNode() {
    const r = length(screenUV.sub(.5).mul(vec2(2, 2))).min(1)
    const clear = mix(this.centreClear, this.edgeClear, smoothstep(0, 1, r))
    return this.alpha.mul(float(1).sub(clear))
  }

  private fadeMaterial(original: T.Material): T.Material {
    let fade = this.fades.get(original)
    if (fade) return fade
    fade = original.clone()
    fade.transparent = true
    fade.depthWrite = false
    fade.forceSinglePass = true
    // Curve hooks are own properties and Material.clone copies only Three's declared fields.
    const curve = original as T.Material & { curved?: boolean; curveBatch?: Parameters<typeof applyCurve>[1] }
    if (curve.curved) applyCurve(fade, curve.curveBatch)
    if (fade instanceof T.NodeMaterial) {
      const opacity = fade.opacityNode as T.Node<'float'> | null
      fade.opacityNode = float(opacity ?? materialOpacity).mul(this.visibleNode())
    }
    this.fades.set(original, fade)
    return fade
  }

  /** The thin wire every vehicle shares in ride view: its accent colour, see-through, one pixel wide. */
  private wire(): T.LineBasicNodeMaterial {
    if (!this.wireMaterial) {
      const m = new T.LineBasicNodeMaterial({ transparent: true, depthWrite: false })
      m.opacityNode = this.wireAlpha
      m.forceSinglePass = true
      applyCurve(m)
      this.wireMaterial = m
    }
    return this.wireMaterial
  }

  private addPart(source: T.Mesh): Part {
    const original = source.material
    const fade = Array.isArray(original) ? original.map(m => this.fadeMaterial(m)) : this.fadeMaterial(original)
    const warm = arrivalSilhouette(source, Array.isArray(fade) ? fade[0] : fade)
    warm.material = fade
    warm.userData = { ...source.userData, arrivalGhost: true }
    warm.visible = false
    warm.frustumCulled = false
    source.add(warm)
    const wires: T.LineSegments[] = []
    const entries = Array.isArray(original) ? original : [original]
    // Opaque surfaces get a wire; glass, lamps and flames only fade.
    const instanced = source as T.InstancedMesh
    const count = instanced.isInstancedMesh ? instanced.instanceMatrix.count : 1
    // A batch of many small parts (a track's belt links) would be noise, not an outline: it only fades.
    const edges = count <= MAX_WIRED_INSTANCES && entries.some(m => m.visible && !m.transparent) ? featureEdges(source.geometry) : null
    if (edges) {
      const geometry = new T.BufferGeometry()
      geometry.setAttribute('position', source.geometry.attributes.position)
      geometry.setIndex(edges)
      for (let k = 0; k < count; k++) {
        const line = new T.LineSegments(geometry, this.wire())
        line.userData = { arrivalGhost: true }
        line.visible = false
        line.frustumCulled = false
        line.renderOrder = 6
        line.castShadow = line.receiveShadow = false
        if (instanced.isInstancedMesh) line.matrixAutoUpdate = false
        source.add(line)
        wires.push(line)
      }
    }
    return { source, original, fade, warm, wires }
  }

  private removePart(part: Part): void {
    part.warm.removeFromParent()
    this.retireQueue.push(part.warm)
    for (const wire of part.wires) {
      unregisterAcrossWater(wire)
      wire.removeFromParent()
      this.retireQueue.push(wire)
    }
  }

  private refresh(): void {
    const root = this.target?.object
    if (!root) return
    const live = new Set<T.Mesh>()
    root.traverse(object => {
      const mesh = object as T.Mesh
      if (!mesh.isMesh || mesh.userData.arrivalGhost) return
      live.add(mesh)
      const part = this.parts.get(mesh)
      if (part) {
        const materialMatches = mesh.material === part.original || mesh.material === part.fade
        if (materialMatches && mesh.geometry === part.warm.geometry) return
        this.restorePart(part)
        this.removePart(part)
      }
      this.parts.set(mesh, this.addPart(mesh))
    })
    for (const [mesh, part] of this.parts) {
      if (live.has(mesh)) continue
      this.restorePart(part)
      this.removePart(part)
      this.parts.delete(mesh)
    }
    if (this.retireQueue.length) {
      retire(...this.retireQueue)
      this.retireQueue.length = 0
    }
  }

  /**
   * Every faded surface and wire, for the covered warm-up and the settings veil: nothing is built
   * in view. The wires are lines, which the warm-up exposes like any other object.
   */
  *precompileMeshes(): Iterable<T.Mesh> {
    this.refresh()
    for (const part of this.parts.values()) {
      yield part.warm
      for (const wire of part.wires) yield wire as unknown as T.Mesh
    }
  }

  apply(percent: number): void {
    const centre = rideCentreClear.value / 100, edge = rideEdgeClear.value / 100
    if (!this.target || (percent >= 100 && centre <= 0 && edge <= 0)) { this.restore(); return }
    this.refresh()
    this.applied = true
    const { solid, wire } = rideVisibilityMix(percent)
    this.alpha.value = solid
    this.wireAlpha.value = wire * .85
    this.centreClear.value = centre
    this.edgeClear.value = edge
    if (this.wireMaterial) this.wireMaterial.color.set(this.target.colors.accent).lerp(WHITE, .35)
    for (const part of this.parts.values()) {
      const { source, original, fade, wires } = part
      if (solid > 0) {
        const originals = Array.isArray(original) ? original : [original]
        const copies = Array.isArray(fade) ? fade : [fade]
        for (let i = 0; i < originals.length; i++) {
          copies[i].visible = originals[i].visible
          copies[i].opacity = originals[i].opacity * (copies[i] instanceof T.NodeMaterial ? 1 : solid)
        }
        this.restoreLayers(part)
        source.material = fade
        rideAuthoredMaterials.set(source, original)
      } else {
        source.material = original
        rideAuthoredMaterials.delete(source)
        // A layer mask hides this draw while keeping its wire child and transforms live.
        if (part.solidLayers === undefined || source.layers.mask !== 0) part.solidLayers = source.layers.mask
        source.layers.disableAll()
      }
      const instanced = source as T.InstancedMesh
      for (let k = 0; k < wires.length; k++) {
        const line = wires[k]
        const show = wire > 0 && (!instanced.isInstancedMesh || k < instanced.count)
        if (show && instanced.isInstancedMesh) { instanced.getMatrixAt(k, this.instance); line.matrix.copy(this.instance) }
        if (line.visible !== show) {
          line.visible = show
          if (show) registerAcrossWater(line, 'auto')
          else unregisterAcrossWater(line)
        }
      }
    }
  }

  private restorePart(part: Part): void {
    this.restoreLayers(part)
    if (part.source.material === part.fade) part.source.material = part.original
    rideAuthoredMaterials.delete(part.source)
    for (const wire of part.wires) {
      wire.visible = false
      unregisterAcrossWater(wire)
    }
  }

  private restoreLayers(part: Part): void {
    if (part.solidLayers === undefined) return
    if (part.source.layers.mask === 0) part.source.layers.mask = part.solidLayers
    part.solidLayers = undefined
  }

  restore(): void {
    if (!this.applied) return
    this.applied = false
    for (const part of this.parts.values()) this.restorePart(part)
  }

  dispose(): void {
    this.select(undefined)
    this.wireMaterial?.dispose()
  }
}

const WHITE = new T.Color(1, 1, 1)
