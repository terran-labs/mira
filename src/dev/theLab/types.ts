import type * as THREE from 'three/webgpu'
import type { RecipeId } from '../../../shared/recipes'

export type Category = 'Structures' | 'Vegetation' | 'Vehicles' | 'NPCs' | 'FX'
/** Where to look from: round and up, radians, and how wide the lens is, degrees. */
export interface View {
  yaw: number; pitch: number; lens: number
  /** What to look at in place of the whole model. It may move. */
  at?: THREE.Vector3
  /** Then how much of it the picture has to hold, metres, or how far off to stand. */
  across?: number
  away?: number
}
export interface Model {
  object: THREE.Object3D
  update?(dt: number): void
  dispose?(): void
  radius?: number
  /** What the picture has to hold, for a model a ball would frame too loosely and whose shader hides its size. Another box moves the camera. */
  readonly frame?: THREE.Box3
  /** Looked at from here from the moment it says so, until the visitor turns it. */
  readonly view?: View
  /** What to say under it, in place of its name. */
  caption?: string
  /** Water daylight for an underwater tile, 0 night to 1 noon; unset, the studio's dim 0.15. */
  daylight?: number
  /** A creature that is not under water: it stands in the studio's own light, on a floor of its own, and casts a shadow. */
  readonly dry?: boolean
  /** Every lamp is out, and it is seen by the light it gives itself. */
  readonly unlit?: boolean
  /** Whether this is a part of the animal itself, where somebody else stands with it. Unset, all of it is but the ground. */
  own?(node: THREE.Object3D): boolean
  /** Take the animal through everything it does, stopping for a look every so often, and leave it as it was. */
  through?(look: () => void): void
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
  category: Category
  build(look: number, ctx: {renderer: THREE.WebGPURenderer; camera: THREE.PerspectiveCamera}): Model | Promise<Model>
  parameters?: string[]
  /** Used until the visitor picks a biome or follows a link that names one. */
  defaultBiome?: RecipeId
  /** The same in every biome, so there is no lineup of it. */
  single?: boolean
}
