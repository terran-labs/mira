import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import { attribute, float, materialEmissive, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { vehicleDecoration } from './decoration'
import { addLavaGlow, heatOwner } from './lavaGlow'
import { mergedSurfaces } from './mergeStatic'
import { addNightReadability } from './nightReadability'
import { applyShowroom, roleOf, twinSources, type Decorate } from './showroom'
import { addWetSurface, wetDarkening } from './wetSurface'
import { PALETTE_SLOTS, paletteSum, paletteWeights } from './palette'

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
export function getPackedSources(object: T.Object3D | null | undefined, material?: T.Material | null): readonly Standard[] | undefined {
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

export { PALETTE_SLOTS }
/** Palette slots per packed matrix (one vec4 a slot, four columns). */
const MATS = PALETTE_SLOTS / 4
let sharedPaletteGraph: PackedGraph | undefined

export function packedPaletteGraph(): PackedGraph {
  if (sharedPaletteGraph) return sharedPaletteGraph
  // MATS mat4s for (color.rgb, roughness) + MATS mat4s for (emissive.rgb * intensity, metalness):
  // PALETTE_SLOTS slots. A fixed uniform layout lets every packed vehicle and level share one
  // vertex and one fragment shader. Sixteen, not twelve: Omega's body has fourteen surfaces,
  // and with twelve its distant build compiled a shader of its own (about 59 KB of WGSL).
  const crMats = Array.from({ length: MATS }, () => new T.Matrix4())
  const emMats = Array.from({ length: MATS }, () => new T.Matrix4())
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
  // The first matrix of each set fills both sets for the object being drawn.
  const crU = crMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object, material }) => { fill(object, material); return mat } : () => mat))
  const emU = emMats.map((mat, m) => uniform(mat).onObjectUpdate(m === 0 ? ({ object, material }) => { fill(object, material); return mat } : () => mat))
  const w = paletteWeights(attribute('surfaceId', 'float').round().toVar())
  const cr = paletteSum(crU, w), em = paletteSum(emU, w)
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
 * A distant silhouette's paint: the only surface of the merged plain bodies' palette shader, so
 * the outline that replaces the medium model at 120 metres compiles no program of its own and
 * shades as that body does (it takes the same shadows too). `paint` stays the craft's: the
 * palette reads its colour at each draw. The geometry gains a `surfaceId` of zeros once.
 */
export function silhouetteMaterial(mesh: T.Mesh, paint: Standard): StandardNode {
  const material = paletteMaterial(paint)
  material.userData.sharedShowroom = true
  paletteGeometry(mesh)
  mesh.material = material
  mesh.receiveShadow = true
  bindPackedSources(mesh, material, [paint])
  return material
}

/** Persistent pooled palette materials by face side so all plain packed parts and bodies share one NodeBuilder build. */
const sharedPalettePool = new Map<T.Side, StandardNode>()

export function sharedPaletteMaterial(side: T.Side): StandardNode {
  let material = sharedPalettePool.get(side)
  if (!material) {
    const graph = packedPaletteGraph()
    material = new T.MeshStandardNodeMaterial()
    material.side = side
    material.name = side === T.FrontSide ? 'shared-plain-palette' : `shared-plain-palette-${side}`
    material.colorNode = graph.colorNode
    material.roughnessNode = graph.roughnessNode
    material.metalnessNode = graph.metalnessNode
    material.emissiveNode = graph.decorated ?? graph.emissiveNode
    material.userData = { sharedShowroom: true, paletteDrawn: true, persistentPalette: true }
    if (graph.decorated) material.userData.nightReadable = material.userData.lavaGlow = true
    sharedPalettePool.set(side, material)
  }
  return material
}

/** A material the palette draws with `paint` as its one surface (used by silhouettes that expose `.color`). */
function paletteMaterial(paint: Standard): StandardNode {
  const graph = packedPaletteGraph(), material = new T.MeshStandardNodeMaterial()
  material.colorNode = graph.colorNode
  material.roughnessNode = graph.roughnessNode
  material.metalnessNode = graph.metalnessNode
  material.emissiveNode = graph.emissiveNode
  // Not drawn (the palette reads `paint`), but whoever asks the material gets the paint's numbers.
  material.color = paint.color
  material.roughness = paint.roughness
  material.metalness = paint.metalness
  material.emissive = paint.emissive
  material.emissiveIntensity = paint.emissiveIntensity
  material.userData.paletteDrawn = true
  return material
}

/** Surface 0 everywhere, once: the attribute the palette (and its wet film table) read. */
function paletteGeometry(mesh: T.Mesh): void {
  const { geometry } = mesh
  if (!geometry.getAttribute('surfaceId')) geometry.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(geometry.getAttribute('position').count), 1))
}

/**
 * Whether the palette draws a plain part exactly as its own material would: one opaque standard
 * paint with no textures, on a plain mesh. Anything else keeps the converted material below.
 * An instanced part is drawn by the palette only in its far copy (`twinSources`, a remote vehicle
 * past the plain-paint distance: showroom.ts faceForward), where it takes the body's night fill
 * like the rest of the distant vehicle; near it keeps the converted material.
 */
function paletteDrawable(mesh: T.Mesh, m: Standard, includeFutureTwins = false): boolean {
  const instanced = mesh as Partial<T.InstancedMesh>
  return !(m instanceof T.MeshPhysicalMaterial) && !m.transparent && m.opacity === 1 && !m.alphaTest && !m.vertexColors && !m.flatShading && !m.wireframe
    && !m.map && !m.normalMap && !m.bumpMap && !m.roughnessMap && !m.metalnessMap && !m.emissiveMap && !m.aoMap && !m.lightMap && !m.alphaMap && !m.envMap && !m.displacementMap
    && (!instanced.isInstancedMesh || ((includeFutureTwins || twinSources.has(m)) && !instanced.instanceColor)) && !(mesh as Partial<T.SkinnedMesh>).isSkinnedMesh && !mesh.morphTargetInfluences
}

/**
 * Once the silhouette is attached (the glow reads the owning vehicle): the merged bodies' night
 * fill, lava glow and wet film, the ones the body it replaces at 120 metres wears.
 */
export function dressSilhouette(mesh: T.Mesh<T.BufferGeometry, StandardNode>, paint: Standard): void {
  const material = mesh.material, graph = packedPaletteGraph()
  if (graph.decorated) {
    material.emissiveNode = graph.decorated
    material.userData.nightReadable = material.userData.lavaGlow = true
  } else {
    vehicleDecoration(mesh)
    // Keep it for the bodies only when complete: without an owner there is no lava glow.
    if (heatOwner(mesh)) graph.decorated = material.emissiveNode ?? undefined
  }
  addWetSurface(material, null, [wetDarkening('paint', paint.roughness)], true, mesh)
}

/**
 * The showroom owns the actual material instances and their tier switches. Share these
 * vehicles' plain shader nodes without sharing that ownership or changing other vehicles.
 * The regular showroom already shares the higher-tier graphs by their source signatures.
 */
export function applySharedPlainShowroom(root: T.Object3D, options: { metallicPaint?: boolean } = {}): () => void {
  // A vehicle asking for metallic paint (Omega, issue 532) tags its paint surfaces, merged ones
  // included; showroom.ts draws them multi-layer from the clear coat tier up (paint.metallicClearcoat).
  if (options.metallicPaint) {
    root.traverse(object => {
      if (!(object instanceof T.Mesh) || Array.isArray(object.material)) return
      for (const s of mergedSurfaces.get(object.material) ?? [object.material]) {
        if (s instanceof T.MeshStandardMaterial && roleOf(s, object.name) === 'paint') s.userData.metallicPaint = true
      }
    })
  }
  if (!heatOwner(root)) return applyShowroom(root, vehicleDecoration)
  const plain = new Set<T.Material>()
  root.traverse(object => {
    if (object instanceof T.Mesh && !Array.isArray(object.material)) {
      plain.add(object.material)
      // Give palette-eligible geometries their zeroed surfaceId before higher tiers warm so
      // entering tier 0 later never mutates RenderObject.getGeometryCacheKey() or showroomCoverage.
      if (object.material instanceof T.MeshStandardMaterial && paletteDrawable(object, object.material, true)) {
        paletteGeometry(object)
      }
    }
  })

  const decorate: Decorate = Object.assign((group: T.Object3D) => {
    const packed = new Map<StandardNode, PackedGraph>()
    const basic = new Map<T.Mesh, Standard>()
    const split = new Set<StandardNode>()
    const palette = new Map<Standard, StandardNode>()
    group.traverse(object => {
      if (!(object instanceof T.Mesh) || Array.isArray(object.material)) return
      const source = object.material
      // A distant part's single-sided copy is drawn for the plain part it copies.
      const part = plain.has(source) ? source as Standard : twinSources.get(source)
      if (!part || !plain.has(part)) return
      // Opt these particular materials into the existing per-object heat decoration.
      // They still belong to the craft and are disposed by the normal showroom lifecycle.
      source.userData.sharedShowroom = true
      if (source instanceof T.MeshStandardMaterial && paletteDrawable(object, source)) {
        // An unmerged plain part: share the single pooled palette material for this side, so
        // every plain wheel, trim, flap, gear, and merged body compiles one NodeBuilder graph.
        let material = palette.get(source)
        if (!material) {
          material = sharedPaletteMaterial(source.side)
          palette.set(source, material)
        }
        paletteGeometry(object)
        bindPackedSources(object, material, [part])
        object.material = material
        const graph = packedPaletteGraph()
        material.emissiveNode = graph.decorated ?? graph.emissiveNode
        if (graph.decorated) material.userData.nightReadable = material.userData.lavaGlow = true
        packed.set(material, graph)
        return
      }
      const surfaces = mergedSurfaces.get(source)
      if (source instanceof T.MeshStandardNodeMaterial && surfaces) {
        if (surfaces.length <= PALETTE_SLOTS && !source.transparent && !source.flatShading) {
          const material = sharedPaletteMaterial(source.side)
          bindPackedSources(object, material, surfaces)
          object.material = material
          const graph = packedPaletteGraph()
          material.emissiveNode = graph.decorated ?? graph.emissiveNode
          if (graph.decorated) material.userData.nightReadable = material.userData.lavaGlow = true
          packed.set(material, graph)
          return
        }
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
      } else if (source instanceof T.MeshStandardNodeMaterial && !source.emissiveNode) {
        // Glass split at the waterline (showroom.ts plainSplit): the converted parts' glow, not a graph a vehicle.
        split.add(source)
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
        // A physical source (Cyber's clear-coated glass) stays physical: a standard copy would drop its coat.
        material = Object.assign(source instanceof T.MeshPhysicalMaterial ? new T.MeshPhysicalNodeMaterial() : new T.MeshStandardNodeMaterial(), source)
        material.emissiveNode = emission
        if (plainEmission) material.userData.lavaGlow = true
        converted.set(source, material)
      }
      mesh.material = material
    }
    for (const material of split) {
      material.emissiveNode = emission
      material.userData.lavaGlow = plainEmission !== undefined
    }
    addLavaGlow(group)
    for (const [material, graph] of packed) {
      graph.decorated ??= material.emissiveNode ?? undefined
      material.emissiveNode = graph.decorated ?? null
    }
    for (const material of [...converted.values(), ...split]) {
      plainEmission ??= material.emissiveNode ?? undefined
      material.emissiveNode = plainEmission ?? null
    }
  }, { decorationId: vehicleDecoration.decorationId })
  return applyShowroom(root, decorate, true)
}
