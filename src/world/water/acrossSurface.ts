import type * as THREE from 'three/webgpu'
import { WATER_RENDER_ORDER } from '../terrain/volcanics'

/**
 * Transparent things on the far side of the water from the camera, drawn before the water.
 *
 * The water is a transparent sheet that writes no depth, sorted first among transparent
 * things (WATER_RENDER_ORDER). Everything transparent with a higher render order draws after
 * it, so a force field canopy or wing four metres down was painted on top of the surface,
 * crisp and untinted, while the opaque body beside it was seen through the water (the owner
 * on v26.11.2201: "the wings and cockpit are drawing as though they were on top of the water").
 *
 * A part whose centre is on the far side of the surface from the camera has its render order
 * lowered below the water's, keeping its order relative to the vehicle's other parts. It then
 * draws first and the water is blended over it, from above or from below. A part on the
 * camera's side keeps its order and draws over the water as before. A part straddling the
 * surface goes by its centre; each of the buggy's wings, its canopy and the zorb shield are
 * separate meshes, so a vehicle at the waterline splits by part. Render order only changes
 * the sort: no material, shader or pipeline is touched.
 */
/**
 * Vehicle parts use render orders from -1 (the wing's tint under its glow) up to about 10, so
 * lowered by this they sit from -33 to about -22: all below the water (WATER_RENDER_ORDER, -2)
 * and above the sky (-1000), in their own order.
 */
export const BELOW_WATER_SHIFT = 32
/** Metres a part's centre must cross the surface before it changes side: no flicker on a swell. */
export const SIDE_HYSTERESIS = 0.15

/**
 * Whether a part is drawn as on the far side of the surface. `wasFar` is its last answer,
 * kept while the centre is within the hysteresis band.
 */
export function farSide(partY: number, surface: number, cameraBelow: boolean, wasFar: boolean): boolean {
  if (!Number.isFinite(surface)) return false
  const above = partY - surface
  const far = cameraBelow ? above > SIDE_HYSTERESIS : above < -SIDE_HYSTERESIS
  const near = cameraBelow ? above < -SIDE_HYSTERESIS : above > SIDE_HYSTERESIS
  return far ? true : near ? false : wasFar
}

/** Render order for a part: its own, or lowered below the water's. */
export function orderFor(base: number, far: boolean): number {
  return far ? base - BELOW_WATER_SHIFT : base
}

interface Part { base: number; applied: number; far: boolean }

type Surface = (x: number, z: number) => number

/** Applies the rule each frame to the objects it is given. Allocates only for a part seen first. */
/**
 * Each part's own order and what was last applied, shared by every AcrossSurface: a vehicle
 * outlives the world's water effects (a rebuilt world makes new ones), and a second instance
 * meeting a part the first had lowered must not take the lowered order as the part's own.
 */
const parts = new WeakMap<THREE.Object3D, Part>()

export type AcrossWaterMode = 'auto' | 'above' | 'below' | 'origin'

const acrossTracked = new Map<THREE.Object3D, AcrossWaterMode>()

/** Register a non-vehicle transparent object to be sorted against the water surface each frame. */
export function registerAcrossWater(object: THREE.Object3D, mode: AcrossWaterMode = 'auto'): void {
  acrossTracked.set(object, mode)
}

/** Stop sorting an object against the water surface (call on remove/dispose). */
export function unregisterAcrossWater(object: THREE.Object3D): void {
  acrossTracked.delete(object)
}

/** Live tracked non-vehicle objects and their sorting mode. */
export function trackedAcrossWater(): ReadonlyMap<THREE.Object3D, AcrossWaterMode> {
  return acrossTracked
}

export class AcrossSurface {
  private surface: Surface = () => -Infinity
  private cameraBelow = false
  private cameraSurface = -Infinity
  private originY = 0
  private originSurface = -Infinity
  private fixedFar = false

  /** Start a frame: where the camera is, and the liquid height (water only; -Infinity for none). */
  begin(cameraBelow: boolean, surface: Surface, cameraSurface = -Infinity): void {
    this.cameraBelow = cameraBelow
    this.surface = surface
    this.cameraSurface = cameraSurface
  }

  /** Every transparent visible mesh under `root`, sorted by its own centre. */
  tree(root: THREE.Object3D): void { root.traverseVisible(this.visit) }

  private readonly placeOrigin = (object: THREE.Object3D): void => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.splitAcrossWater === true || !transparent(mesh.material)) return
    this.place(mesh, this.originY, this.originSurface)
  }

  private readonly placeFixed = (object: THREE.Object3D): void => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.splitAcrossWater === true || !transparent(mesh.material)) return
    let part = parts.get(mesh)
    if (!this.fixedFar) {
      if (!part || !part.far) return
      if (mesh.renderOrder !== part.applied) part.base = mesh.renderOrder
      part.far = false
      mesh.renderOrder = part.applied = part.base
      return
    }
    if (!part) { part = { base: mesh.renderOrder, applied: mesh.renderOrder, far: false }; parts.set(mesh, part) }
    else if (part.far && mesh.renderOrder === part.applied) return
    else if (mesh.renderOrder !== part.applied) part.base = mesh.renderOrder
    part.far = true
    mesh.renderOrder = part.applied = part.base - BELOW_WATER_SHIFT
  }

  /** Sort all visible transparent meshes under `root` against a pre-sampled `(y, surface)`. */
  treeFixed(root: THREE.Object3D, y: number, surface: number): void {
    const refSurface = Number.isFinite(surface) ? surface : (this.cameraBelow ? this.cameraSurface : -Infinity)
    const hasSurface = Number.isFinite(refSurface)
    const delta = hasSurface ? y - refSurface : 0
    if (!hasSurface || delta > SIDE_HYSTERESIS || delta < -SIDE_HYSTERESIS) {
      this.fixedFar = hasSurface && (this.cameraBelow ? delta > SIDE_HYSTERESIS : delta < -SIDE_HYSTERESIS)
      if (root.children.length === 0) { if (root.visible) this.placeFixed(root) }
      else root.traverseVisible(this.placeFixed)
      return
    }
    this.originY = y
    this.originSurface = surface
    if (root.children.length === 0) { if (root.visible) this.placeOrigin(root) }
    else root.traverseVisible(this.placeOrigin)
  }

  /** Sort all transparent meshes under `root` by `root`'s world origin instead of a tall bounding sphere. */
  visitOrigin(root: THREE.Object3D): void {
    const e = root.matrixWorld.elements
    this.originSurface = this.surface(e[12], e[14])
    this.originY = e[13]
    if (root.children.length === 0) { if (root.visible) this.placeOrigin(root) }
    else root.traverseVisible(this.placeOrigin)
  }

  /** One mesh, by its world bounding-sphere centre. */
  readonly visit = (object: THREE.Object3D): void => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.splitAcrossWater === true || !transparent(mesh.material)) return
    const geometry = mesh.geometry
    let bs = geometry.boundingSphere
    if (!bs) { geometry.computeBoundingSphere(); bs = geometry.boundingSphere! }
    const c = bs.center, e = mesh.matrixWorld.elements
    if (c.x === 0 && c.y === 0 && c.z === 0) {
      this.place(mesh, e[13], this.surface(e[12], e[14]))
      return
    }
    const cx = e[0] * c.x + e[4] * c.y + e[8] * c.z + e[12]
    const cy = e[1] * c.x + e[5] * c.y + e[9] * c.z + e[13]
    const cz = e[2] * c.x + e[6] * c.y + e[10] * c.z + e[14]
    this.place(mesh, cy, this.surface(cx, cz))
  }

  /** One object whose height is known, against the surface given (falling back to camera water level when submerged over dry land). */
  place(object: THREE.Object3D, y: number, surface: number): void {
    const refSurface = Number.isFinite(surface) ? surface : (this.cameraBelow ? this.cameraSurface : -Infinity)
    let part = parts.get(object)
    if (!Number.isFinite(refSurface)) {
      if (!part || !part.far) return
      if (object.renderOrder !== part.applied) part.base = object.renderOrder
      part.far = false
      object.renderOrder = part.applied = part.base
      return
    }
    if (!part) { part = { base: object.renderOrder, applied: object.renderOrder, far: false }; parts.set(object, part) }
    // Someone else set the order since (a tier change, a skin rebuild): that is the new base.
    else if (object.renderOrder !== part.applied) part.base = object.renderOrder
    const above = y - refSurface
    const nextFar = this.cameraBelow
      ? (above > SIDE_HYSTERESIS ? true : above < -SIDE_HYSTERESIS ? false : part.far)
      : (above < -SIDE_HYSTERESIS ? true : above > SIDE_HYSTERESIS ? false : part.far)
    const nextOrder = nextFar ? part.base - BELOW_WATER_SHIFT : part.base
    if (nextFar === part.far && object.renderOrder === nextOrder && part.applied === nextOrder) return
    part.far = nextFar
    object.renderOrder = part.applied = nextOrder
  }
}

function transparent(material: THREE.Material | THREE.Material[]): boolean {
  if (!Array.isArray(material)) return material.transparent
  for (let i = 0; i < material.length; i++) if (material[i].transparent) return true
  return false
}

/**
 * How a transparent mesh is kept right against the water surface, or null when nothing is (#736).
 *
 * The water is a transparent sheet at WATER_RENDER_ORDER that writes no depth. A transparent
 * mesh that can be on the far side of it from the camera must be drawn before it, or it shows
 * crisp on top of the sea (the owner on v26.12.1510: "These bubbles are showing through the
 * water"). One of these must hold:
 *  - 'tracked': it or an ancestor is registered with `registerAcrossWater` (any mode);
 *  - 'split': it is a batch split by `attachWaterHalf` (sideOfSurface.ts);
 *  - 'vehicle': it is part of a vehicle, whose parts WaterEffects sorts every frame;
 *  - 'zorb': it is a zorb shield, which WaterEffects sorts on its own;
 *  - 'before': its render order is below the water's, so it always draws first;
 *  - 'water': it is a water or lava sheet itself;
 *  - 'exempt': `userData.waterSortExempt` names why it can never be on the water's far side.
 */
export type WaterSort = 'tracked' | 'split' | 'vehicle' | 'zorb' | 'before' | 'water' | 'exempt'

export function waterSortOf(mesh: THREE.Object3D): WaterSort | null {
  if (mesh.userData.splitAcrossWater === true) return 'split'
  if (mesh.userData.zorbShield) return 'zorb'
  if (typeof mesh.userData.waterSortExempt === 'string' && mesh.userData.waterSortExempt) return 'exempt'
  if (mesh.renderOrder === WATER_RENDER_ORDER) return 'water'
  for (let o: THREE.Object3D | null = mesh; o; o = o.parent) {
    if (acrossTracked.has(o)) return 'tracked'
    if (o.userData.acrossWaterVehicle === true) return 'vehicle'
  }
  // A lowered part (part.far) has a stored base order: judge it by that, not by where it sits now.
  const base = parts.get(mesh)?.base ?? mesh.renderOrder
  return base < WATER_RENDER_ORDER ? 'before' : null
}

/** Every transparent mesh under `root` that nothing keeps right against the water (#736). */
export function unsortedTransparent(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse(o => {
    const mesh = o as THREE.Mesh
    if ((mesh.isMesh || (o as THREE.Sprite).isSprite || (o as THREE.Points).isPoints) && mesh.material && transparent(mesh.material) && waterSortOf(mesh) === null) out.push(mesh)
  })
  return out
}
