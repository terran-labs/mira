import * as THREE from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import { attribute, float, uniform, vec2, vec3 } from 'three/tsl'
import { vehicleDecoration } from './decoration'
import { heatOwner } from './lavaGlow'
import { mergedSurfaces } from './mergeStatic'
import { PALETTE_SLOTS, bindPackedSources, packedPaletteGraph } from './sharedPlain'
import type { Decorate } from './showroom'

type Paint = { body: THREE.Color; accent: THREE.Color }
type Standard = THREE.MeshStandardMaterial
type StandardNode = THREE.MeshStandardNodeMaterial

interface DistanceGraph {
  color: Node<'vec3'>
  emission: Node<'vec3'>
  roughness: Node<'float'>
  metalness: Node<'float'>
  decorated?: NonNullable<StandardNode['emissiveNode']>
}

const paintByMaterial = new WeakMap<THREE.Material, Paint>()
let lastPaintMat: THREE.Material | undefined
let lastPaintVal: Paint | undefined
const paintOf = (material: THREE.Material | null | undefined): Paint | undefined => {
  if (!material) return undefined
  if (material === lastPaintMat) return lastPaintVal
  lastPaintMat = material
  return lastPaintVal = paintByMaterial.get(material)
}
const fallback = new THREE.Color()
const colorOf = (key: keyof Paint) => uniform(fallback.clone()).onObjectUpdate(({ material }) =>
  paintOf(material)?.[key] || fallback)
const paint = { body: colorOf('body'), accent: colorOf('accent') }
const distanceGraphs = new Map<string, DistanceGraph>()

const nearSources = new WeakMap<THREE.Material, readonly Standard[]>()
let lastNearMat: THREE.Material | undefined
let lastNearVal: readonly Standard[] | undefined
const nearOf = (material: THREE.Material | null | undefined): readonly Standard[] | undefined => {
  if (!material) return undefined
  if (material === lastNearMat) return lastNearVal
  lastNearMat = material
  return lastNearVal = nearSources.get(material)
}
const nearGraphs = new Map<string, DistanceGraph>()

// The near hull includes live brake, headlamp and cockpit emission. Bind the source
// colours on each draw so two buggies can share a program and still light independently.
function nearGraph(material: StandardNode, sources: readonly Standard[]): DistanceGraph {
  nearSources.set(material, sources)
  if (material === lastNearMat) lastNearVal = sources
  let key = ''
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i]
    if (i > 0) key += '|'
    key += `${s.roughness},${s.metalness},${s.emissiveIntensity}`
  }
  const cached = nearGraphs.get(key)
  if (cached) return cached
  const index = attribute('surfaceId', 'float').round().toVar()
  let color: Node<'vec3'> = vec3(0), emission: Node<'vec3'> = vec3(0), hasEmission = false
  let roughness: Node<'float'> = float(0), metalness: Node<'float'> = float(0)
  for (let i = 0; i < sources.length; i++) {
    const surface = sources[i]
    const read = (field: 'color' | 'emissive') => uniform(new THREE.Color()).onObjectUpdate(
      ({material}) => nearOf(material)?.[i]?.[field] || fallback)
    const mask = index.equal(i).select(1, 0).toVar()
    color = color.add(read('color').mul(mask))
    if (surface.emissiveIntensity !== 0) {
      hasEmission = true
      emission = emission.add(read('emissive').mul(surface.emissiveIntensity).mul(mask))
    }
    if (surface.roughness !== 0) roughness = roughness.add(mask.mul(surface.roughness))
    if (surface.metalness !== 0) metalness = metalness.add(mask.mul(surface.metalness))
  }
  const vRM = vec2(roughness, metalness).toVarying('vNearRM')
  const graph = { color: color.toVarying('vNearColor'), emission: hasEmission ? emission.toVarying('vNearEmit') : emission, roughness: vRM.x, metalness: vRM.y }
  nearGraphs.set(key, graph)
  return graph
}

function distanceGraph(sources: readonly Standard[], colors: Paint): DistanceGraph {
  let key = ''
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i]
    if (i > 0) key += '|'
    const cTag = s.color === colors.body ? 'B' : s.color === colors.accent ? 'A' : `${s.color.r},${s.color.g},${s.color.b}`
    key += `${cTag};${s.emissive.r},${s.emissive.g},${s.emissive.b};${s.emissiveIntensity};${s.roughness};${s.metalness}`
  }
  const previous = distanceGraphs.get(key)
  if (previous) return previous

  const index = attribute('surfaceId', 'float').round().toVar()
  let color: Node<'vec3'> = vec3(0), emission: Node<'vec3'> = vec3(0), hasEmission = false
  let roughness: Node<'float'> = float(0), metalness: Node<'float'> = float(0)
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i]
    const mask = index.equal(i).select(1, 0).toVar()
    const tint = source.color === colors.body ? paint.body
      : source.color === colors.accent ? paint.accent
        : vec3(source.color.r, source.color.g, source.color.b)
    color = color.add(tint.mul(mask))
    const em = source.emissive
    if (source.emissiveIntensity !== 0 && (em.r !== 0 || em.g !== 0 || em.b !== 0)) {
      hasEmission = true
      emission = emission.add(vec3(em.r, em.g, em.b).mul(source.emissiveIntensity).mul(mask))
    }
    if (source.roughness !== 0) roughness = roughness.add(mask.mul(source.roughness))
    if (source.metalness !== 0) metalness = metalness.add(mask.mul(source.metalness))
  }
  const vRM = vec2(roughness, metalness).toVarying('vDistRM')
  const graph = { color: color.toVarying('vDistColor'), emission: hasEmission ? emission.toVarying('vDistEmit') : emission, roughness: vRM.x, metalness: vRM.y }
  distanceGraphs.set(key, graph)
  return graph
}

/** The buggy's packed surfaces share plain graphs. The showroom
 * still owns each material and its tier switches, and the skin owns all posed buffers. */
export function decorateBuggyDistance(roots: readonly THREE.Object3D[], colors: Paint, near: readonly THREE.Object3D[] = []): Decorate {
  const entries: { mesh: THREE.Mesh; plain: StandardNode; sources: readonly Standard[] }[] = []
  const liveSources = new Set<StandardNode>()
  const collect = (list: readonly THREE.Object3D[], isNear: boolean) => {
    for (let i = 0; i < list.length; i++) list[i].traverse(mesh => {
      if (!(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardNodeMaterial)) return
      const sources = mergedSurfaces.get(mesh.material)
      if (isNear) liveSources.add(mesh.material)
      if (sources) entries.push({ mesh, plain: mesh.material, sources })
    })
  }
  collect(roots, false)
  collect(near, true)

  return Object.assign((root: THREE.Object3D) => {
    const applied: [StandardNode, { decorated?: NonNullable<StandardNode['emissiveNode']> }][] = []
    if (heatOwner(root)) {
      for (const { mesh, plain, sources } of entries) {
        if (mesh.material !== plain) continue
        if (sources.length <= PALETTE_SLOTS) {
          bindPackedSources(mesh, plain, sources)
          const graph = packedPaletteGraph()
          plain.colorNode = graph.colorNode
          plain.roughnessNode = graph.roughnessNode
          plain.metalnessNode = graph.metalnessNode
          plain.emissiveNode = graph.decorated ?? graph.emissiveNode
          plain.userData.sharedShowroom = true
          if (graph.decorated) plain.userData.nightReadable = plain.userData.lavaGlow = true
          applied.push([plain, graph])
          continue
        }
        const graph = liveSources.has(plain) ? nearGraph(plain, sources) : distanceGraph(sources, colors)
        paintByMaterial.set(plain, colors)
        if (plain === lastPaintMat) lastPaintVal = colors
        plain.colorNode = graph.color
        plain.roughnessNode = graph.roughness
        plain.metalnessNode = graph.metalness
        plain.emissiveNode = graph.decorated ?? graph.emission
        // This opts into the existing per-object heat node without making the material
        // a pooled showroom material. Dispose still belongs to this skin.
        plain.userData.sharedShowroom = true
        if (graph.decorated) plain.userData.nightReadable = plain.userData.lavaGlow = true
        applied.push([plain, graph])
      }
    }
    vehicleDecoration(root)
    for (const [plain, graph] of applied) {
      graph.decorated ??= plain.emissiveNode ?? undefined
      plain.emissiveNode = graph.decorated ?? null
    }
  }, { decorationId: vehicleDecoration.decorationId })
}
