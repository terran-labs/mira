/**
 * A small kit for vehicles built from plain shapes (issue 451): one bucket of geometry per
 * material, merged into one mesh each, so a craft of a hundred parts is a handful of draws.
 * No textures and no shaders of its own: every material is a plain one tagged with a showroom
 * role (skins/showroom.ts), which gives it the shared look at each quality level.
 */
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import { releaseVehicleGeometry } from '../skins/geometryLifetime'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { setRole, type SurfaceRole } from '../skins/showroom'

/** A plain material tagged with its role. `glow` is its emissive colour and strength, for lamps and lit trim. */
export function craftMaterial(role: SurfaceRole, colour: number, options: { roughness?: number; metalness?: number; glow?: number; glowStrength?: number; opacity?: number; doubleSided?: boolean } = {}): T.MeshStandardMaterial {
  const material = new T.MeshStandardMaterial({ color: colour, roughness: options.roughness ?? 0.6, metalness: options.metalness ?? 0 })
  if (options.glow !== undefined) { material.emissive.setHex(options.glow); material.emissiveIntensity = options.glowStrength ?? 1.5 }
  if (options.opacity !== undefined && options.opacity < 1) { material.transparent = true; material.opacity = options.opacity; material.depthWrite = false }
  if (options.doubleSided) material.side = T.DoubleSide
  // Omega uses clean automotive paint, stainless steel and satin/gloss cladding without the buggy hex scale shader.
  material.userData.noScales = true
  return setRole(material, role)
}

/** Geometry gathered per material, then merged: one mesh a material. */
export class Batch {
  private readonly parts = new Map<T.Material, T.BufferGeometry[]>()

  /** Add a shape, moved and turned into place. The shape is consumed. */
  add(material: T.Material, geometry: T.BufferGeometry, at: readonly [number, number, number] = [0, 0, 0], turn: readonly [number, number, number] = [0, 0, 0], scale: readonly [number, number, number] = [1, 1, 1]): this {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry
    if (flat !== geometry) geometry.dispose()
    // Keep only what every primitive has, so any two shapes merge.
    for (const name of Object.keys(flat.attributes)) if (name !== 'position' && name !== 'normal' && name !== 'uv') flat.deleteAttribute(name)
    flat.applyMatrix4(new T.Matrix4().compose(new T.Vector3(...at), new T.Quaternion().setFromEuler(new T.Euler(...turn, 'YXZ')), new T.Vector3(...scale)))
    let list = this.parts.get(material)
    if (!list) this.parts.set(material, list = [])
    list.push(flat)
    return this
  }

  box(material: T.Material, size: readonly [number, number, number], at: readonly [number, number, number], turn: readonly [number, number, number] = [0, 0, 0]): this {
    return this.add(material, new T.BoxGeometry(...size), at, turn)
  }

  /** One mesh per material, named for it, under `parent`. The buckets are emptied. */
  build(parent: T.Object3D, name: string): T.Mesh[] {
    const meshes: T.Mesh[] = []
    for (const [material, list] of this.parts) {
      const merged = mergeGeometries(list, false)
      for (const g of list) g.dispose()
      if (!merged) continue
      merged.computeBoundingBox(); merged.computeBoundingSphere()
      const mesh = new T.Mesh(merged, material)
      const role = material.userData.showroom
      mesh.receiveShadow = !material.transparent && role !== 'glow' && role !== 'canopy' && role !== 'glass'
      mesh.name = `${name}:${String(role ?? 'trim')}${material.name ? `:${material.name}` : ''}`
      parent.add(mesh)
      meshes.push(mesh)
    }
    this.parts.clear()
    return meshes
  }
}

/** Triangles drawn under an object, visible or not. */
export function triangleCount(root: T.Object3D): number {
  let count = 0
  root.traverse(o => { if (o instanceof T.Mesh) count += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 })
  return count
}

/** Dispose every geometry and material under an object, once each, and report how many of each. */
export function disposeCraft(root: T.Object3D): { geometries: number; materials: number } {
  const geometries = new Set<T.BufferGeometry>(), materials = new Set<T.Material>()
  root.traverse(o => {
    if (!(o instanceof T.Mesh)) return
    geometries.add(o.geometry)
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m)
  })
  let released = 0
  for (const g of geometries) if (releaseVehicleGeometry(g)) released++
  for (const m of materials) m.dispose()
  root.removeFromParent()
  retire(root)
  return { geometries: released, materials: materials.size }
}
