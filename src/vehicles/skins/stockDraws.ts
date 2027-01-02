import * as T from 'three/webgpu'
import { retainVehicleGeometry } from './geometryLifetime'
import { mergedMaterial, mergedSurfaces } from './mergeStatic'

type Palette = Record<string, T.MeshStandardMaterial>
interface Surface {
  name: string
  geometry: T.BufferGeometry
  roles: string[]
  packed: boolean
  cast: boolean
  receive: boolean
}

// A configuration delta can be mounted on a different base by the vehicle lab.
const bases = new WeakMap<T.Object3D, WeakMap<T.Object3D, Map<string, Surface[]>>>()

/** The baked parts have identity transforms. Cache their geometry and palette slots;
 * lamps, paint and shader uniforms belong to the truck that mounts them. */
export function stockDraws(base: T.Object3D, node: T.Object3D, key: string, palette: Palette, build: () => T.Group): T.Group {
  let nodes = bases.get(base)
  if (!nodes) bases.set(base, nodes = new WeakMap())
  let variants = nodes.get(node)
  if (!variants) nodes.set(node, variants = new Map())
  const cached = variants.get(key)
  if (cached) {
    const group = new T.Group()
    for (const surface of cached) {
      const materials = surface.roles.map(role => palette[role])
      const mesh = new T.Mesh(retainVehicleGeometry(surface.geometry), surface.packed ? mergedMaterial(materials) : materials[0])
      if (surface.packed) mesh.material.vertexColors = surface.geometry.hasAttribute('color')
      mesh.name = surface.name
      mesh.castShadow = surface.cast
      mesh.receiveShadow = surface.receive
      group.add(mesh)
    }
    return group
  }

  const group = build()
  const roles = new Map(Object.entries(palette).map(([key, value]) => [value, key]))
  const surfaces: Surface[] = []
  group.traverse(mesh => {
    if (!(mesh instanceof T.Mesh)) return
    const packed = mergedSurfaces.get(mesh.material)
    surfaces.push({
      name: mesh.name, geometry: retainVehicleGeometry(mesh.geometry),
      roles: (packed ?? [mesh.material]).map(material => roles.get(material)!),
      packed: !!packed, cast: mesh.castShadow, receive: mesh.receiveShadow,
    })
  })
  variants.set(key, surfaces)
  return group
}
