import * as THREE from 'three/webgpu'
import { LOWWING_SPEC } from '../../../vehicles/hover/lowwing'
import type { HoverSpec } from '../../../vehicles/hover/HoverBody'
import { clamp01, stage } from './parts'

export interface LanternStern {
  /** Shape and travel of the single duct, in metres. */
  drive: {
    width: number; height: number; length: number; wall: number; section: number; exit: number
    rotorRadius: number; travel: number; shaft: number; supports: number
  }
  /** Extra span, axial sweep, tip drop and taper relative to the surface wing. */
  plane: { extend: number; sweep: number; curve: number; tip: number; taper: number }
  /** The pair of canted dorsal foils. */
  fins: { height: number; rake: number; cant: number }
}

const STAND = 'lantern-wing-stand'
const STRIPE = 'lantern-wing-stripe'

/**
 * Give the lab access to the two stationary fittings either side of the moving pieces in
 * buildDuctHover's Lowwing branch. They still draw exactly as built at the surface. Separating
 * the pieces here keeps this study independent of the game's merged mesh and animation.
 */
export const LANTERN_HOVER_SPEC: HoverSpec = {
  ...LOWWING_SPEC,
  build(detail, moving) {
    const built = LOWWING_SPEC.build(detail, moving)
    if (!built.movingParts) return built
    const parts = new Map(built.movingParts)
    const pieces = built.builder.pieces
    const first = pieces.findIndex(p => parts.get(p.geometry) === 'wing-R')
    let last = pieces.length - 1
    while (last > first && parts.get(pieces[last].geometry) !== 'wing-L') last--
    if (first < 1 || last <= first) return built
    const stand = pieces[first - 1], stripes = pieces.slice(last + 1, last + 3)
    if (stand.mat === 'paint') parts.set(stand.geometry, STAND)
    for (const stripe of stripes) {
      if (stripe.mat === 'accent' && !parts.has(stripe.geometry)) parts.set(stripe.geometry, STRIPE)
    }
    return { ...built, movingParts: parts }
  },
}

type Surface = {
  mesh: THREE.Mesh
  position: THREE.BufferAttribute
  normal: THREE.BufferAttribute
  rest: Float32Array
  normals: Float32Array
  box: THREE.Box3
}

/** Re-shape the stock left and right lifting surfaces in their rest frames. */
export class LanternWings {
  private readonly surfaces: Surface[] = []
  private readonly fittings: THREE.Object3D[] = []
  private span = 0
  private shaped = false

  constructor(body: THREE.Object3D) {
    body.traverse(object => {
      if (object.name === STAND || object.name === STRIPE) this.fittings.push(object)
      if (!(object instanceof THREE.Mesh) ||
        !['wing-L', 'wing-R', STAND, STRIPE].includes(object.parent?.name ?? '')) return
      const geometry = object.geometry
      const position = geometry.getAttribute('position') as THREE.BufferAttribute
      const normal = geometry.getAttribute('normal') as THREE.BufferAttribute
      geometry.computeBoundingBox()
      const box = geometry.boundingBox!.clone()
      if (object.parent?.name.startsWith('wing-')) this.span = Math.max(this.span, Math.abs(box.min.x), Math.abs(box.max.x))
      this.surfaces.push({ mesh: object, position, normal, rest: Float32Array.from(position.array), normals: Float32Array.from(normal.array), box })
    })
  }

  pose(plane: LanternStern['plane'] | undefined, fold: number): void {
    // HoverBody treats tagged stationary fittings as lift parts. Ours are attached to the tail.
    for (const group of this.fittings) group.position.y = 0
    if (!plane || fold === 0) {
      if (this.shaped) for (const s of this.surfaces) {
        s.position.copyArray(s.rest); s.normal.copyArray(s.normals)
        this.refresh(s)
      }
      this.shaped = false
      return
    }
    this.shaped = true
    const sweep = stage(fold, .30, .84), extend = stage(fold, .23, .82)
    const settle = stage(fold, .065, .30)
    const n = new THREE.Vector3()
    for (const s of this.surfaces) {
      const parent = s.mesh.parent!
      const wing = parent.name.startsWith('wing-')
      const stand = parent.name === STAND
      const box = s.box
      for (let i = 0; i < s.position.count; i++) {
        const j = i * 3, x = s.rest[j], y = s.rest[j + 1], z = s.rest[j + 2]
        if (!wing) {
          // Stow the broad leading part of the stock support inside the streamlined wing root
          // before the planes sweep. The mounting foot remains seated on the cowl.
          const z0 = stand ? 1.45 : 1.39
          const z1 = stand ? 1.82 : 1.79
          const axialScale = 1 + settle * ((z1 - z0) / (box.max.z - box.min.z) - 1)
          const px = 1 - settle * (stand ? .15 : .12)
          s.position.setXYZ(i, x * px, y - (stand ? 0 : .015) * settle,
            box.min.z + (z0 - box.min.z) * settle + (z - box.min.z) * axialScale)
          n.set(s.normals[j] / px, s.normals[j + 1], s.normals[j + 2] / axialScale).normalize()
        } else {
          // Use axial displacement rather than yawing a downturned wing about a point. Positive
          // span extension stays positive at every station, including the dropped outer tip.
          const span = clamp01(Math.abs(x) / this.span), dir = Math.sign(x) / this.span
          const spanScale = 1 + plane.extend * extend
          const chordScale = 1 - plane.taper * sweep * span
          const drop = plane.tip * extend
          const root = .035 * settle
          const dzdx = dir * sweep * (plane.sweep * plane.curve * span ** (plane.curve - 1) - z * plane.taper)
          const dydx = dir * 3 * span * span * drop
          s.position.setXYZ(i, x * spanScale, y + drop * span ** 3, z * chordScale + root + plane.sweep * sweep * span ** plane.curve)
          const ny = s.normals[j + 1], nz = s.normals[j + 2] / chordScale
          n.set((s.normals[j] - dydx * ny - dzdx * nz) / spanScale, ny, nz).normalize()
        }
        s.normal.setXYZ(i, n.x, n.y, n.z)
      }
      this.refresh(s)
    }
  }

  private refresh(s: Surface): void {
    s.position.needsUpdate = s.normal.needsUpdate = true
    s.mesh.geometry.computeBoundingSphere()
  }
}
