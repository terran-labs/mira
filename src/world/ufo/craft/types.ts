/**
 * The published contract between the UFO craft generator and everything that moves, lights
 * or voices a craft (issue #630).
 *
 * `generateCraft({ classId, seed, scale, style, lod })` returns a `Craft`: a three.js group
 * ready to add to a scene, the parts it is made of, and the named anchors below. Every
 * anchor is in the craft's own space, in metres, with +Y up and the origin at the centre of
 * the hull's bounding box. Motion code moves `Craft.object`; it never needs to read a mesh.
 *
 * This file has no three.js value imports so it can be read from workers, tests and the room.
 */
import type * as THREE from 'three/webgpu'

/** A point or direction in craft space, metres. */
export type Vec3 = readonly [number, number, number]

/** The craft families. Each draws real variety from its seed. */
export type CraftClassId =
  /** Lights with no hull at all: a single orb, a pair, or a formation. */
  | 'orb'
  /** Classic saucers and discs: lenticular, domed, bell and flanged forms. */
  | 'saucer'
  /** Pyramids and other faceted solids, up to kilometres across. Facets are the design. */
  | 'pyramid'
  /** Vast smooth still forms of our own: a lantern, a pair, a column, a folded leaf. */
  | 'monolith'
  /** Smooth featureless capsules and lozenges. */
  | 'capsule'
  /** Triangles, chevrons and boomerangs: flat lifting bodies with corner lights. */
  | 'triangle'
  /** Cylinders and cigars, from a bus to a mothership. */
  | 'cigar'
  /** A flattened lens wrapped in its own soft aura (the 2015 "Gimbal" video's shape). */
  | 'lens'
  /** A rounded bell trailing slow tendrils, lit from inside. */
  | 'jellyfish'
  /** A vast body whose edges hide in its own lit cloud bank. Fiction. */
  | 'cloudship'
  /** Mira's own: a vast slow halo ring whose opening holds a soft interior light. */
  | 'corona'

export const CRAFT_CLASS_IDS: readonly CraftClassId[] = [
  'orb', 'saucer', 'lens', 'pyramid', 'monolith', 'capsule', 'triangle', 'cigar',
  'jellyfish', 'cloudship', 'corona',
] as const

/**
 * Named forms within each class. `CraftOptions.form` picks one; omitted, the seed draws one.
 * Every form still takes its proportions, lights and details from the seed.
 */
export const CRAFT_FORMS: Readonly<Record<CraftClassId, readonly string[]>> = {
  orb: ['single', 'pair', 'formation'],
  saucer: ['lenticular', 'domed', 'bell', 'flanged', 'temple'],
  lens: ['gimbal'],
  pyramid: ['tetrahedron', 'square', 'bipyramid', 'stepped'],
  monolith: ['lantern', 'pair', 'tide-column', 'folded-leaf'],
  capsule: ['tic-tac', 'lozenge'],
  triangle: ['black-triangle', 'chevron', 'boomerang'],
  cigar: ['cigar', 'cylinder', 'banded'],
  jellyfish: ['bell'],
  cloudship: ['cloudship'],
  corona: ['ring', 'double-ring'],
}

/** Surface treatments. Every style is TSL with no textures. */
export type CraftStyleId =
  | 'obsidian-mirror'
  | 'weathered-stone'
  | 'pearl-liquid-metal'
  | 'pure-light'
  | 'veiled-glass'
  | 'porcelain'
  /** Friendly opalescent whites (#630, the owner on 16 December 2026: "The black is too ominous"). */
  | 'opal-pearl-shell'
  | 'opal-facets'
  | 'opal-satin-sweep'

export const CRAFT_STYLE_IDS: readonly CraftStyleId[] = [
  'obsidian-mirror', 'weathered-stone', 'pearl-liquid-metal', 'pure-light', 'veiled-glass', 'porcelain',
  'opal-pearl-shell', 'opal-facets', 'opal-satin-sweep',
] as const

/** The opalescent white finishes the studies offer now (#630); the others stay buildable for old links. */
export const OPAL_STYLE_IDS: readonly CraftStyleId[] = ['opal-pearl-shell', 'opal-facets', 'opal-satin-sweep'] as const

/** Discrete levels of detail: 0 close, 1 middle distance, 2 far. Never one mesh thinned. */
export type CraftLod = 0 | 1 | 2

export interface CraftOptions {
  readonly classId: CraftClassId
  /** Any integer. The same seed always yields the same craft. */
  readonly seed: number
  /** A named form from `CRAFT_FORMS[classId]`. Omit to draw one from the seed. */
  readonly form?: string
  /**
   * The craft's greatest extent in metres: the longest side of the box around its hull, trim
   * and lit bodies (halos and veils, which are light, reach past it). Every form is sized so
   * this holds exactly. Omit for a size drawn from the seed within the class's natural range
   * (`CRAFT_SCALE_RANGE`).
   */
  readonly scale?: number
  /** Defaults to 'obsidian-mirror'. */
  readonly style?: CraftStyleId
  /** Opal hull family. Zero keeps the original seeded shape. */
  readonly opalHull?: number
  /** Defaults to 0. */
  readonly lod?: CraftLod
}

/**
 * The hull described for mist, haze and shadows: a stack of elliptical sections along the
 * craft's local up axis, from the bottom of the hull to its top. Mist spilling over a hull
 * follows these sections outward and downward; `radiusAt` interpolates between them.
 * A craft with no hull (lights only) has an envelope of zero radius at its lights' height.
 */
export interface HullEnvelope {
  /** Sections from lowest to highest. `rx` along local X, `rz` along local Z, both >= 0. */
  readonly sections: readonly { readonly y: number; readonly rx: number; readonly rz: number }[]
  /** Lowest and highest Y of the hull. */
  readonly bottomY: number
  readonly topY: number
  /** Where mist can gather and spill from: the highest points of the hull's upper surface. */
  readonly crest: readonly Vec3[]
  /** Radius of a sphere at the origin that holds the whole craft, lights and halos included. */
  readonly boundingRadius: number
}

/** A light the craft carries: an orb, a running light, a lit seam or a window band. */
export interface CraftLight {
  readonly position: Vec3
  /** Linear RGB, 0..1 each. */
  readonly colour: Vec3
  /** Radius of the light's visible core in metres. Its halo reaches several times this. */
  readonly size: number
  readonly kind: 'orb' | 'running' | 'core' | 'rim'
  /** 0..1, for staggering pulses so lights do not blink in step. */
  readonly phase: number
}

export interface CraftAnchors {
  /** Where lift acts: bank and pitch about this point. */
  readonly centreOfLift: Vec3
  /** The underside emitter: where a beam, glow or downwash leaves the craft. */
  readonly undersideEmitter: { readonly position: Vec3; readonly normal: Vec3; readonly radius: number }
  readonly lights: readonly CraftLight[]
  readonly hullEnvelope: HullEnvelope
}

/** One drawable part of a craft. `role` says what it is so a style can be swapped live. */
export interface CraftPart {
  /** hull: the main body; trim: a complementary finish for ribs, inlays or tendrils; glow: lit seams and cores;
   * halo: soft added light around lights; veil: soft cloud or aura belonging to the form. */
  readonly role: 'hull' | 'trim' | 'glow' | 'halo' | 'veil'
  readonly mesh: THREE.Mesh
}

export interface Craft {
  readonly classId: CraftClassId
  readonly seed: number
  readonly style: CraftStyleId
  readonly lod: CraftLod
  /** The greatest extent in metres, as built: exactly the requested or drawn size. */
  readonly scale: number
  /** The form built, one of `CRAFT_FORMS[classId]`. */
  readonly form: string
  /** A short human name for this seed's variant, e.g. "Lenticular disc". */
  readonly variant: string
  /** Add this to a scene; move it to move the craft. */
  readonly object: THREE.Group
  readonly parts: readonly CraftPart[]
  readonly anchors: CraftAnchors
  /** Triangles drawn by hull, trim and glow parts (halo and veil quads excluded). */
  readonly triangles: number
  /**
   * How much of the craft is here: `presence` 0 gone to 1 fully here, `dissolve` 0..1 how much
   * of the hull is broken into noise (a lit seam runs along the break), `glow` extra light.
   * Read per object by shared materials: changing it builds nothing.
   */
  setPresence(presence: number, dissolve: number, glow: number): void
  /** One level per anchor light (0 off, 1 normal, more is brighter); halos and orb bodies follow. */
  setLightLevels(levels: ArrayLike<number>): void
  /**
   * Formations only: 0 is the seed's pattern, 1 a second pattern of the same span, each member
   * moving on its own beat. Anchor light positions keep the 0 pattern. Other craft ignore it.
   */
  setFormation(morph: number): void
  /** Swap the surface treatment without rebuilding geometry. */
  setStyle(style: CraftStyleId): void
  /** Advance pulses and slow internal motion. Seconds. */
  update(dt: number): void
  /** Release geometry. Materials are shared per style and released by `disposeCraftMaterials`. */
  dispose(): void
}

/**
 * The class's natural size range in metres (greatest extent), drawn from when `scale` is
 * omitted. Paired orbs and formations, whose extent is the spread of their lights, draw
 * from wider ranges of their own.
 */
export const CRAFT_SCALE_RANGE: Readonly<Record<CraftClassId, readonly [number, number]>> = {
  orb: [1, 40],
  saucer: [8, 320],
  pyramid: [30, 2400],
  monolith: [120, 1800],
  lens: [10, 120],
  capsule: [8, 40],
  triangle: [40, 900],
  cigar: [30, 2200],
  jellyfish: [6, 160],
  cloudship: [600, 4000],
  corona: [80, 3000],
}

/** Triangle budget per level of detail for one craft's hull, trim and glow together. */
export const CRAFT_TRIANGLE_BUDGET: Readonly<Record<CraftLod, number>> = { 0: 32000, 1: 4000, 2: 800 }
