/**
 * The grown tree variants (issue 762): the table, which variant draws a planted tree, and how each
 * is grown. Free of three.js at run time (geometry is built through MeshOut's registered factory),
 * so the tree prep worker (coniferPrepWorker.ts) can grow them off the main thread.
 */
import type { BufferGeometry } from 'three/webgpu'
import { coniferGeometry, coniferSpec, growConifer, type ConiferForm } from './coniferTree'
import type { SprayTile } from './coniferAtlasPaint'
import { alderShrub, alderTree } from './broadleafTree'
import { krummholzMat } from './krummholz'
import { riparianTree, type RiparianKind } from './riparianTree'
import { REDWOOD_SPECIES, redwoodTree, type RedwoodForm } from '../redwoods/redwoodTree'
import { redwoodLog } from '../redwoods/redwoodLog'
import { redwoodStump } from '../redwoods/redwoodStump'
import { REDWOOD_STUMP } from '../forestKinds'

export interface ConiferVariantDef {
  form: ConiferForm | 'alder' | 'alderShrub' | 'krumMat' | RiparianKind | 'redwood' | 'redwoodLog' | 'redwoodStump'
  /** A redwood's age (redwoods/redwoodTree.ts grows it). */
  age?: RedwoodForm
  /**
   * Far taller than wide: its impostor frame is fitted across and up separately (bakeImpostors).
   * Upright variants come last in the table, so a world that plants none bakes and draws the
   * same twelve as before them (ConiferForest).
   */
  upright?: true
  /** Its picture's frame is fitted to its width, as an upright one is, and nothing else about it changes (bakeImpostors). */
  fitted?: true
  /** The atlas spray that breaks its distant picture's edge into twigs (TwigEdges, coniferImpostor.ts). */
  twig?: SprayTile
  /** Metres a spray on its distant picture is long, where the usual length is too coarse for its own (#1498). */
  twigLength?: number
  /** Light on its distant picture's leaves, 1 for as painted, measured against its own mesh where the two change over (#1498). */
  pictureLight?: number
  /** How far the thin parts of its distant picture open to the sky, 1 for as baked (#1498). A thick clump never opens. */
  open?: number
  /**
   * Metres out to which this variant stays a mesh whatever the level's mesh reach: past that reach
   * it draws its light far mesh (growVariant's `far`), and its impostor starts here. A giant at a
   * phone's 75 m would be a 64 px picture stretched over the whole screen.
   */
  farReach?: number
  /**
   * Metres out to which this variant keeps its own mesh where the level's mesh reach is shorter. Its
   * picture starts here. For a crown that leans towards the eye: a flat picture stands lower (#1498).
   */
  meshReach?: number
  /**
   * No picture: it is drawn as its mesh out to this many metres, or the level's mesh reach where
   * that is farther, and not at all beyond (a fallen log, 2.5 m tall under 60 m trees). It takes no
   * block in the impostor atlas, so mesh-only variants come last of all in the table.
   */
  meshOnly?: number
  stems?: number; seed: number; stem: { radius: number; tip: number; height: number; lean: number }
}

const FIR_STEM = { height: 4.2, radius: 0.52, tip: 0.37, lean: 0.08 }
const PINE_STEM = { height: 3.5, radius: 0.58, tip: 0.4, lean: 0.18 }
const KRUM_STEM = { height: 2.4, radius: 0.35, tip: 0.2, lean: 0.65 }
const YOUNG_STEM = { height: 4.2, radius: 0.36, tip: 0.24, lean: 0.05 }
/** SPECIES.broadleaf's collider stem (sceneryCatalog.ts). */
const ALDER_STEM = { height: 3.4, radius: 0.45, tip: 0.3, lean: 0 }
/** SPECIES.redwood's and redwoodYoung's collider stems (sceneryCatalog.ts). */
const REDWOOD_STEM = { height: 30, radius: 2.0, tip: 1.35, lean: 0 }
const REDWOOD_YOUNG_STEM = { height: 24, radius: 1.05, tip: 0.7, lean: 0 }

/**
 * Grown variants. Fixed seeds: every world shares them, so their impostors bake once a session.
 * The first twelve pack the impostor atlas 4 by 3 blocks (bakeImpostors). The four redwoods after
 * them (#1044) make it 4 by 4 in a world that plants redwoods, and only there: 16.7 MiB more on
 * desktop (2560 by 2560 at 80 px frames) and 10.7 MiB more on phones (2048 by 2048 at 64 px),
 * colour and normals with their mips. A seventeenth variant would widen it to 5 columns.
 */
export const CONIFER_VARIANTS: readonly ConiferVariantDef[] = [
  { form: 'fir', fitted: true, twig: 'fir', pictureLight: 1.06, seed: 1, stem: FIR_STEM },
  { form: 'fir', fitted: true, twig: 'fir', pictureLight: 1.06, seed: 2, stem: FIR_STEM },
  { form: 'old', fitted: true, twig: 'fir', seed: 3, stem: FIR_STEM },
  { form: 'young', fitted: true, twig: 'young', seed: 4, stem: YOUNG_STEM },
  { form: 'hemlock', fitted: true, twig: 'fir', pictureLight: 0.92, twigLength: 0.8, seed: 8, stem: PINE_STEM },
  // Bank broadleaves: a small alder and a thicket.
  { form: 'alder', fitted: true, twig: 'alder', stems: 1, seed: 9, stem: ALDER_STEM },
  { form: 'alderShrub', twig: 'alder', seed: 11, stem: ALDER_STEM },
  // Treeline krummholz: a low wind-flagged mat with one leader on the collider's axis.
  { form: 'krumMat', twig: 'fir', seed: 12, stem: KRUM_STEM },
  // Riparian broadleaves on the lake's banks and islets (Track 1, riparianTree.ts): an aspen, a
  // cottonwood and a willow leaning over the water. They stand on conifer stems (FIR_STEM).
  { form: 'aspen', fitted: true, twig: 'aspen', seed: 13, stem: FIR_STEM },
  { form: 'cottonwood', fitted: true, twig: 'aspen', meshReach: 58, seed: 15, stem: FIR_STEM },
  { form: 'willow', fitted: true, twig: 'willow', seed: 16, stem: FIR_STEM },
  // A tall ragged Sierra pine among the firs and hemlocks (Track 1).
  { form: 'sierraPine', fitted: true, twig: 'sierra', seed: 17, stem: FIR_STEM },
  // Coast redwoods (#1044), 62 m at unit scale: a giant with a broken top and a second leader, a
  // giant with a torn side, an old tree and a slim young one. Upright, and last (see `upright`).
  // The young one is too open for a small picture to hold its boughs whole: light mesh to 70 m (#1498).
  { form: 'redwood', age: 'giant', upright: true, twig: 'pine', farReach: REDWOOD_SPECIES.redwood.farReach, seed: 18, stem: REDWOOD_STEM },
  { form: 'redwood', age: 'giant', upright: true, twig: 'pine', farReach: REDWOOD_SPECIES.redwood.farReach, seed: 19, stem: REDWOOD_STEM },
  { form: 'redwood', age: 'old', upright: true, twig: 'pine', farReach: REDWOOD_SPECIES.redwood.farReach, seed: 20, stem: REDWOOD_STEM },
  { form: 'redwood', age: 'young', upright: true, twig: 'pine', farReach: 70, seed: 21, stem: REDWOOD_YOUNG_STEM },
  // A fallen redwood (#1044): mesh only, last (see `meshOnly`). Its collider is a lying capsule (trees.ts), not a stem.
  { form: 'redwoodLog', meshOnly: 120, seed: 23, stem: REDWOOD_STEM },
  // The hollow stump at the heart of a ring (#1044): mesh only too. Its collider is an upright cylinder (trees.ts).
  { form: 'redwoodStump', meshOnly: 120, seed: REDWOOD_STUMP.seed, stem: REDWOOD_STEM },
]
/** Index of each variant in CONIFER_VARIANTS. */
const V = { fir: 0, fir2: 1, old: 2, young: 3, hemlock: 4, alder: 5, alderShrub: 6, krumMat: 7, aspen: 8, cottonwood: 9, willow: 10, sierraPine: 11, redwood: 12, redwoodYoung: 15, redwoodLog: 16, redwoodStump: 17 } as const
// The pine (coniferTree.ts 'pine') is not grown for Alpine: its tufts still read as
// paddles. Add it back here once they read as pine.

export type ConiferKind = 'fir' | 'pine' | 'krum' | 'alder' | RiparianKind

/** Which variant draws a planted tree. Small trees are young, the largest firs old growth. */
export function coniferVariant(kind: ConiferKind, scale: number, hash: number, altitude = 0): number {
  // Krummholz up the mountain is a mat; the few on the lake's islets, a few metres above the
  // water, draw as small young firs.
  if (kind === 'krum') return altitude > 30 ? V.krumMat : V.young
  // Small bank broadleaves are thickets, the rest small alders.
  if (kind === 'alder') return scale < 0.5 ? V.alderShrub : V.alder
  if (kind === 'aspen') return V.aspen
  if (kind === 'cottonwood') return V.cottonwood
  if (kind === 'willow') return V.willow
  if (scale < 0.5) return V.young
  // The hemlock slot draws as mountain hemlock or, for half of them, a ragged Sierra pine.
  if (kind === 'pine') return (hash >>> 6) & 1 ? V.sierraPine : V.hemlock
  // Old growth only among the very largest, and not all of them.
  if (scale > 1.45 && ((hash >>> 5) & 3) !== 0) return V.old
  // One tall fir in four draws as a Sierra pine, breaking up the run of cones (Track 1).
  if (scale > 1.05 && ((hash >>> 7) & 3) === 0) return V.sierraPine
  return (hash >>> 3) & 1 ? V.fir2 : V.fir
}

/**
 * Which variant draws a tree where the forest is planted by kind (#1044, forest.ts
 * forestKindsPlanted). The species already says pine, aspen, cottonwood or willow, so nothing is
 * rolled here but which of two firs: the drawn stem is the one the collider was planted for.
 */
export function plantedConiferVariant(kind: ConiferKind | 'sierraPine' | 'redwood' | 'redwoodYoung' | 'redwoodLog' | 'redwoodStump', scale: number, hash: number, altitude = 0): number {
  if (kind === 'redwoodLog') return V.redwoodLog
  if (kind === 'redwoodStump') return V.redwoodStump
  // Which of three grown giants draws a redwood is the one roll: they share a stem and a foot.
  if (kind === 'redwood') return V.redwood + (hash >>> 3) % 3
  if (kind === 'redwoodYoung') return V.redwoodYoung
  if (kind === 'sierraPine') return V.sierraPine
  if (kind === 'krum' || kind === 'alder' || kind === 'aspen' || kind === 'cottonwood' || kind === 'willow') return coniferVariant(kind, scale, hash, altitude)
  if (scale < 0.5) return V.young
  if (kind === 'pine') return V.hemlock
  if (scale > 1.45 && ((hash >>> 5) & 3) !== 0) return V.old
  return (hash >>> 3) & 1 ? V.fir2 : V.fir
}

/**
 * What a redwood's distant picture is baked from: full cards, for its coarse alpha samples. A young one takes its
 * light mesh's broad boughs: the fine twigs of its full crown fall out of a small picture and leave a pole (#1498).
 */
export const redwoodPicture = (def: ConiferVariantDef): BufferGeometry =>
  redwoodTree(def.age ?? 'giant', def.seed, def.age === 'young' ? 'farBake' : 'bake')

/** One variant's base and detail meshes, grown, and its far mesh where it has a reach of its own. */
export function growVariant(def: ConiferVariantDef, deep: boolean): { base: BufferGeometry; detail: BufferGeometry | null; far?: BufferGeometry } {
  const limit = 6 / 1.15
  // Alders and thickets are cheap and their near and far meshes are not additive, so they
  // draw their full mesh at every mesh distance: nothing to pop. Krummholz mats split into
  // an additive base and detail like the firs (a dense band of full mats cost 34k
  // triangles on phone Medium).
  let base: BufferGeometry, detail: BufferGeometry | null = null, far: BufferGeometry | undefined
  if (def.form === 'redwoodLog') {
    base = redwoodLog(def.seed, 'mid')
    detail = redwoodLog(def.seed, 'detail')
  } else if (def.form === 'redwoodStump') {
    // Its full mesh at every mesh distance, as the alders draw: a world has a handful of stumps.
    base = redwoodStump(def.seed, 'near')
  } else if (def.form === 'redwood') {
    if (def.farReach) far = redwoodTree(def.age ?? 'giant', def.seed, 'far')
    // The trunk and every bough are in the base; detail adds sprays to the same boughs.
    base = redwoodTree(def.age ?? 'giant', def.seed, 'mid')
    detail = redwoodTree(def.age ?? 'giant', def.seed, 'detail')
  } else if (def.form === 'alder') {
    base = alderTree(def.seed, 'hero', def.stem, limit, def.stems)
  } else if (def.form === 'krumMat') {
    base = krummholzMat(def.seed, 'base', def.stem, limit)
    detail = krummholzMat(def.seed, 'detail', def.stem, limit)
  } else if (def.form === 'aspen' || def.form === 'cottonwood' || def.form === 'willow') {
    base = riparianTree(def.form, def.seed, limit)
  } else if (def.form === 'alderShrub') {
    base = alderShrub(def.seed, 7.4, limit)
  } else {
    const skeleton = growConifer(coniferSpec(def.form, def.stem, limit), def.seed)
    base = coniferGeometry(skeleton, 'mid', deep)
    detail = coniferGeometry(skeleton, 'detail', deep)
  }
  return { base, detail, far }
}
