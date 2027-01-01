import * as T from 'three/webgpu'
import { Fn, float, materialOpacity, screenUV, uniform, vec4 } from 'three/tsl'
import { mergedSurfaces } from '../skins/mergeStatic'
import { defineParam, params } from '../../../shared/params'
import { retire } from '../../core/retire'
import { applyCurve } from '../../world/curve'
import { inheritWaterHalf } from '../../world/water/sideOfSurface'
import { isMovingBatchHandle } from '../jetgen/MovingBatch'
import { arrivalSilhouette, rideAuthoredMaterials } from './arrivalLook'
import { pickEnergyTint } from './energyTint'
import { fxLuminousEnergy } from '../../../shared/previewParams'
import { rememberSettings } from '../../core/rememberedSettings'
import {
  RIDE_HULL_LAYER,
  RIDE_VIGNETTE_FEATHER,
  RIDE_VIGNETTE_INNER_DEFAULT,
  RIDE_VIGNETTE_OUTER_DEFAULT,
  resetRideOverlayState,
  rideOpacity,
  rideOverlayState,
  rideVignetteOpacity,
} from './rideOverlayState'

export {
  RIDE_HULL_LAYER,
  RIDE_VIGNETTE_FEATHER,
  RIDE_VIGNETTE_INNER_DEFAULT,
  RIDE_VIGNETTE_OUTER_DEFAULT,
  resetRideOverlayState,
  rideOverlayState,
  rideVignetteOpacity,
  type RideOverlayState,
} from './rideOverlayState'

export const rideVehicleVisibility = defineParam<number>({
  id: 'camera.rideVehicleVisibility', label: 'Ride vehicle visibility (%)', group: 'Camera',
  scope: 'client', default: 80, min: 0, max: 100, step: 1,
})

/**
 * Issue 653. How see-through the local vehicle's surfaces are in ride view, by where they fall in
 * the frame: `rideCentreClear` at the centre, where the vehicle blocks the view, easing out to
 * `rideEdgeClear` at the frame's edge. The falloff is an ellipse fitted to the frame, so it works
 * the same in portrait. Both are percentages of transparency scaled smoothly from 0 at 100%
 * visibility to full strength at the default 80%.
 */
export const rideCentreClear = defineParam<number>({
  id: 'camera.rideCentreClear', label: 'Ride view: see-through at the centre of the frame (%)', group: 'Camera',
  scope: 'client', default: 92, min: 0, max: 100, step: 1,
})
export const rideEdgeClear = defineParam<number>({
  id: 'camera.rideEdgeClear', label: 'Ride view: see-through at the edge of the frame (%)', group: 'Camera',
  scope: 'client', default: 0, min: 0, max: 100, step: 1,
})
export const rideVignetteSize = defineParam<number>({
  id: 'camera.rideVignetteSize', label: 'Ride view: centre clear size (%)', group: 'Camera',
  scope: 'client', default: Math.round(RIDE_VIGNETTE_INNER_DEFAULT * 100), min: 0, max: 100, step: 1,
})

rememberSettings([rideCentreClear, rideEdgeClear, rideVignetteSize])

const storageKey = 'mira.camera.rideVehicleVisibility'

/** Persists the shared ride vehicle visibility setting globally across all vehicles (#679). */
export class RideVisibilityPreference {
  private loading = false
  private readonly unsubscribe = params.onChange((id, value) => {
    if (id !== rideVehicleVisibility.def.id || this.loading || typeof value !== 'number' || !Number.isFinite(value)) return
    try { localStorage.setItem(storageKey, String(value)) } catch { /* Storage is optional. */ }
  })

  constructor() {
    let value: number | undefined
    try {
      const raw = localStorage.getItem(storageKey)
      const saved = raw === null || raw.trim() === '' ? NaN : Number(raw)
      if (Number.isFinite(saved) && saved >= 0 && saved <= 100) value = saved
    } catch { /* Storage is optional. */ }
    if (value !== undefined) {
      this.loading = true
      try { params.set(rideVehicleVisibility.def.id, value) }
      finally { this.loading = false }
    }
  }

  /** Kept for vehicle-switch callers; global ride visibility never resets when switching vehicles. */
  select(_kind: string | undefined): void { /* Shared across all vehicles. */ }

  dispose(): void { this.unsubscribe() }
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = T.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * Smooth radial vignette clear percentages for a ride visibility percent (#653).
 * At 100% visibility the vignette mix is 0 (100% opaque native PBR vehicle), ramping smoothly
 * from 100% down to full strength at 80% so there is no step pop when dragging off 100%.
 */
export function rideVignetteClear(percent: number, centrePct = rideCentreClear.value, edgePct = rideEdgeClear.value): { centre: number; edge: number } {
  const p = T.MathUtils.clamp(percent, 0, 100)
  const vignetteMix = smooth(100, 80, p)
  return {
    centre: T.MathUtils.clamp(centrePct / 100, 0, 1) * vignetteMix,
    edge: T.MathUtils.clamp(edgePct / 100, 0, 1) * vignetteMix,
  }
}

/**
 * Isolated hull opacity (`solid`) and outer silhouette contour strength (`contour`) for a ride
 * visibility percent (#653):
 * - 100%: `{ solid: 1, contour: 0 }` (100% native opaque PBR vehicle, no fade pass).
 * - 50%..100%: ease toward opaque, leaving 84% at the rim and 7% in the centre at 80%.
 *   Keep 99% below 0.995 so physical headlamp blobs hide on the first step.
 * - 18%..50%: solid eases smoothly from `0.42` down to `0` by 18%.
 * - Outer contour eases in below 72%, peaks near 38%..42% (~0.85), and fades aggressively below
 *   38% (~0.28 at 20%, ~0.04 at 10%, 0 at 0%).
 */
export function rideVisibilityMix(percent: number): { solid: number; contour: number } {
  const p = T.MathUtils.clamp(percent, 0, 100)
  const t = (p - 50) / 50
  const solid = p >= 50
    ? 0.42 + 0.58 * t * (1.5 - 0.5 * t)
    : smooth(18, 50, p) * 0.42
  const contour = 0.85 * Math.pow(smooth(0, 38, p), 1.8) * (1 - smooth(42, 72, p))
  return { solid, contour }
}

/**
 * Mark a vehicle's cabin interiors (#653): standalone cabin meshes (seats, dash, steering wheel,
 * inner trim) receive `userData.rideInterior = true` and are suppressed whenever ride visibility
 * drops below 100% so no interior geometry ever ghosts through the nose. Merged bodies also
 * record their cabin surface IDs on the geometry metadata.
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

type MaterialSet = T.Material | T.Material[]
type RideTarget = {
  object: T.Object3D
  colors?: { accent: T.ColorRepresentation; body: T.ColorRepresentation; trim?: T.ColorRepresentation }
  energyTint?: () => string
}

type PartRole = 'hull' | 'interior' | 'transparent' | 'hidden'

/** True when a mesh (or any ancestor up to the vehicle root) is hidden in Ride view (#679). */
function isRideHiddenDescendant(mesh: T.Mesh, root: T.Object3D): boolean {
  const hasCockpit = root.userData.cockpit === true
  for (let o: T.Object3D | null = mesh; o; o = o.parent) {
    if (o.userData.rideDriver === true) return true
    if (!hasCockpit && o.userData.hideInRide === true) return true
    if (o === root) break
  }
  return false
}

interface Part {
  source: T.Mesh
  role: PartRole
  original: MaterialSet
  /** Transparent non-inline fallback material (never created for opaque hull or interior meshes). */
  fade?: MaterialSet
  /** Optional warm copy strictly for non-inline transparent fallback materials. */
  warm?: T.Mesh
  /** Saved original layers mask before moving to RIDE_HULL_LAYER or disabling. */
  savedLayers?: number
  /** Saved [castShadow, receiveShadow] before fade disabled shadows on opaque hulls. */
  savedShadows?: [boolean, boolean]
}

/** Default per-object ride fade state: 100% solid, 0% vignette clear, default inner vignette radius. */
export const RIDE_FADE_NONE = new T.Vector4(1, 0, 0, RIDE_VIGNETTE_INNER_DEFAULT)

/**
 * Inline the Ride-view screen-space ellipse fade directly into an already-transparent node
 * material via a per-object uniform (`object.userData.rideFade`), eliminating cloned Ride-fade
 * pipelines while keeping remote vehicles sharing the material completely unaffected (#151).
 */
export function applyInlineRideFade<M extends T.NodeMaterial>(material: M, blend: 'alpha' | 'premultiplied' | 'additive'): M {
  if (material.userData.rideFadeInline === true) return material
  const rf = uniform(new T.Vector4(1, 0, 0, RIDE_VIGNETTE_INNER_DEFAULT)).onObjectUpdate(({ object }) =>
    (object?.userData.rideFade as T.Vector4 | undefined) ?? RIDE_FADE_NONE,
  )
  const visibleNode = () => rideOpacity(screenUV, rf.x, rf.y, rf.z, rf.w)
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

/**
 * Manages the local vehicle's Ride-view appearance (#653):
 * - At 100% visibility: restores native opaque PBR meshes on layer 0 with shadows intact.
 * - Between 0% and 100%: moves opaque outer-hull meshes onto `RIDE_HULL_LAYER` (using their own
 *   already-compiled PBR showroom materials with zero extra shaders or wireframes), hides
 *   `rideInterior` meshes, and keeps transparent/additive parts (canopies, wings, thruster
 *   plumes, Zorbs) fading smoothly inline inside `scenePass`.
 * - At 0%: hides all vehicle parts cleanly and turns off the isolated hull overlay pass.
 */
// Three r187 NodeMaterial.prototype.copy walks prototype accessors and hits the deprecated
// iridescenceThicknessRange getter/setter on MeshPhysicalMaterial. Clone physical node materials
// with the same property transfer while skipping that deprecated accessor (#408).
function cloneMaterialSafe(original: T.Material): T.Material {
  if (!(original instanceof T.MeshPhysicalNodeMaterial)) return original.clone()
  const Ctor = original.constructor as new () => T.MeshPhysicalNodeMaterial
  const copy = new Ctor()
  const target = copy as unknown as Record<string, unknown>
  const source = original as unknown as Record<string, unknown>
  for (let proto = Object.getPrototypeOf(copy); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    const descriptors = Object.getOwnPropertyDescriptors(proto)
    for (const property in descriptors) {
      if (property === 'iridescenceThicknessRange') continue
      if (descriptors[property].set !== undefined && source[property] !== undefined) {
        const value = source[property]
        const current = target[property] as { copy?: (v: unknown) => void } | undefined
        if (current && typeof current.copy === 'function') current.copy(value)
        else target[property] = value
      }
    }
  }
  for (const property in copy) {
    if (/^(?:is[A-Z]|_)|^(?:id|uuid|version|type|userData|clippingPlanes)$/.test(property)) continue
    if (target[property] !== undefined && source[property] !== undefined) {
      const value = source[property]
      const current = target[property] as { copy?: (v: unknown) => void } | undefined
      if (current && typeof current.copy === 'function') current.copy(value)
      else target[property] = value
    }
  }
  copy.clippingPlanes = original.clippingPlanes ? original.clippingPlanes.map(plane => plane.clone()) : null
  copy.userData = JSON.parse(JSON.stringify(original.userData))
  return copy
}

export class RideVehicleLook {
  private readonly alpha = uniform(1)
  private readonly centreClear = uniform(0)
  private readonly edgeClear = uniform(0)
  private readonly vignetteInner = uniform(RIDE_VIGNETTE_INNER_DEFAULT)
  private readonly fadeState = new T.Vector4(1, 0, 0, RIDE_VIGNETTE_INNER_DEFAULT)
  private readonly fades = new Map<T.Material, T.Material>()
  private readonly ownedFades = new Set<T.Material>()
  private readonly parts = new Map<T.Mesh, Part>()
  private readonly retireQueue: T.Object3D[] = []
  private target?: RideTarget
  private applied = false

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
    this.target = target
  }

  private visibleNode() {
    return rideOpacity(screenUV, this.alpha, this.centreClear, this.edgeClear, this.vignetteInner)
  }

  private static curveOf(original: T.Material) {
    return original as T.Material & { curved?: boolean; curveBatch?: Parameters<typeof applyCurve>[1] }
  }

  private static classify(source: T.Mesh, original: MaterialSet, root: T.Object3D): PartRole {
    if (isRideHiddenDescendant(source, root)) return 'hidden'
    if (source.userData.rideInterior === true) return 'interior'
    const entries = Array.isArray(original) ? original : [original]
    return entries.some(m => m.visible && !m.transparent) ? 'hull' : 'transparent'
  }

  private transparentFallbackFade(original: T.Material): T.Material {
    if (original.userData.rideFadeInline === true) return original
    let fade = this.fades.get(original)
    if (fade) return fade
    fade = cloneMaterialSafe(original)
    inheritWaterHalf(original, fade)
    fade.transparent = true
    fade.depthWrite = false
    fade.forceSinglePass = true
    const curve = RideVehicleLook.curveOf(original)
    if (curve.curved) applyCurve(fade, curve.curveBatch)
    if (fade instanceof T.NodeMaterial) {
      const visible = this.visibleNode()
      const opacity = fade.opacityNode as T.Node<'float'> | null
      fade.opacityNode = float(opacity ?? materialOpacity).mul(visible)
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

  private addPart(source: T.Mesh, root: T.Object3D): Part {
    const original = source.material
    const role = RideVehicleLook.classify(source, original, root)
    if (role !== 'transparent') {
      // Opaque hull meshes render directly on RIDE_HULL_LAYER using their native PBR materials;
      // interior and ride-hidden meshes (seated drivers, glass) are suppressed when percent < 100.
      return { source, role, original }
    }
    const fade = Array.isArray(original)
      ? original.map(m => this.transparentFallbackFade(m))
      : this.transparentFallbackFade(original)
    const inlineOnly = Array.isArray(original)
      ? original.every((m, i) => m === (fade as T.Material[])[i])
      : fade === original
    if (inlineOnly) return { source, role, original, fade }
    const warm = arrivalSilhouette(source, Array.isArray(fade) ? fade[0] : fade)
    warm.material = fade
    warm.userData = { ...source.userData, arrivalGhost: true }
    warm.castShadow = false
    warm.receiveShadow = false
    warm.visible = false
    warm.frustumCulled = false
    source.add(warm)
    return { source, role, original, fade, warm }
  }

  private removePart(part: Part): void {
    if (part.warm) {
      part.warm.removeFromParent()
      this.retireQueue.push(part.warm)
    }
  }

  private refresh(): void {
    const root = this.target?.object
    if (!root) return
    const live = new Set<T.Mesh>()
    root.traverse(object => {
      const mesh = object as T.Mesh
      if (!mesh.isMesh || mesh.userData.arrivalGhost) return
      const part = this.parts.get(mesh)
      if (!part && isMovingBatchHandle(mesh)) return
      live.add(mesh)
      if (part) {
        const materialMatches = mesh.material === part.original || (part.fade !== undefined && mesh.material === part.fade)
        const roleMatches = part.role === RideVehicleLook.classify(mesh, part.original, root)
        const geomMatches = !part.warm || mesh.geometry === part.warm.geometry
        if (materialMatches && roleMatches && geomMatches) return
        this.restorePart(part)
        this.removePart(part)
        this.parts.set(mesh, this.addPart(mesh, root))
        return
      }
      this.parts.set(mesh, this.addPart(mesh, root))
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
   * Yield any non-inline transparent fallback warm copies (opaque outer hulls reuse their own
   * already-compiled PBR materials, saving 4 to 6 WebGPU pipelines per vehicle).
   */
  *precompileMeshes(): Iterable<T.Mesh> {
    this.refresh()
    for (const part of this.parts.values()) {
      if (part.warm) yield part.warm
    }
  }

  /** Warm any non-inline transparent fallback copies during a parked lobby draw without touching live parts. */
  drawParked(draw: () => void): void {
    this.refresh()
    const restore: (() => void)[] = []
    try {
      for (const { source, warm } of this.parts.values()) {
        if (!warm) continue
        if (!source.layers.mask || (!source.visible && !source.userData.waterFarHalf)) continue
        const mask = warm.layers.mask
        const { castShadow, receiveShadow, visible, renderOrder } = warm
        restore.push(() => {
          warm.layers.mask = mask
          warm.castShadow = castShadow
          warm.receiveShadow = receiveShadow
          warm.renderOrder = renderOrder
          warm.visible = visible
        })
        warm.layers.mask = source.layers.mask
        warm.castShadow = false
        warm.receiveShadow = false
        warm.renderOrder = source.renderOrder
        warm.visible = true
        if (source instanceof T.InstancedMesh && warm instanceof T.InstancedMesh && warm.count !== source.count) {
          const count = warm.count
          restore.push(() => { warm.count = count })
          warm.count = source.count
        }
      }
      draw()
    } finally {
      for (let i = restore.length - 1; i >= 0; i--) restore[i]()
    }
  }

  apply(percent: number): void {
    // At 100%, restore unconditionally to native opaque PBR with shadows and zero fade pass,
    // regardless of rideCentreClear / rideEdgeClear (#653).
    if (!this.target || percent >= 100) { this.restore(); return }
    this.refresh()
    this.applied = true
    const { solid, contour } = rideVisibilityMix(percent)
    const { centre, edge } = rideVignetteClear(percent)
    const inner = T.MathUtils.clamp(rideVignetteSize.value / 100, 0, 1)
    this.alpha.value = solid
    this.centreClear.value = centre
    this.edgeClear.value = edge
    this.vignetteInner.value = inner
    this.fadeState.set(solid, centre, edge, inner)
    // Fittings drawn by VehicleEffects (HeadlampBatch bezels & lamp blobs) hide as soon as fade begins.
    this.target.object.userData.rideSolid = solid

    const accent = this.target.colors?.accent ?? 0xffffff
    const body = this.target.colors?.body ?? 0xffffff
    const contourAccent = fxLuminousEnergy.value > 0
      ? (this.target.energyTint
        ? this.target.energyTint()
        : pickEnergyTint(accent, [body, this.target.colors?.trim]))
      : accent
    rideOverlayState.contourColor.set(contourAccent).lerp(WHITE, 0.3)

    const wantOverlay = percent > 0 && (solid > 0 || contour > 0)
    let hullCount = 0

    for (const part of this.parts.values()) {
      const { source, role, original, fade } = part
      if (role === 'interior' || role === 'hidden') {
        // Suppress cabin interior and ride-hidden meshes (seated drivers, glass) whenever percent < 100
        // so neither interiors nor the driver ever enter RIDE_HULL_LAYER or ghost through the view (#653, #679).
        if (part.savedLayers === undefined && source.layers.mask === 0) continue
        this.saveLayers(part)
        source.layers.disableAll()
        continue
      }

      if (role === 'hull') {
        if (part.savedLayers === undefined && (source.layers.mask & 1) === 0) continue
        this.saveLayers(part)
        if (wantOverlay) {
          // Only suppress shadow casting (leave receiveShadow untouched so Three reuses the
          // exact already-compiled PBR showroom pipeline with zero recompiles).
          if (!part.savedShadows) part.savedShadows = [source.castShadow, source.receiveShadow]
          source.castShadow = false
          source.layers.set(RIDE_HULL_LAYER)
          hullCount++
        } else {
          this.restoreShadows(part)
          source.layers.disableAll()
        }
        continue
      }

      // Transparent / additive parts stay in scenePass (preserving water sorting and HDR bloom).
      if (solid > 0) {
        this.restoreLayers(part)
        const originals = Array.isArray(original) ? original : [original]
        const copies = fade ? (Array.isArray(fade) ? fade : [fade]) : originals
        let hasInline = false
        for (let i = 0; i < originals.length; i++) {
          if (originals[i].userData.rideFadeInline === true) hasInline = true
          if (copies[i] === originals[i]) continue
          copies[i].visible = originals[i].visible
          copies[i].opacity = originals[i].opacity * (copies[i] instanceof T.NodeMaterial ? 1 : solid)
        }
        if (hasInline) source.userData.rideFade = this.fadeState
        if (fade && fade !== original) {
          if (!part.savedShadows) part.savedShadows = [source.castShadow, source.receiveShadow]
          source.castShadow = false
          source.receiveShadow = false
          source.material = fade
          rideAuthoredMaterials.set(source, original)
        }
      } else {
        delete source.userData.rideFade
        if (fade && source.material === fade) source.material = original
        rideAuthoredMaterials.delete(source)
        this.restoreShadows(part)
        this.saveLayers(part)
        source.layers.disableAll()
      }
    }

    rideOverlayState.active = wantOverlay && hullCount > 0
    rideOverlayState.solid = solid
    rideOverlayState.contour = contour
    rideOverlayState.centreClear = centre
    rideOverlayState.edgeClear = edge
    rideOverlayState.vignetteInner = inner
  }

  private saveLayers(part: Part): void {
    if (part.savedLayers === undefined) {
      part.savedLayers = part.source.layers.mask
    }
  }

  private restoreLayers(part: Part): void {
    if (part.savedLayers === undefined) return
    part.source.layers.mask = part.savedLayers
    part.savedLayers = undefined
  }

  private restoreShadows(part: Part): void {
    if (!part.savedShadows) return
    part.source.castShadow = part.savedShadows[0]
    part.source.receiveShadow = part.savedShadows[1]
    part.savedShadows = undefined
  }

  private restorePart(part: Part): void {
    this.restoreLayers(part)
    this.restoreShadows(part)
    delete part.source.userData.rideFade
    if (part.fade && part.source.material === part.fade) part.source.material = part.original
    rideAuthoredMaterials.delete(part.source)
  }

  restore(): void {
    if (!this.applied) return
    this.applied = false
    if (this.target) delete this.target.object.userData.rideSolid
    for (const part of this.parts.values()) this.restorePart(part)
    resetRideOverlayState()
  }

  dispose(): void {
    this.select(undefined)
  }
}

const WHITE = new T.Color(1, 1, 1)
