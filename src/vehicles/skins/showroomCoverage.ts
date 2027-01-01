import * as T from 'three/webgpu'
import type { EffectiveQuality } from '../../core/quality'

type Attribute = T.BufferAttribute | T.InterleavedBufferAttribute

/** Equal vertex formats can share a pipeline even when each vehicle owns its buffers. */
function layout(mesh: T.Mesh, geometry: T.BufferGeometry, castShadow: boolean): string {
  const buffers = new Map<T.InterleavedBuffer | T.BufferAttribute, number>()
  const attribute = (a: Attribute): string => {
    const buffer = a instanceof T.InterleavedBufferAttribute ? a.data : a
    if (!buffers.has(buffer)) buffers.set(buffer, buffers.size)
    const parts = [buffers.get(buffer)!, a.constructor.name, a.array.constructor.name, a.itemSize, +a.normalized]
    if (a instanceof T.InterleavedBufferAttribute) {
      parts.push(a.data.stride, a.offset)
      if ('meshPerAttribute' in a.data && typeof a.data.meshPerAttribute === 'number') parts.push(a.data.meshPerAttribute)
    } else {
      parts.push(a.gpuType)
      if (a instanceof T.InstancedBufferAttribute) parts.push(a.meshPerAttribute, a.count, a.usage)
    }
    return parts.join('/')
  }
  const parts = [mesh.type, geometry instanceof T.InstancedBufferGeometry, geometry.index?.array.constructor.name ?? 'unindexed',
    castShadow, mesh.receiveShadow, mesh.matrixWorld.determinant() < 0,
    mesh.customDepthMaterial?.uuid, mesh.customDepthMaterial?.version, mesh.customDistanceMaterial?.uuid, mesh.customDistanceMaterial?.version]
  for (const name of Object.keys(geometry.attributes).sort()) parts.push(name, attribute(geometry.attributes[name]))
  if (mesh instanceof T.InstancedMesh) parts.push(attribute(mesh.instanceMatrix),
    mesh.instanceColor ? attribute(mesh.instanceColor) : '', !!mesh.morphTexture)
  // These bind object-specific skeletons, draw batches or morph textures. Keep their proof private.
  if (('isSkinnedMesh' in mesh && mesh.isSkinnedMesh) || ('isBatchedMesh' in mesh && mesh.isBatchedMesh) ||
    Object.keys(geometry.morphAttributes).length) parts.push(mesh.uuid)
  return parts.join('|')
}

type Sources = Map<T.Mesh, boolean> // each live source and whether it also submitted a shadow
type Context = { quality: EffectiveQuality; revision: number; level: number; environment: T.Texture | null; fogNode: unknown }
type Layouts = Context & { version: number; layouts: Map<string, Sources> }
const scenes = new WeakMap<T.Scene, WeakMap<T.Material, Layouts>>()
const holdings = new WeakMap<T.Mesh, Map<T.Material, { geometry: T.BufferGeometry; sources: Sources; release(): void }>>()

function matches(proof: Layouts, material: T.Material, context: Context): boolean {
  return proof.version === material.version && proof.quality === context.quality && proof.revision === context.revision &&
    proof.level === context.level && proof.environment === context.environment && proof.fogNode === context.fogNode
}

export function hasShowroomDraw(mesh: T.Mesh, material: T.Material, scene: T.Scene, context: Context,
  castShadow: boolean, shadowsOn: boolean): boolean {
  const proof = scenes.get(scene)?.get(material)
  if (!proof || !matches(proof, material, context)) return false
  const sources = proof.layouts.get(layout(mesh, mesh.geometry, castShadow))
  if (!sources?.size) return false
  if (!castShadow || !shadowsOn) return true
  for (const shadow of sources.values()) if (shadow) return true
  return false
}

export function recordShowroomDraw(mesh: T.Mesh, geometry: T.BufferGeometry, material: T.Material,
  scene: T.Scene, context: Context, shadowDrawn: boolean): void {
  let materials = scenes.get(scene)
  if (!materials) scenes.set(scene, materials = new WeakMap())
  let proof = materials.get(material)
  if (!proof || !matches(proof, material, context)) materials.set(material, proof = { ...context, version: material.version, layouts: new Map() })
  const key = layout(mesh, geometry, mesh.castShadow)
  let sources = proof.layouts.get(key)
  if (!sources) proof.layouts.set(key, sources = new Map())
  let held = holdings.get(mesh)
  if (!held) holdings.set(mesh, held = new Map())
  const previous = held.get(material)
  if (previous?.sources === sources && previous.geometry === geometry) {
    if (shadowDrawn) sources.set(mesh, true)
    return
  }
  previous?.release()
  proof.layouts.set(key, sources)
  sources.set(mesh, shadowDrawn)
  // Dropping Three's last render object frees its pipeline even if another undrawn
  // vehicle owns the same paint. Only actually submitted, still-owned draws count.
  const release = () => {
    sources.delete(mesh)
    if (!sources.size) proof.layouts.delete(key)
    held.delete(material)
    geometry.removeEventListener('dispose', release)
    material.removeEventListener('dispose', release)
  }
  geometry.addEventListener('dispose', release)
  material.addEventListener('dispose', release)
  held.set(material, { geometry, sources, release })
}

export function forgetShowroomDraws(mesh: T.Mesh): void {
  const held = holdings.get(mesh)
  if (held) for (const entry of held.values()) entry.release()
  holdings.delete(mesh)
}
