import * as THREE from 'three/webgpu'
import { nodeObject } from 'three/tsl'

/**
 * High-triangle fine flora groups (groundcover grass blades, underwater seabed flora/reefs)
 * that do not contribute meaningful half-resolution GTAO / SSS contact occlusion and can be
 * skipped during PostChain's half-res prepass while remaining untouched in the main beauty pass.
 */
const skippedByScene = new WeakMap<THREE.Scene, Set<THREE.Object3D>>()
const normalsOnlySkippedByScene = new WeakMap<THREE.Scene, Set<THREE.Object3D>>()

export function registerPrePassSkip(scene: THREE.Scene, obj: THREE.Object3D): () => void {
  let set = skippedByScene.get(scene)
  if (!set) {
    set = new Set()
    skippedByScene.set(scene, set)
  }
  set.add(obj)
  return () => {
    set?.delete(obj)
  }
}

export function getPrePassSkip(scene: THREE.Scene): ReadonlySet<THREE.Object3D> | undefined {
  return skippedByScene.get(scene)
}

/**
 * Skip an object during normals-only prepass (`!giOn`, e.g. the depthWrite=false infinite sky
 * dome) while still drawing it when SSGI (`giOn`) needs its radiance in the prepass.
 */
export function registerNormalsOnlyPrePassSkip(scene: THREE.Scene, obj: THREE.Object3D): () => void {
  let set = normalsOnlySkippedByScene.get(scene)
  if (!set) {
    set = new Set()
    normalsOnlySkippedByScene.set(scene, set)
  }
  set.add(obj)
  return () => {
    set?.delete(obj)
  }
}

export function getNormalsOnlyPrePassSkip(scene: THREE.Scene): ReadonlySet<THREE.Object3D> | undefined {
  return normalsOnlySkippedByScene.get(scene)
}

class NormalsPrePassSwitchNode extends THREE.Node {
  private readonly full: THREE.Node
  private readonly fallback: THREE.Node

  constructor(full: THREE.Node, fallback: THREE.Node) {
    super()
    this.full = full
    this.fallback = fallback
  }

  private pick(builder: THREE.NodeBuilder): THREE.Node {
    const ctx = builder.context as { normalsOnly?: boolean } | undefined
    return ctx?.normalsOnly ? this.fallback : this.full
  }

  override getNodeType(builder: THREE.NodeBuilder): string {
    return this.pick(builder).getNodeType(builder) ?? 'float'
  }

  override setup(builder: THREE.NodeBuilder): THREE.Node {
    return this.pick(builder)
  }
}

/**
 * Replace an expensive albedo, roughness, emissive, or AO node with a trivial constant
 * during PostChain's normals-only half-res prepass (`builder.context.normalsOnly === true`),
 * where MRT writes only `normalView` + depth and discards colour output completely.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function skipInNormalsPrePass<T = any>(full: T, fallback: any): T {
  return nodeObject(new NormalsPrePassSwitchNode(full as THREE.Node, fallback as THREE.Node)) as unknown as T
}
