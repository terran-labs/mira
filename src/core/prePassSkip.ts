import type * as THREE from 'three/webgpu'

/**
 * High-triangle fine flora groups (groundcover grass blades, underwater seabed flora/reefs)
 * that do not contribute meaningful half-resolution GTAO / SSS contact occlusion and can be
 * skipped during PostChain's half-res prepass while remaining untouched in the main beauty pass.
 */
const skippedByScene = new WeakMap<THREE.Scene, Set<THREE.Object3D>>()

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
