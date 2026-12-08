import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import { attribute, float, materialEmissive, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { vehicleDecoration } from './decoration'
import { addLavaGlow, heatOwner } from './lavaGlow'
import { mergedSurfaces } from './mergeStatic'
import { addNightReadability } from './nightReadability'
import { applyShowroom, type Decorate } from './showroom'

type Standard = T.MeshStandardMaterial
type StandardNode = T.MeshStandardNodeMaterial
type Emission = NonNullable<StandardNode['emissiveNode']>

interface PackedGraph {
  readonly colorNode: Node<'vec3'>
  readonly emissiveNode: Node<'vec3'>
  readonly roughnessNode: Node<'float'>
  readonly metalnessNode: Node<'float'>
  decorated?: Emission
}

// Each mesh owns its paint, lights and heat. The graph's cache keys contain the
// packed layout, never an actor's colors, uniform instances, or material IDs.
const packedSources = new WeakMap<T.Object3D, readonly Standard[]>()
const packedSourcesByMat = new WeakMap<T.Material, readonly Standard[]>()
const packedGraphs = new Map<string, PackedGraph>()
let plainEmission: Emission | undefined
// 1-entry hot cache: Three.js runs uniform onObjectUpdate callbacks for the same mesh.
let cachedPackedObj: T.Object3D | null = null
let cachedPackedList: readonly Standard[] | undefined
function getPackedSources(object: T.Object3D | null | undefined, material?: T.Material | null): readonly Standard[] | undefined {
  if (object) {
    if (object === cachedPackedObj && cachedPackedList) return cachedPackedList
    const found = packedSources.get(object)
    if (found) {
      cachedPackedObj = object
      cachedPackedList = found
      return found
    }
  }
  return material ? packedSourcesByMat.get(material) : undefined
}

export function bindPackedSources(object: T.Object3D, material: T.Material, sources: readonly Standard[]): void {
  packedSources.set(object, sources)
  packedSourcesByMat.set(material, sources)
  if (object === cachedPackedObj) cachedPackedList = sources
}

export const PALETTE_SLOTS = 12
let sharedPaletteGraph: PackedGraph | undefined

export function packedPaletteGraph(): PackedGraph {
  if (sharedPaletteGraph) return sharedPaletteGraph
  // 3 mat4s for (color.rgb, roughness) + 3 mat4s for (emissive.rgb * intensity, metalness) = 12 slots.
  // Fixed uniform layout ensures every packed vehicle and LOD shares one vertex and one fragment shader.
  const crMats = [new T.Matrix4(), new T.Matrix4(), new T.Matrix4()]
  const emMats = [new T.Matrix4(), new T.Matrix4(), new T.Matrix4()]
  const fill = (object: T.Object3D | null | undefined, material: T.Material | null | undefined) => {
    const list = getPackedSources(object, material)
    const count = list ? Math.min(list.length, PALETTE_SLOTS) : 0
    for (let i = 0; i < count; i++) {
      const s = list![i]
      const m = i >> 2, o = (i & 3) << 2
      const cre = crMats[m].elements, eme = emMats[m].elements
      cre[o] = s.color.r; cre[o + 1] = s.color.g; cre[o + 2] = s.color.b; cre[o + 3] = s.roughness
      const ei = s.emissiveIntensity
      eme[o] = s.emissive.r * ei; eme[o + 1] = s.emissive.g * ei; eme[o + 2] = s.emissive.b * ei; eme[o + 3] = s.metalness
    }
    for (let i = count; i < PALETTE_SLOTS; i++) {
      const m = i >> 2, o = (i & 3) << 2
      const cre = crMats[m].elements, eme = emMats[m].elements
      cre[o] = 0; cre[o + 1] = 0; cre[o + 2] = 0; cre[o + 3] = 0.5
      eme[o] = 0; eme[o + 1] = 0; eme[o + 2] = 0; eme[o + 3] = 0
    }
  }
  const cr0 = uniform(crMats[0]).onObjectUpdate(({ object, material }) => { fill(object, material); return crMats[0] })
  const cr1 = uniform(crMats[1]).onObjectUpdate(() => crMats[1])
  const cr2 = uniform(crMats[2]).onObjectUpdate(() => crMats[2])
  const em0 = uniform(emMats[0]).onObjectUpdate(({ object, material }) => { fill(object, material); return emMats[0] })
  const em1 = uniform(emMats[1]).onObjectUpdate(() => emMats[1])
  const em2 = uniform(emMats[2]).onObjectUpdate(() => emMats[2])
  const idx = attribute('surfaceId', 'float').round().toVar()
  const w0 = vec4(idx.equal(0).select(1, 0), idx.equal(1).select(1, 0), idx.equal(2).select(1, 0), idx.equal(3).select(1, 0)).toVar()
  const w1 = vec4(idx.equal(4).select(1, 0), idx.equal(5).select(1, 0), idx.equal(6).select(1, 0), idx.equal(7).select(1, 0)).toVar()
  const w2 = vec4(idx.equal(8).select(1, 0), idx.equal(9).select(1, 0), idx.equal(10).select(1, 0), idx.equal(11).select(1, 0)).toVar()
  const cr = cr0.mul(w0).add(cr1.mul(w1)).add(cr2.mul(w2)).toVar()
  const em = em0.mul(w0).add(em1.mul(w1)).add(em2.mul(w2)).toVar()
  const vRM = vec2(cr.w, em.w).toVarying('vPackRM')
  sharedPaletteGraph = {
    colorNode: cr.xyz.toVarying('vPackColor'),
    emissiveNode: em.xyz.toVarying('vPackEmit'),
    roughnessNode: vRM.x,
    metalnessNode: vRM.y,
  }
  return sharedPaletteGraph
}

function packedGraph(sources: readonly Standard[]): PackedGraph {
  if (sources.length <= PALETTE_SLOTS) return packedPaletteGraph()
  let key = ''
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i]
    key += i === 0 ? `${s.roughness}/${s.metalness}` : `,${s.roughness}/${s.metalness}`
  }
  const cached = packedGraphs.get(key)
  if (cached) return cached

  const idx = attribute('surfaceId', 'float').round().toVar()
  let colorNode: Node<'vec3'> = vec3(0), emissiveNode: Node<'vec3'> = vec3(0)
  let roughnessNode: Node<'float'> = float(0), metalnessNode: Node<'float'> = float(0)
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i]
    const mask = idx.equal(i).select(1, 0).toVar()
    const fallbackColor = source.color.clone(), fallbackEmission = source.emissive.clone()
    const fallbackIntensity = source.emissiveIntensity
    const color = uniform(fallbackColor).onObjectUpdate(({ object }) => getPackedSources(object)?.[i]?.color ?? fallbackColor)
    const emissive = uniform(fallbackEmission).onObjectUpdate(({ object }) => getPackedSources(object)?.[i]?.emissive ?? fallbackEmission)
    const intensity = uniform(fallbackIntensity).onObjectUpdate(({ object }) => getPackedSources(object)?.[i]?.emissiveIntensity ?? fallbackIntensity)
    colorNode = colorNode.add(color.mul(mask))
    emissiveNode = emissiveNode.add(emissive.mul(intensity).mul(mask))
    roughnessNode = roughnessNode.add(mask.mul(source.roughness))
    metalnessNode = metalnessNode.add(mask.mul(source.metalness))
  }
  const vRM = vec2(roughnessNode, metalnessNode).toVarying('vPackRM')
  const graph = { colorNode: colorNode.toVarying('vPackColor'), emissiveNode: emissiveNode.toVarying('vPackEmit'), roughnessNode: vRM.x, metalnessNode: vRM.y }
  packedGraphs.set(key, graph)
  return graph
}

/**
 * The showroom owns the actual material instances and their tier switches. Share these
 * vehicles' plain shader nodes without sharing that ownership or changing other vehicles.
 * The regular showroom already shares the higher-tier graphs by their source signatures.
 */
export function applySharedPlainShowroom(root: T.Object3D): () => void {
  if (!heatOwner(root)) return applyShowroom(root, vehicleDecoration)
  const plain = new Set<T.Material>()
  root.traverse(object => {
    if (object instanceof T.Mesh && !Array.isArray(object.material)) plain.add(object.material)
  })

  const decorate: Decorate = Object.assign((group: T.Object3D) => {
    const packed = new Map<StandardNode, PackedGraph>()
    const basic = new Map<T.Mesh, Standard>()
    group.traverse(object => {
      if (!(object instanceof T.Mesh) || Array.isArray(object.material) || !plain.has(object.material)) return
      const source = object.material
      // Opt these particular materials into the existing per-object heat decoration.
      // They still belong to the craft and are disposed by the normal showroom lifecycle.
      source.userData.sharedShowroom = true
      const surfaces = mergedSurfaces.get(source)
      if (source instanceof T.MeshStandardNodeMaterial && surfaces) {
        bindPackedSources(object, source, surfaces)
        const graph = packedGraph(surfaces)
        source.colorNode = graph.colorNode
        source.roughnessNode = graph.roughnessNode
        source.metalnessNode = graph.metalnessNode
        source.emissiveNode = graph.decorated ?? graph.emissiveNode
        if (graph.decorated) source.userData.nightReadable = source.userData.lavaGlow = true
        packed.set(source, graph)
      } else if (source instanceof T.MeshStandardMaterial) {
        basic.set(object, source)
      }
    })

    // The existing plain night hook still edits each material's own emissive color.
    // Read that live value with the renderer's material reference before adding lava.
    addNightReadability(group)
    const converted = new Map<Standard, StandardNode>()
    const emission = plainEmission ?? materialEmissive
    for (const [mesh, source] of basic) {
      let material = converted.get(source)
      if (!material) {
        material = Object.assign(new T.MeshStandardNodeMaterial(), source)
        material.emissiveNode = emission
        if (plainEmission) material.userData.lavaGlow = true
        converted.set(source, material)
      }
      mesh.material = material
    }
    addLavaGlow(group)
    for (const [material, graph] of packed) {
      graph.decorated ??= material.emissiveNode ?? undefined
      material.emissiveNode = graph.decorated ?? null
    }
    for (const material of converted.values()) {
      plainEmission ??= material.emissiveNode ?? undefined
      material.emissiveNode = plainEmission ?? null
    }
  }, { decorationId: vehicleDecoration.decorationId })
  return applyShowroom(root, decorate, true)
}
