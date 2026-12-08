import type { Object3D } from 'three/webgpu'

/**
 * Compose `object`'s matrix now and stop recomposing it every frame.
 *
 * In three r187 a node whose matrixAutoUpdate is on recomposes its matrix in every scene walk
 * (once per scene render: each shadow cascade, the prepass, the main pass) and so forces its
 * whole subtree to recompute world matrices, moved or not. Landmarks are placed once and only
 * re-seated across the wrap seam, so they keep their matrices themselves: call updateMatrix() on
 * the object after any later change to its position, rotation or scale. With the scene's root
 * static (Game.ts), an unmoved landmark then costs nothing in the walk.
 */
export function freezeMatrix(object: Object3D): void {
  object.updateMatrix()
  object.matrixAutoUpdate = false
}
