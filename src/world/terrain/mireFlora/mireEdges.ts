import type { Material } from 'three/webgpu'

/** Build the material while planting under cover. LodRing takes ownership
 * when it queues a hidden draw. The shore may move again before that. */
export function mireEdges() {
  const pending = new Set<Material>()
  return {
    prepare(material: Material) {
      pending.add(material)
      return () => {
        pending.delete(material)
        return material
      }
    },
    dispose() {
      for (const material of pending) material.dispose()
      pending.clear()
    },
  }
}
