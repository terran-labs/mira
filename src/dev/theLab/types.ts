import type * as THREE from 'three/webgpu'

export type Category = 'Structures' | 'Vegetation' | 'Vehicles' | 'Creatures' | 'FX'
export interface Model {
  object: THREE.Object3D
  update?(dt: number): void
  dispose?(): void
  radius?: number
  /** Water daylight for an underwater tile, 0 night to 1 noon; unset, the studio's dim 0.15. */
  daylight?: number
  /** A creature that is not under water: it stands in the studio's own light, on a floor of its own, and casts a shadow. */
  dry?: boolean
  /** 0 to 1: how much of the picture before this one still shows, for a model that has just jumped. */
  readonly fade?: number
  /** What a visitor may choose about it, as it stands now. */
  choices?(): Choice[]
}
/** One thing to choose, shown as a list and kept in the address under its id. */
export interface Choice {
  id: string
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  set(value: string): void
}
export interface Exhibit {
  id: string
  label: string
  category: Category | 'NPCs'
  build(look: number, ctx: {renderer: THREE.WebGPURenderer; camera: THREE.PerspectiveCamera}): Model | Promise<Model>
  parameters?: string[]
  /** The same in every biome, so there is no lineup of it. */
  single?: boolean
}
