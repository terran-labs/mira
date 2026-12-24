/**
 * Strip unused fragment `colorNode` evaluation from opaque shadow-pass materials in Three.js r187.
 *
 * Three.js r187's `Renderer._getShadowNodes(material)` attaches `material.colorNode.a` to the
 * shadow depth override material for every material that defines `colorNode`, even when the
 * material is strictly opaque (`!transparent`, `alphaTest === 0`, no `opacityNode`/`maskNode`/
 * `alphaTestNode`/`castShadowNode`/`transmission`). On procedural TSL materials (`cave-rock`,
 * `MonumentSystem`, `showroom 2` vehicles), that forced full procedural noise and flake fragment
 * shaders (6-33 KB WGSL each) to compile and execute into depth-only shadow maps (`targets = []`),
 * only to discard the RGB result and read a constant alpha of 1.0.
 *
 * Stripping `colorNode` for strictly opaque shadow casters preserves `positionNode` (curve bending
 * and vertex displacement) and `depthNode` verbatim while collapsing all opaque shadow depth
 * fragment shaders to Three.js's trivial depth-only output (~0.4 KB, 1 shared module).
 */
import type * as THREE from 'three/webgpu'

interface ShadowMaterialLike {
  transparent?: boolean
  alphaHash?: boolean
  alphaTest?: number
  alphaMap?: unknown
  alphaTestNode?: { isNode?: boolean } | null
  opacityNode?: { isNode?: boolean } | null
  maskNode?: { isNode?: boolean } | null
  maskShadowNode?: { isNode?: boolean } | null
  castShadowNode?: { isNode?: boolean } | null
  transmission?: number
  transmissionNode?: { isNode?: boolean } | null
  backdropNode?: { isNode?: boolean } | null
}

interface ShadowNodesCacheEntry {
  version: number
  colorNode: unknown
  depthNode: unknown
  positionNode: unknown
}

interface ShadowNodeRendererLike {
  _getShadowNodes?(material: ShadowMaterialLike): ShadowNodesCacheEntry
}

const installedRenderers = new WeakSet<object>()

/**
 * True when a material's fragment shader cannot affect depth-only shadow rasterization
 * (no transparency, alpha hash, alpha test, discard mask, opacity node, transmission, or custom shadow color).
 */
export function isStrictlyOpaqueShadowCaster(material: ShadowMaterialLike | null | undefined): boolean {
  if (!material) return false
  if (material.transparent) return false
  if (material.alphaHash) return false
  if ((material.alphaTest ?? 0) > 0) return false
  if (material.alphaMap) return false
  if (material.alphaTestNode?.isNode) return false
  if (material.opacityNode?.isNode) return false
  if (material.maskNode?.isNode || material.maskShadowNode?.isNode) return false
  if (material.castShadowNode?.isNode) return false
  if ((material.transmission ?? 0) > 0 || material.transmissionNode?.isNode || material.backdropNode?.isNode) return false
  return true
}

export function installOpaqueShadowStrip(renderer: THREE.WebGPURenderer): void {
  const host = renderer as unknown as ShadowNodeRendererLike | null | undefined
  if (!host || typeof host._getShadowNodes !== 'function') return
  if (installedRenderers.has(host)) return
  installedRenderers.add(host)

  // Keep a stripped shadow view per Three.js cache entry instead of mutating entry.colorNode in place.
  // Toggling transparent or alphaTest without incrementing material.version still sees Three's original colorNode.
  const strippedEntries = new WeakMap<ShadowNodesCacheEntry, ShadowNodesCacheEntry>()
  const origGetShadowNodes = host._getShadowNodes
  host._getShadowNodes = function strippedGetShadowNodes(this: ShadowNodeRendererLike, material: ShadowMaterialLike): ShadowNodesCacheEntry {
    const entry = origGetShadowNodes.call(this, material)
    if (entry && entry.colorNode !== null && isStrictlyOpaqueShadowCaster(material)) {
      let stripped = strippedEntries.get(entry)
      if (!stripped) {
        stripped = {
          version: entry.version,
          colorNode: null,
          depthNode: entry.depthNode,
          positionNode: entry.positionNode,
        }
        strippedEntries.set(entry, stripped)
      } else {
        stripped.version = entry.version
        stripped.depthNode = entry.depthNode
        stripped.positionNode = entry.positionNode
      }
      return stripped
    }
    return entry
  }
}
