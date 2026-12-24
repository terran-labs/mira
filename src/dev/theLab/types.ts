import type * as THREE from 'three/webgpu'

export type Category = 'Structures' | 'Vegetation' | 'Vehicles' | 'Creatures' | 'FX'
export interface Model {
  object: THREE.Object3D
  update?(dt: number): void
  dispose?(): void
  radius?: number
  /** Water daylight for an underwater tile, 0 night to 1 noon; unset, the studio's dim 0.15. */
  daylight?: number
}
export interface Exhibit {
  id: string
  label: string
  category: Category | 'NPCs'
  build(look: number, ctx: {renderer: THREE.WebGPURenderer; camera: THREE.PerspectiveCamera}): Model | Promise<Model>
  parameters?: string[]
}
