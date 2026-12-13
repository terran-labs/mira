import * as T from 'three/webgpu'
import { Fn, abs, attribute, exp2, float, length, materialOpacity, max, mix, mod, normalView, screenUV, smoothstep, step, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'
import { mergedSurfaces } from '../skins/mergeStatic'
import { PALETTE_SLOTS, paletteSum, paletteWeights } from '../skins/palette'
import { getPackedSources } from '../skins/sharedPlain'
import { showroomSourcesOf } from '../skins/showroom'
import { defineParam, params } from '../../../shared/params'
import { retire } from '../../core/retire'
import { markRange } from '../../fx/updateRanges'
import { applyCurve, curveParam } from '../../world/curve'
import { isMovingBatchHandle } from '../jetgen/MovingBatch'
import { arrivalSilhouette, rideAuthoredMaterials } from './arrivalLook'
import { pickEnergyTint } from './energyTint'
import { fxLuminousEnergy } from '../../../shared/previewParams'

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

/**
 * Mark a vehicle's cabin (issue 653): its parts fade in ride view like the rest but draw no wire,
 * so what remains near 0 is the outer shell's clean outline. `isInterior` names the source
 * materials of the cabin. A separate part is tagged on the mesh; a merged body records which of its
 * surfaces (the `surfaceId` mergeStatic writes per vertex) are cabin, on the geometry, so the
 * marks survive the showroom swapping the materials later.
 */
export function markRideInterior(root: T.Object3D, isInterior: (material: T.Material) => boolean): void {
  root.traverse(object => {
    const mesh = object as T.Mesh
    if (!mesh.isMesh) return
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    if (!material) return
    if (isInterior(material)) { mesh.userData.rideInterior = true; return }
    const sources = mergedSurfaces.get(material)
    if (!sources) return
    const ids = new Set<number>()
    sources.forEach((source, i) => { if (isInterior(source)) ids.add(i) })
    if (ids.size) mesh.geometry.userData.rideInteriorSurfaces = ids
  })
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
    // Cabin surfaces of a merged body draw no wire (markRideInterior).
    const interior = geometry.userData.rideInteriorSurfaces as Set<number> | undefined
    const surface = interior ? geometry.attributes.surfaceId as T.BufferAttribute | undefined : undefined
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
      if (surface && interior!.has(Math.round(surface.getX(v[0])))) continue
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
type RideTarget = { object: T.Object3D; colors: { accent: T.ColorRepresentation; body: T.ColorRepresentation; trim?: T.ColorRepresentation }; energyTint?: () => string }
/** A part's share of the vehicle's one wire: its feature edges, once per instance. */
interface WireSlice {
  edges: T.BufferAttribute
  instances: number
  /** First segment of this part in the vehicle's wire. */
  first: number
  /** Where each instance was last written from (its transform into the vehicle's frame), and the positions' version. */
  written: Float32Array
  version: number
  /** Written as nothing: the part is hidden. */
  collapsed: boolean
}
interface Part {
  source: T.Mesh
  original: MaterialSet
  fade: MaterialSet
  /** A hidden copy wearing the faded material, so the warm-up compiles it under cover. */
  warm: T.Mesh
  /** Depth only, drawn just before the faded surfaces so only the nearest of them shows. */
  depth?: T.Mesh
  wire?: WireSlice
  solidLayers?: number
  /** Original renderOrder of an opaque part before ride-fade moved it to FADE_ORDER. */
  savedOrder?: number
  /** Original [castShadow, receiveShadow] before non-inline ride-fade disabled shadows (#151). */
  savedShadows?: [boolean, boolean]
}

/** Wire widths in CSS pixels: the bright line and the dark halo under it. */
export const WIRE_WIDTH = 1.4, HALO_WIDTH = 3.6
/**
 * Drawn after transparent world FX (spray, wakes, underwater bubbles/motes/fauna, cones,
 * glare, wingtip trails, Zorb shields, grapple cords, remote canopies, and markers up to 12)
 * so the local vehicle's depth pre-pass never occludes effects seen behind its faded hull,
 * while staying within BELOW_WATER_SHIFT (32) so orderFor(order, true) remains strictly below
 * WATER_RENDER_ORDER (-2) when sorted across the water surface.
 */
export const DEPTH_ORDER = 13, FADE_ORDER = 13.5, HALO_ORDER = 14, WIRE_ORDER = 14.5

/** Default per-object ride fade state: 100% solid, 0% vignette clear. */
export const RIDE_FADE_NONE = new T.Vector3(1, 0, 0)

/** Per-mesh source binding read by shared lightweight Ride-fade materials on live and warm copies. */
const fadeBindingOf = new WeakMap<T.Object3D, { source: T.Mesh; original: T.Material }>()

/** Compact view-space hemisphere + key + rim shading for lightweight Ride-view faded hulls (#151). */
function shadeRideGhost(baseColor: T.Node<'vec3'>, baseEmissive: T.Node<'vec3'>): T.Node<'vec3'> {
  const nV = normalView.normalize()
  const key = max(nV.dot(vec3(0.35, 0.72, 0.60)), float(0))
  const hemi = nV.y.mul(0.5).add(0.5)
  const ndv = abs(nV.z).clamp(0, 1)
  const rim = float(1).sub(ndv)
  const shade = mix(float(0.38), float(0.72), hemi).add(key.mul(0.55)).add(rim.mul(rim).mul(0.28))
  return baseColor.mul(shade).add(baseEmissive)
}

/**
 * Inline the Ride-view screen-space ellipse fade directly into an already-transparent node
 * material via a per-object uniform (`object.userData.rideFade`), eliminating cloned Ride-fade
 * pipelines while keeping remote vehicles sharing the material completely unaffected (#151).
 */
export function applyInlineRideFade<M extends T.NodeMaterial>(material: M, blend: 'alpha' | 'premultiplied' | 'additive'): M {
  if (material.userData.rideFadeInline === true) return material
  const rf = uniform(new T.Vector3(1, 0, 0)).onObjectUpdate(({ object }) =>
    (object?.userData.rideFade as T.Vector3 | undefined) ?? RIDE_FADE_NONE,
  )
  const visibleNode = () => {
    const r = length(screenUV.sub(.5).mul(vec2(2, 2))).min(1)
    const clear = mix(rf.y, rf.z, smoothstep(0, 1, r))
    return rf.x.mul(float(1).sub(clear))
  }
  const base = material.outputNode as T.Node<'vec4'> | null
  if (base) {
    const premul = blend === 'premultiplied' || blend === 'additive'
    // Wrap in Fn and cache vec4(base).toVar() so base (e.g. fadeGlowWithWater) evaluates once.
    material.outputNode = Fn(() => {
      const c = vec4(base).toVar()
      const vis = visibleNode().toVar()
      return premul ? vec4(c.xyz.mul(vis), c.w.mul(vis)) : vec4(c.xyz, c.w.mul(vis))
    })()
  } else {
    const opacity = material.opacityNode as T.Node<'float'> | null
    material.opacityNode = float(opacity ?? materialOpacity).mul(visibleNode())
  }
  material.userData.rideFadeInline = true
  return material
}

export class RideVehicleLook {
  private readonly alpha = uniform(1)
  private readonly centreClear = uniform(0)
  private readonly edgeClear = uniform(0)
  private readonly fadeState = new T.Vector3(1, 0, 0)
  private readonly fades = new Map<T.Material, T.Material>()
  private readonly fadeKeys = new Map<string, T.Material>()
  private readonly ownedFades = new Set<T.Material>()
  private readonly depths = new Map<T.Material, T.Material>()
  private readonly parts = new Map<T.Mesh, Part>()
  private readonly retireQueue: T.Object3D[] = []
  private wireMaterial?: T.Line2NodeMaterial
  private haloMaterial?: T.Line2NodeMaterial
  /** The whole vehicle's wire: one geometry, drawn twice (halo, then line), so it costs two draws whatever the vehicle. */
  private wireGeometry?: LineSegmentsGeometry
  private wireLines: LineSegments2[] = []
  private wireShown = false
  private partsChanged = false
  private readonly rootInverse = new T.Matrix4()
  private readonly relative = new T.Matrix4()
  private readonly a = new T.Vector3()
  private readonly b = new T.Vector3()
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
    for (const fade of this.ownedFades) fade.dispose()
    this.ownedFades.clear()
    this.fades.clear()
    this.fadeKeys.clear()
    for (const depth of this.depths.values()) depth.dispose()
    this.depths.clear()
    this.depthKeys.clear()
    this.dropWire()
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

  private static curveOf(original: T.Material) {
    return original as T.Material & { curved?: boolean; curveBatch?: Parameters<typeof applyCurve>[1] }
  }

  private static canUseLightweightFade(original: T.Material): boolean {
    if (original.transparent || original.alphaTest > 0 || original.vertexColors) return false
    if (original instanceof T.NodeMaterial && original.outputNode) return false
    const std = original as Partial<T.MeshStandardMaterial>
    if (std.map || std.alphaMap || std.emissiveMap) return false
    return Boolean(
      (original as T.MeshStandardMaterial).isMeshStandardMaterial ||
      (original as T.MeshPhysicalMaterial).isMeshPhysicalMaterial ||
      original.userData.mergedPalette ||
      original.userData.sharedShowroom ||
      mergedSurfaces.has(original),
    )
  }

  private lightweightFadeMaterial(original: T.Material, source: T.Mesh): T.Material | null {
    const hasSurfaceId = source.geometry.hasAttribute('surfaceId')
    if (hasSurfaceId) {
      const sources = showroomSourcesOf(source) ?? getPackedSources(source, original) ?? mergedSurfaces.get(original)
      if (sources && sources.length > PALETTE_SLOTS) return null
    }
    const curve = RideVehicleLook.curveOf(original)
    const curved = Boolean(curve.curved || curveParam.value > 0)
    const posNode = original instanceof T.NodeMaterial ? original.positionNode : null
    const kind = hasSurfaceId ? 'palette' : 'solid'
    const key = `${kind}|${original.side}|${curved ? String(curve.curveBatch ?? '1') : '0'}|${this.posNodeKey(posNode)}`
    const cached = this.fadeKeys.get(key)
    if (cached) return cached

    const basic = new T.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: true,
      side: original.side,
    })
    basic.name = hasSurfaceId ? 'ride-fade-palette' : 'ride-fade-solid'
    basic.forceSinglePass = true
    basic.userData.rideFadeShared = true
    if (posNode) basic.positionNode = posNode
    if (curved) applyCurve(basic, curve.curved ? curve.curveBatch : undefined)

    if (hasSurfaceId) {
      const mats = PALETTE_SLOTS / 4
      const crMats = Array.from({ length: mats }, () => new T.Matrix4())
      const emMats = Array.from({ length: mats }, () => new T.Matrix4())
      const fill = (object: T.Object3D | null | undefined) => {
        const binding = object ? fadeBindingOf.get(object) : undefined
        const list = binding
          ? (showroomSourcesOf(binding.source) ?? getPackedSources(binding.source, binding.original) ?? mergedSurfaces.get(binding.original))
          : undefined
        const count = list ? Math.min(list.length, PALETTE_SLOTS) : 0
        if (count > 0) {
          for (let i = 0; i < count; i++) {
            const s = list![i]
            const m = i >> 2, o = (i & 3) << 2
            const cre = crMats[m].elements, eme = emMats[m].elements
            cre[o] = s.color.r; cre[o + 1] = s.color.g; cre[o + 2] = s.color.b
            cre[o + 3] = binding!.original.visible && s.visible ? s.opacity : 0
            const ei = s.emissiveIntensity
            eme[o] = s.emissive.r * ei; eme[o + 1] = s.emissive.g * ei; eme[o + 2] = s.emissive.b * ei; eme[o + 3] = 0
          }
        } else if (binding) {
          const s = binding.original as Partial<T.MeshStandardMaterial>
          const cre = crMats[0].elements, eme = emMats[0].elements
          cre[0] = s.color?.r ?? 1; cre[1] = s.color?.g ?? 1; cre[2] = s.color?.b ?? 1
          cre[3] = binding.original.visible ? binding.original.opacity : 0
          const ei = s.emissiveIntensity ?? 0
          eme[0] = (s.emissive?.r ?? 0) * ei; eme[1] = (s.emissive?.g ?? 0) * ei; eme[2] = (s.emissive?.b ?? 0) * ei; eme[3] = 0
        }
        const start = count > 0 ? count : (binding ? 1 : 0)
        for (let i = start; i < PALETTE_SLOTS; i++) {
          const m = i >> 2, o = (i & 3) << 2
          const cre = crMats[m].elements, eme = emMats[m].elements
          cre[o] = 0; cre[o + 1] = 0; cre[o + 2] = 0; cre[o + 3] = 0
          eme[o] = 0; eme[o + 1] = 0; eme[o + 2] = 0; eme[o + 3] = 0
        }
      }
      const crU = crMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object }) => { fill(object); return mat } : () => mat))
      const emU = emMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object }) => { fill(object); return mat } : () => mat))
      const w = paletteWeights(attribute('surfaceId', 'float').round().toVar())
      const cr = paletteSum(crU, w)
      const em = paletteSum(emU, w)
      basic.colorNode = shadeRideGhost(cr.xyz, em.xyz)
      basic.opacityNode = cr.w.mul(this.visibleNode())
    } else {
      const colVec = new T.Vector4(1, 1, 1, 1)
      const emVec = new T.Vector3(0, 0, 0)
      const fill = (object: T.Object3D | null | undefined) => {
        const binding = object ? fadeBindingOf.get(object) : undefined
        const src = binding
          ? (showroomSourcesOf(binding.source)?.[0] ?? getPackedSources(binding.source, binding.original)?.[0] ?? (binding.original as Partial<T.MeshStandardMaterial>))
          : undefined
        const visible = binding ? binding.original.visible && (src?.visible ?? true) : true
        const alpha = visible ? (src?.opacity ?? binding?.original.opacity ?? 1) : 0
        colVec.set(src?.color?.r ?? 1, src?.color?.g ?? 1, src?.color?.b ?? 1, alpha)
        const ei = src?.emissiveIntensity ?? 0
        emVec.set((src?.emissive?.r ?? 0) * ei, (src?.emissive?.g ?? 0) * ei, (src?.emissive?.b ?? 0) * ei)
      }
      const colU = uniform(colVec).onObjectUpdate(({ object }) => { fill(object); return colVec })
      const emU = uniform(emVec).onObjectUpdate(() => emVec)
      basic.colorNode = shadeRideGhost(colU.xyz, emU)
      basic.opacityNode = colU.w.mul(this.visibleNode())
    }

    this.fadeKeys.set(key, basic)
    this.ownedFades.add(basic)
    return basic
  }

  private fadeMaterial(original: T.Material, source?: T.Mesh, multiMaterial = false): T.Material {
    if (original.userData.rideFadeInline === true) return original
    if (source && !multiMaterial && RideVehicleLook.canUseLightweightFade(original)) {
      const light = this.lightweightFadeMaterial(original, source)
      if (light) return light
    }
    let fade = this.fades.get(original)
    if (fade) return fade
    fade = original.clone()
    fade.transparent = true
    fade.depthWrite = false
    fade.forceSinglePass = true
    // Curve hooks are own properties and Material.clone copies only Three's declared fields.
    const curve = RideVehicleLook.curveOf(original)
    if (curve.curved) applyCurve(fade, curve.curveBatch)
    if (fade instanceof T.NodeMaterial) {
      const visible = this.visibleNode()
      const opacity = fade.opacityNode as T.Node<'float'> | null
      fade.opacityNode = float(opacity ?? materialOpacity).mul(visible)
      // A material that writes its own output (the jet's thruster plumes) ignores opacityNode: fade
      // its output. Premultiplied blending (source factor One) adds the colour whatever the alpha,
      // so there the colour is scaled too, or the plume would stay as bright as ever.
      const output = fade.outputNode as T.Node<'vec4'> | null
      if (output) {
        const premultiplied = fade.premultipliedAlpha || (fade.blending === T.CustomBlending && fade.blendSrc === T.OneFactor) || fade.blending === T.AdditiveBlending
        fade.outputNode = premultiplied ? vec4(output.xyz.mul(visible), output.w.mul(visible)) : vec4(output.xyz, output.w.mul(visible))
      }
    }
    this.fades.set(original, fade)
    this.ownedFades.add(fade)
    return fade
  }

  /**
   * Lightweight depth-only material with the same vertex transform, so its depth matches exactly
   * without compiling a cloned PBR showroom fragment shader whose colour output is discarded (#151).
   * A merged body's cabin surfaces (`interior`, by surfaceId) write none via a shared per-object
   * bitmask uniform: from the seat the cabin stands between the driver and the shell.
   */
  private readonly depthKeys = new Map<string, T.Material>()
  private readonly posNodeIds = new WeakMap<object, number>()
  private nextPosNodeId = 1
  private posNodeKey(node: unknown): number {
    if (!node || typeof node !== 'object') return 0
    let id = this.posNodeIds.get(node)
    if (id === undefined) { id = this.nextPosNodeId++; this.posNodeIds.set(node, id) }
    return id
  }
  private static interiorBitmask(interior?: Set<number>): number {
    if (!interior?.size) return 0
    let mask = 0
    for (const id of interior) {
      if (!Number.isInteger(id) || id < 0 || id >= 24) return -1
      mask |= 1 << id
    }
    return mask
  }
  private depthMaterial(original: T.Material, interior?: Set<number>): T.Material {
    // Cutout materials with alphaTest > 0 keep a clone so alpha-tested silhouettes remain exact.
    if (original.alphaTest > 0) {
      const key = 'cutout:' + (interior?.size ? original.uuid + ':' + [...interior].sort().join(',') : original.uuid)
      let depth = this.depthKeys.get(key)
      if (depth) return depth
      depth = original.clone()
      depth.colorWrite = false
      depth.depthWrite = true
      depth.polygonOffset = true
      depth.polygonOffsetFactor = 1
      depth.polygonOffsetUnits = 1
      depth.transparent = true
      depth.forceSinglePass = true
      const curve = RideVehicleLook.curveOf(original)
      if (curve.curved) applyCurve(depth, curve.curveBatch)
      if (interior?.size && depth instanceof T.NodeMaterial) {
        const surface = attribute('surfaceId', 'float')
        let keep: T.Node<'float'> = float(1)
        for (const id of interior) keep = keep.mul(step(.5, abs(surface.sub(id))))
        const prevOpacity = depth.opacityNode as T.Node<'float'> | null
        depth.opacityNode = prevOpacity ? prevOpacity.mul(keep) : keep
      }
      this.depthKeys.set(key, depth)
      this.depths.set(depth, depth)
      return depth
    }
    const curve = RideVehicleLook.curveOf(original)
    const curved = Boolean(curve.curved || curveParam.value > 0)
    const posNode = original instanceof T.NodeMaterial ? original.positionNode : null
    const mask = RideVehicleLook.interiorBitmask(interior)
    const interiorKey = !interior?.size ? '0' : mask >= 0 ? 'mask' : [...interior].sort().join(',')
    const key = `${original.side}|${curved ? String(curve.curveBatch ?? '1') : '0'}|${interiorKey}|${this.posNodeKey(posNode)}`
    let depth = this.depthKeys.get(key)
    if (depth) return depth
    const basic = new T.MeshBasicNodeMaterial({
      colorWrite: false,
      depthWrite: true,
      // In the transparent queue, so it is drawn after the world it must not hide.
      transparent: true,
      fog: false,
      toneMapped: false,
      // A hair behind the surface it stands for, so the faded surface and the wire on its edges pass
      // the depth test against it reliably, while anything farther still fails.
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      side: original.side,
    })
    basic.name = interior?.size ? 'ride-depth-interior' : 'ride-depth'
    basic.forceSinglePass = true
    if (posNode) basic.positionNode = posNode
    if (curved) applyCurve(basic, curve.curved ? curve.curveBatch : undefined)
    if (interior?.size) {
      if (mask >= 0) {
        const maskU = uniform(0).onObjectUpdate(({ object }) => (object?.userData.rideInteriorMask as number | undefined) ?? 0)
        const sid = attribute('surfaceId', 'float').round()
        const bit = mod(maskU.mul(exp2(sid.negate())).floor(), 2)
        basic.opacityNode = float(1).sub(bit)
      } else {
        const surface = attribute('surfaceId', 'float')
        let keep: T.Node<'float'> = float(1)
        for (const id of interior) keep = keep.mul(step(.5, abs(surface.sub(id))))
        basic.opacityNode = keep
      }
      basic.alphaTest = .5
    }
    this.depthKeys.set(key, basic)
    this.depths.set(basic, basic)
    return basic
  }

  /** The two line materials every part shares: a bright accent line over a thin dark halo, a fixed width on screen. */
  private lineMaterials(): [T.Line2NodeMaterial, T.Line2NodeMaterial] {
    if (!this.wireMaterial || !this.haloMaterial) {
      const make = (color: number) => {
        const m = new T.Line2NodeMaterial({ color, linewidth: 1, transparent: true, depthWrite: false, fog: false })
        m.forceSinglePass = true
        // Match planet curve immediately so world-warmed and parked-warmed wires compile ONE pipeline (#151).
        if (curveParam.value > 0) applyCurve(m)
        return m
      }
      this.wireMaterial = make(0xffffff)
      this.haloMaterial = make(0x06080c)
    }
    return [this.wireMaterial, this.haloMaterial]
  }

  private dropWire(): void {
    for (const line of this.wireLines) { line.removeFromParent(); this.retireQueue.push(line) }
    this.wireLines = []
    this.wireGeometry?.dispose()
    this.wireGeometry = undefined
    this.wireShown = false
  }

  /**
   * One geometry for every wired part's edges, in the vehicle's frame, laid out part by part. Built
   * when the set of parts changes (under cover at the warm-up), never per frame.
   */
  private buildWire(): void {
    const root = this.target?.object
    let total = 0
    for (const part of this.parts.values()) if (part.wire) { part.wire.first = total; total += part.wire.edges.count / 2 * part.wire.instances; part.wire.written.fill(NaN); part.wire.version = -1; part.wire.collapsed = false }
    const old = this.wireGeometry
    if (!root || total === 0) { this.dropWire(); return }
    const geometry = new LineSegmentsGeometry()
    geometry.setPositions(new Float32Array(total * 6))
    this.wireGeometry = geometry
    if (!this.wireLines.length) {
      const [line, halo] = this.lineMaterials()
      for (const [material, order] of [[halo, HALO_ORDER], [line, WIRE_ORDER]] as const) {
        const mesh = new LineSegments2(geometry, material)
        mesh.userData = { arrivalGhost: true }
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.renderOrder = order
        mesh.castShadow = mesh.receiveShadow = false
        root.add(mesh)
        this.wireLines.push(mesh)
      }
    } else for (const line of this.wireLines) line.geometry = geometry
    old?.dispose()
  }

  /**
   * Write the wire for this frame: each part's slice from its mesh's positions through its current
   * transform into the vehicle's frame. A slice is rewritten only when its part moved, deformed or
   * changed instances; a hidden part's slice collapses to nothing. Only the changed ranges upload.
   */
  private writeWire(root: T.Object3D): void {
    const geometry = this.wireGeometry
    if (!geometry) return
    const start = geometry.attributes.instanceStart as T.InterleavedBufferAttribute
    const buffer = start.data, array = buffer.array as Float32Array
    root.updateMatrixWorld(true)
    this.rootInverse.copy(root.matrixWorld).invert()
    let changed = false
    for (const part of this.parts.values()) {
      const slice = part.wire
      if (!slice) continue
      const source = part.source, perInstance = slice.edges.count / 2
      let shown = true
      for (let o: T.Object3D | null = source; o && o !== root; o = o.parent) if (!o.visible) { shown = false; break }
      if (!shown || source.layers.mask === 0 && part.solidLayers === undefined) {
        if (!slice.collapsed) {
          array.fill(0, slice.first * 6, (slice.first + perInstance * slice.instances) * 6)
          markRange(buffer, slice.first * 6, perInstance * slice.instances * 6)
          slice.collapsed = true; slice.written.fill(NaN); changed = true
        }
        continue
      }
      slice.collapsed = false
      const position = source.geometry.attributes.position as T.BufferAttribute
      const deformed = position.version !== slice.version
      const instanced = source as T.InstancedMesh
      for (let k = 0; k < slice.instances; k++) {
        const first = slice.first + k * perInstance
        const live = !instanced.isInstancedMesh || k < instanced.count
        if (!live) {
          if (!Number.isNaN(slice.written[k * 16])) { array.fill(0, first * 6, (first + perInstance) * 6); markRange(buffer, first * 6, perInstance * 6); slice.written.fill(NaN, k * 16, k * 16 + 16); changed = true }
          continue
        }
        this.relative.multiplyMatrices(this.rootInverse, source.matrixWorld)
        if (instanced.isInstancedMesh) { instanced.getMatrixAt(k, this.instance); this.relative.multiply(this.instance) }
        const e = this.relative.elements, w = slice.written
        let same = !deformed
        for (let i = 0; same && i < 16; i++) same = Math.abs(w[k * 16 + i] - e[i]) < 1e-6
        if (same) continue
        for (let i = 0; i < 16; i++) w[k * 16 + i] = e[i]
        for (let j = 0; j < perInstance; j++) {
          this.a.fromBufferAttribute(position, slice.edges.getX(2 * j)).applyMatrix4(this.relative)
          this.b.fromBufferAttribute(position, slice.edges.getX(2 * j + 1)).applyMatrix4(this.relative)
          const o = (first + j) * 6
          array[o] = this.a.x; array[o + 1] = this.a.y; array[o + 2] = this.a.z
          array[o + 3] = this.b.x; array[o + 4] = this.b.y; array[o + 5] = this.b.z
        }
        markRange(buffer, first * 6, perInstance * 6)
        changed = true
      }
      slice.version = position.version
    }
    if (changed) buffer.needsUpdate = true
  }

  private addPart(source: T.Mesh, existingWire?: WireSlice): Part {
    const original = source.material
    const fade = Array.isArray(original)
      ? original.map(m => this.fadeMaterial(m, source, true))
      : this.fadeMaterial(original, source, false)
    const warm = arrivalSilhouette(source, Array.isArray(fade) ? fade[0] : fade)
    warm.material = fade
    warm.userData = { ...source.userData, arrivalGhost: true }
    if (!Array.isArray(original) && !Array.isArray(fade) && fade.userData.rideFadeShared === true) {
      const binding = { source, original }
      fadeBindingOf.set(source, binding)
      fadeBindingOf.set(warm, binding)
    }
    const inlineOnly = fade === original
    warm.castShadow = inlineOnly ? source.castShadow : false
    warm.receiveShadow = inlineOnly ? source.receiveShadow : false
    warm.visible = false
    warm.frustumCulled = false
    source.add(warm)
    const part: Part = { source, original, fade, warm }
    const entries = Array.isArray(original) ? original : [original]
    // Opaque surfaces get a depth pass and a wire; glass, lamps and flames only fade.
    if (!entries.some(m => m.visible && !m.transparent)) return part
    // A cabin part writes no depth (see depthMaterial); a merged body leaves out its cabin surfaces.
    if (source.userData.rideInterior) return part
    const interior = source.geometry.userData.rideInteriorSurfaces as Set<number> | undefined
    const mask = RideVehicleLook.interiorBitmask(interior)
    const depth = arrivalSilhouette(source, this.depthMaterial(entries[0], interior))
    depth.material = Array.isArray(original) ? original.map(m => this.depthMaterial(m, interior)) : this.depthMaterial(original, interior)
    depth.userData = mask > 0 ? { arrivalGhost: true, rideInteriorMask: mask } : { arrivalGhost: true }
    depth.visible = false
    depth.frustumCulled = false
    depth.renderOrder = DEPTH_ORDER
    depth.castShadow = depth.receiveShadow = false
    source.add(depth)
    part.depth = depth
    if (existingWire) { part.wire = existingWire; return part }
    const instanced = source as T.InstancedMesh
    const count = instanced.isInstancedMesh ? instanced.instanceMatrix.count : 1
    // A batch of many small parts (a track's belt links) would be noise, not an outline; the cabin is left out.
    const edges = count <= MAX_WIRED_INSTANCES && !source.userData.rideInterior ? featureEdges(source.geometry) : null
    if (edges) part.wire = { edges, instances: count, first: 0, written: new Float32Array(16 * count).fill(NaN), version: -1, collapsed: false }
    return part
  }

  private removePart(part: Part, keepWire = false): void {
    part.warm.removeFromParent()
    this.retireQueue.push(part.warm)
    if (part.depth) { part.depth.removeFromParent(); this.retireQueue.push(part.depth) }
    if (part.wire && !keepWire) this.partsChanged = true
  }

  private refresh(): void {
    const root = this.target?.object
    if (!root) return
    const live = new Set<T.Mesh>()
    root.traverse(object => {
      const mesh = object as T.Mesh
      if (!mesh.isMesh || mesh.userData.arrivalGhost) return
      const part = this.parts.get(mesh)
      // Batches are built before attachment. Preparing a handle's children
      // would also reveal the handle itself in covered ancestor sweeps.
      if (!part && isMovingBatchHandle(mesh)) return
      live.add(mesh)
      if (part) {
        const materialMatches = mesh.material === part.original || mesh.material === part.fade
        if (materialMatches && mesh.geometry === part.warm.geometry) return
        this.restorePart(part)
        const instanced = mesh as T.InstancedMesh
        const count = instanced.isInstancedMesh ? instanced.instanceMatrix.count : 1
        const entries = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        // Material-only swaps (e.g. showroom tier preview under cover) do not alter wire edges:
        // preserve the existing wire slice so buildWire() does not replace LineSegments2 geometry mid-discovery (#408).
        const keepsWire = Boolean(
          part.wire &&
          mesh.geometry === part.warm.geometry &&
          part.wire.instances === count &&
          !mesh.userData.rideInterior &&
          entries.some(m => m.visible && !m.transparent),
        )
        const preservedWire = keepsWire ? part.wire : undefined
        this.removePart(part, keepsWire)
        const added = this.addPart(mesh, preservedWire)
        if (added.wire && !keepsWire) this.partsChanged = true
        this.parts.set(mesh, added)
        return
      }
      const added = this.addPart(mesh)
      if (added.wire) this.partsChanged = true
      this.parts.set(mesh, added)
    })
    for (const [mesh, part] of this.parts) {
      if (live.has(mesh)) continue
      this.restorePart(part)
      this.removePart(part)
      this.parts.delete(mesh)
    }
    if (this.partsChanged) { this.partsChanged = false; this.buildWire() }
    if (this.retireQueue.length) {
      retire(...this.retireQueue)
      this.retireQueue.length = 0
    }
  }

  /**
   * Every faded surface, depth pass and wire, for the covered warm-up and the settings veil:
   * nothing is built in view.
   */
  *precompileMeshes(): Iterable<T.Mesh> {
    this.refresh()
    for (const part of this.parts.values()) {
      yield part.warm
      if (part.depth) yield part.depth
    }
    for (const line of this.wireLines) yield line
  }

  /** Join a parked pose's existing draw. Keep the real source and its ancestors
   * untouched. Only the fade copy needs the source's shadow passes. */
  drawParked(draw: () => void): void {
    this.refresh()
    const restore: (() => void)[] = []
    try {
      for (const { source, original, fade, warm, depth } of this.parts.values()) {
        // drawLobbyLook temporarily includes the far water half of a split plume.
        if (!source.layers.mask || (!source.visible && !source.userData.waterFarHalf)) continue
        const mask = warm.layers.mask
        const { castShadow, receiveShadow, visible, renderOrder } = warm
        const depthVisible = depth?.visible
        restore.push(() => {
          warm.layers.mask = mask
          warm.castShadow = castShadow
          warm.receiveShadow = receiveShadow
          warm.renderOrder = renderOrder
          warm.visible = visible
          if (depth) depth.visible = depthVisible!
        })
        const inlineOnly = fade === original
        warm.layers.mask = source.layers.mask
        warm.castShadow = inlineOnly ? source.castShadow : false
        warm.receiveShadow = inlineOnly ? source.receiveShadow : false
        warm.renderOrder = source.renderOrder
        warm.visible = true
        if (depth) depth.visible = true
        if (source instanceof T.InstancedMesh) for (const copy of [warm, depth]) {
          if (!(copy instanceof T.InstancedMesh) || copy.count === source.count) continue
          const count = copy.count
          restore.push(() => { copy.count = count })
          copy.count = source.count
        }
      }
      // Allocate both line passes under cover. Only live Ride writes endpoints and rideSolid.
      for (const line of this.wireLines) {
        const visible = line.visible
        restore.push(() => { line.visible = visible })
        line.visible = true
      }
      draw()
    } finally {
      for (let i = restore.length - 1; i >= 0; i--) restore[i]()
    }
  }

  apply(percent: number): void {
    const centre = rideCentreClear.value / 100, edge = rideEdgeClear.value / 100
    if (!this.target || (percent >= 100 && centre <= 0 && edge <= 0)) { this.restore(); return }
    this.refresh()
    this.applied = true
    const { solid, wire } = rideVisibilityMix(percent)
    this.alpha.value = solid
    this.fadeState.set(solid, centre, edge)
    // Fittings other systems draw on this vehicle (the effects lane's physical headlamps and lamp
    // glows) read this, so nothing solid hangs in a faded view (issue 653).
    this.target.object.userData.rideSolid = solid
    this.centreClear.value = centre
    this.edgeClear.value = edge
    if (this.wireMaterial && this.haloMaterial) {
      // Line2NodeMaterial already divides viewport by screenDPR, so linewidth is in CSS pixels directly.
      const wireAccent = fxLuminousEnergy.value > 0
        ? (this.target.energyTint
          ? this.target.energyTint()
          : pickEnergyTint(this.target.colors.accent, [this.target.colors.body, this.target.colors.trim]))
        : this.target.colors.accent
      this.wireMaterial.color.set(wireAccent).lerp(WHITE, .3)
      this.wireMaterial.opacity = wire
      this.wireMaterial.linewidth = WIRE_WIDTH
      this.haloMaterial.opacity = wire * .55
      this.haloMaterial.linewidth = HALO_WIDTH
    }
    // Depth pre-pass runs only while the hull is mostly opaque (>= 50% peak visibility) so
    // mostly-opaque surfaces do not self-overlap internally, while faded/wireframe hulls below
    // 50% write no depth at all (keeping scenePass depth clean for fog, clouds, TAAU and FX).
    const showDepth = solid * (1 - Math.min(centre, edge)) >= .5
    for (const part of this.parts.values()) {
      const { source, original, fade, depth } = part
      if (solid > 0) {
        const originals = Array.isArray(original) ? original : [original]
        const copies = Array.isArray(fade) ? fade : [fade]
        let hasInline = false
        for (let i = 0; i < originals.length; i++) {
          if (originals[i].userData.rideFadeInline === true) hasInline = true
          if (copies[i] === originals[i] || copies[i].userData.rideFadeShared === true) continue
          copies[i].visible = originals[i].visible
          copies[i].opacity = originals[i].opacity * (copies[i] instanceof T.NodeMaterial ? 1 : solid)
        }
        if (hasInline) source.userData.rideFade = this.fadeState
        this.restoreLayers(part)
        if (fade !== original) {
          if (!part.savedShadows) part.savedShadows = [source.castShadow, source.receiveShadow]
          source.castShadow = false
          source.receiveShadow = false
        }
        if (depth && part.savedOrder === undefined) {
          part.savedOrder = source.renderOrder
          source.renderOrder = FADE_ORDER
        }
        source.material = fade
        rideAuthoredMaterials.set(source, original)
      } else {
        delete source.userData.rideFade
        source.material = original
        rideAuthoredMaterials.delete(source)
        this.restoreShadows(part)
        this.restoreOrder(part)
        // A layer mask hides this draw while keeping its depth, wire children and transforms live.
        if (part.solidLayers === undefined || source.layers.mask !== 0) part.solidLayers = source.layers.mask
        source.layers.disableAll()
      }
      const instanced = source as T.InstancedMesh
      if (depth) {
        depth.visible = showDepth
        if (instanced.isInstancedMesh) (depth as T.InstancedMesh).count = instanced.count
      }
    }
    const showWire = wire > 0 && this.wireLines.length > 0
    if (showWire) this.writeWire(this.target.object)
    if (showWire !== this.wireShown) {
      this.wireShown = showWire
      // wireLines are children of target.object, so WaterEffects.sortVehicleAcross already sorts them.
      for (const line of this.wireLines) line.visible = showWire
    }
  }

  private restorePart(part: Part): void {
    this.restoreLayers(part)
    this.restoreShadows(part)
    this.restoreOrder(part)
    delete part.source.userData.rideFade
    if (part.source.material === part.fade) part.source.material = part.original
    rideAuthoredMaterials.delete(part.source)
    if (part.depth) part.depth.visible = false
  }

  private restoreShadows(part: Part): void {
    if (!part.savedShadows) return
    part.source.castShadow = part.savedShadows[0]
    part.source.receiveShadow = part.savedShadows[1]
    part.savedShadows = undefined
  }

  private restoreOrder(part: Part): void {
    if (part.savedOrder === undefined) return
    part.source.renderOrder = part.savedOrder
    part.savedOrder = undefined
  }

  private restoreLayers(part: Part): void {
    if (part.solidLayers === undefined) return
    if (part.source.layers.mask === 0) part.source.layers.mask = part.solidLayers
    part.solidLayers = undefined
  }

  restore(): void {
    if (!this.applied) return
    this.applied = false
    if (this.target) delete this.target.object.userData.rideSolid
    for (const part of this.parts.values()) this.restorePart(part)
    if (this.wireShown) {
      this.wireShown = false
      for (const line of this.wireLines) line.visible = false
    }
  }

  dispose(): void {
    this.select(undefined)
    this.wireMaterial?.dispose()
    this.haloMaterial?.dispose()
  }
}

const WHITE = new T.Color(1, 1, 1)
