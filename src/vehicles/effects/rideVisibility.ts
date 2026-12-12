import * as T from 'three/webgpu'
import { float, materialOpacity, uniform } from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import { retire } from '../../core/retire'
import { applyCurve } from '../../world/curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../world/water/acrossSurface'
import { cloneWithWaterHalf } from '../../world/water/sideOfSurface'
import { isMovingBatchHandle } from '../jetgen/MovingBatch'
import { ArrivalMaterials, arrivalSilhouette, rideAuthoredMaterials, type ArrivalState, type RideGhostGraph } from './arrivalLook'

export const rideVehicleVisibility = defineParam<number>({
  id: 'camera.rideVehicleVisibility', label: 'Ride vehicle visibility (%)', group: 'Camera',
  scope: 'client', default: 100, min: 0, max: 100, step: 1,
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

export function rideVisibilityMix(percent: number): { solid: number; xray: number } {
  const t = T.MathUtils.clamp(percent / 50, 0, 2)
  const smooth = (x: number) => x * x * (3 - 2 * x)
  return { solid: smooth(Math.max(0, t - 1)), xray: smooth(1 - Math.abs(1 - t)) }
}

type MaterialSet = T.Material | T.Material[]
type RideTarget = { object: T.Object3D; colors: { accent: T.ColorRepresentation; body: T.ColorRepresentation } }
interface Part {
  source: T.Mesh
  original: MaterialSet
  fade: MaterialSet
  warm: T.Mesh
  ghost?: T.Mesh
  solidLayers?: number
}

export class RideVehicleLook {
  private readonly alpha = uniform(1)
  private readonly fades = new Map<T.Material, T.Material>()
  private readonly parts = new Map<T.Mesh, Part>()
  private readonly retireQueue: T.Object3D[] = []
  private readonly state: ArrivalState = {
    progress: 0, release: 0, strength: 0, motion: .25, front: 0,
    xrayFront: new T.Vector2(), far: 0, flashStrength: 0,
    accent: new T.Color(), body: new T.Color(),
  }
  private materials?: ArrivalMaterials
  private target?: RideTarget
  private applied = false

  constructor(private readonly ghostGraph?: RideGhostGraph) {}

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

  private fadeMaterial(original: T.Material): T.Material {
    let fade = this.fades.get(original)
    if (fade) return fade
    fade = cloneWithWaterHalf(original)
    fade.transparent = true
    fade.depthWrite = false
    fade.forceSinglePass = true
    // Curve hooks are own properties and Material.clone copies only Three's declared fields.
    const curve = original as T.Material & { curved?: boolean; curveBatch?: Parameters<typeof applyCurve>[1] }
    if (curve.curved) applyCurve(fade, curve.curveBatch)
    if (fade instanceof T.NodeMaterial) {
      const opacity = fade.opacityNode as T.Node<'float'> | null
      fade.opacityNode = float(opacity ?? materialOpacity).mul(this.alpha)
    }
    this.fades.set(original, fade)
    return fade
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
    const entries = Array.isArray(original) ? original : [original]
    let ghost: T.Mesh | undefined
    if (entries.some(m => m.visible && !m.transparent)) {
      if (!this.materials) {
        this.materials = new ArrivalMaterials(this.ghostGraph)
        applyCurve(this.materials.ghost)
      }
      ghost = arrivalSilhouette(source, this.materials.ghost)
      // The shared ghost shader reads object-local look state, just as it does during arrivals.
      ghost.userData.arrival = this.state
      ghost.userData.arrivalGhost = true
      ghost.visible = false
      ghost.renderOrder = 6
      ghost.frustumCulled = false
      source.add(ghost)
    }
    return { source, original, fade, warm, ghost }
  }

  private removePart(part: Part): void {
    if (part.ghost) {
      unregisterAcrossWater(part.ghost)
      part.ghost.removeFromParent()
      this.retireQueue.push(part.ghost)
    }
    part.warm.removeFromParent()
    this.retireQueue.push(part.warm)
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

  *precompileMeshes(restore?: (() => void)[]): Iterable<T.Mesh> {
    this.refresh()
    for (const part of this.parts.values()) {
      // At partial visibility the source draws the fade. Match its shadow passes on
      // the covered stand-in only. The actual X-ray silhouette never casts a shadow.
      const { source, warm } = part
      if (restore) {
        if (source instanceof T.InstancedMesh) {
          for (const copy of [warm, part.ghost]) {
            if (!(copy instanceof T.InstancedMesh) || copy.count === source.count) continue
            const count = copy.count
            restore.push(() => { copy.count = count })
            copy.count = source.count
          }
        }
        const { receiveShadow, castShadow } = warm
        const mask = warm.layers.mask
        restore.push(() => {
          warm.layers.mask = mask
          warm.receiveShadow = receiveShadow
          warm.castShadow = castShadow
        })
        // Match the layers the solid fade will use. Only ride's own X-ray hide
        // has a saved mask, and a newer external selection takes precedence.
        warm.layers.mask = source.layers.mask === 0 && part.solidLayers !== undefined
          ? part.solidLayers : source.layers.mask
        warm.receiveShadow = source.receiveShadow
        warm.castShadow = source.castShadow
      }
      yield warm
      if (part.ghost) yield part.ghost
    }
  }

  apply(percent: number): void {
    if (!this.target || percent >= 100) { this.restore(); return }
    this.refresh()
    this.applied = true
    const { solid, xray } = rideVisibilityMix(percent)
    this.alpha.value = solid
    this.state.strength = xray
    this.state.accent.set(this.target.colors.accent)
    this.state.body.set(this.target.colors.body)
    for (const part of this.parts.values()) {
      const { source, original, fade, ghost } = part
      if (solid > 0) {
        const originals = Array.isArray(original) ? original : [original]
        const copies = Array.isArray(fade) ? fade : [fade]
        for (let i = 0; i < originals.length; i++) {
          copies[i].visible = originals[i].visible
          copies[i].opacity = originals[i].opacity * (copies[i] instanceof T.NodeMaterial ? 1 : solid)
        }
      }
      if (solid > 0) {
        this.restoreLayers(part)
        source.material = fade
        rideAuthoredMaterials.set(source, original)
      } else {
        source.material = original
        rideAuthoredMaterials.delete(source)
        // A layer mask hides this draw while keeping its X-ray child and transforms live.
        if (part.solidLayers === undefined || source.layers.mask !== 0) part.solidLayers = source.layers.mask
        source.layers.disableAll()
      }
      if (ghost) {
        const instance = source as T.InstancedMesh
        if (instance.isInstancedMesh) (ghost as T.InstancedMesh).count = instance.count
        if (ghost.visible !== (xray > 0)) {
          ghost.visible = xray > 0
          if (ghost.visible) registerAcrossWater(ghost, 'auto')
          else unregisterAcrossWater(ghost)
        }
      }
    }
  }

  private restorePart(part: Part): void {
    this.restoreLayers(part)
    if (part.source.material === part.fade) part.source.material = part.original
    rideAuthoredMaterials.delete(part.source)
    if (part.ghost) {
      part.ghost.visible = false
      unregisterAcrossWater(part.ghost)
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
    this.materials?.dispose()
  }
}
