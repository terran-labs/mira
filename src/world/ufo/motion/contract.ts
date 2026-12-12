/**
 * Local structural copies of the two contracts published on branch ufo/craft-lab (issue #630):
 * `src/world/ufo/craft/types.ts` (the Craft and its anchors) and
 * `src/dev/theLab/ufoStudiesMounts.ts` (the lab study mount).
 *
 * Those files live in paths this branch does not own, so until the branches are joined this
 * branch keeps the subset it reads here. Every field below has the same name and type as the
 * published one, so a real `Craft` is a `CraftLike` and the page's `UfoLabContext` satisfies
 * the one here. After the join, these can become `import type` re-exports in one line each.
 */
import type * as THREE from 'three/webgpu'

export type Vec3 = readonly [number, number, number]

/** The published class ids (craft/types.ts `CraftClassId`). */
export type CraftClassId =
  | 'orb' | 'saucer' | 'pyramid' | 'monolith' | 'capsule' | 'triangle' | 'cigar'
  | 'lens' | 'jellyfish' | 'cube-sphere' | 'cloudship' | 'corona'

export interface CraftLight {
  readonly position: Vec3
  readonly colour: Vec3
  readonly size: number
  readonly kind: 'orb' | 'running' | 'core' | 'rim'
  readonly phase: number
}

export interface HullEnvelope {
  readonly sections: readonly { readonly y: number; readonly rx: number; readonly rz: number }[]
  readonly bottomY: number
  readonly topY: number
  readonly crest: readonly Vec3[]
  readonly boundingRadius: number
}

export interface CraftAnchors {
  readonly centreOfLift: Vec3
  readonly undersideEmitter: { readonly position: Vec3; readonly normal: Vec3; readonly radius: number }
  readonly lights: readonly CraftLight[]
  readonly hullEnvelope: HullEnvelope
}

/**
 * What motion, behaviour and sound read from a craft: a subset of the published `Craft`.
 * `setPresence` and `setLightLevels` are optional hooks the stand-ins implement; the
 * published Craft does not have them yet (a request to the craft builder, see the notes).
 */
export interface CraftLike {
  readonly classId: CraftClassId
  readonly seed: number
  readonly scale: number
  readonly object: THREE.Group
  readonly anchors: CraftAnchors
  update(dt: number): void
  dispose(): void
  /** 0 not here, 1 fully here; `dissolve` 0..1 how much of the hull is broken into noise; `glow` extra light. */
  setPresence?(presence: number, dissolve: number, glow: number): void
  /** One level per anchor light, 0..1 or more. */
  setLightLevels?(levels: ArrayLike<number>): void
}

/** ufoStudiesMounts.ts `UfoLabContext`. */
export interface UfoLabContext {
  readonly signal: AbortSignal
  readonly query: URLSearchParams
  save(key: string, value: string): void
  readonly portal: boolean
}

export type UfoLabSlot = 'arrivals' | 'behaviour' | 'tractor-beam' | 'sound'
export type UfoLabMount = (container: HTMLElement, ctx: UfoLabContext) => () => void
export interface UfoLabStudy {
  readonly slot: UfoLabSlot
  readonly mount: UfoLabMount
}
