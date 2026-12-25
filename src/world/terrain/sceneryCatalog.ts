import { HardParts, type HardShape } from './hardParts'
import { REEF_KIND } from './reefShapes'

export type SceneryPart =
  | { tier: 'solid'; minimumScale: number }
  | { tier: 'resistant'; drag: number; lateralPush: number; verticalPush: number }
  | { tier: 'springy'; stiffness: number; damping: number; maxBendRadians: number; massScaleExponent: number; restoreScaleExponent: number }
  | { tier: 'passThrough' }

const solid = (minimumScale = 0): SceneryPart => ({ tier: 'solid', minimumScale })
const brush: SceneryPart = { tier: 'resistant', drag: 0.5, lateralPush: 0.35, verticalPush: 0.15 }
const soft: SceneryPart = { tier: 'passThrough' }
const stem: SceneryPart = { tier: 'springy', stiffness: 12, damping: 3, maxBendRadians: 0.6, massScaleExponent: 3, restoreScaleExponent: 2 }
const feature = (radius: number, clearance: number, parts: Record<string, SceneryPart>) => ({ radius, clearance, parts })
const trunk = (height: number, radius: number, tip: number, lean: number) =>
  ({ height, radius, tip, lean })

/** How far a planted stem's root flare stands out at the ground, as a share of its radius, averaged round its flutes. */
export const ROOT_FLARE = 0.65
/** How quickly the flare dies away with height, per metre at unit scale. */
export const ROOT_FLARE_FALL = 2
/**
 * The drawn radius of a planted stem `y` metres above its foot at unit scale: its taper plus its
 * root flare. The one profile the forest's trunks are drawn by (trees.ts `rooted`) and collide by
 * (issue 1011: the collider was the mean of foot and tip, thinner than the flare a driver sees).
 */
export function stemRadiusAt(stem: { height: number; radius: number; tip: number }, y: number): number {
  const up = Math.max(0, y)
  return stem.radius + (stem.tip - stem.radius) * Math.min(1, up / stem.height) + stem.radius * ROOT_FLARE * Math.exp(-up * ROOT_FLARE_FALL)
}

/** A catalog stem (trees.ts `rooted`) as a recorded shape: its taper, root flare and lean. */
export function stemHardShape(stem: { height: number; radius: number; tip: number; lean: number }): HardShape {
  const parts = new HardParts()
  parts.record('trunk', t => ({ x: stem.lean * t, y: stem.height * t, z: 0 }), t => stemRadiusAt(stem, stem.height * t), 0, 9)
  return parts.shape()
}

/** Footprint metres at unit horizontal scale. Spring and brush coefficients are Phase 2 defaults. */
export const SceneryCatalog = {
  rockSpire: feature(4, 0.4, { stone: solid() }),
  boulderCluster: feature(5, 0.4, { stone: solid(1.5) }),
  tableCoral: feature(4, 0.4, { base: solid(1.3), crown: brush }),
  staghornCoral: feature(5, 0.4, { branches: brush }),
  tubeCoral: feature(3, 0.4, { base: solid(1.15), stems: brush }),
  coralArch: feature(12, 0.4, { stone: solid() }),
  fanCoral: feature(4, 0.4, { fan: brush }),
  brainCoral: feature(3, 0.4, { dome: solid(1.4) }),
  seaMushroom: feature(3, 0.4, { stem, cap: brush }),
  anemoneCrown: feature(3, 0.4, { tentacles: brush }),
  crystalCluster: feature(4, 0.4, { crystal: solid(1.2) }),
  hydroChimney: feature(4, 0.4, { chimney: solid(1) }),
  kelp: feature(1, 0.2, { stipes: brush, blades: brush }),
  mushroom: feature(0.5, 0.4, { stem, cap: brush }),
  tree: feature(1, 0.4, { trunk: solid(), leaves: soft }),
  shrub: feature(1, 0.2, { branches: brush }),
  conifer: { ...feature(1, 0.4, { trunk: solid(), needles: soft }), stem: trunk(2.6, 0.42, 0.3, 0) },
  alpineFir: { ...feature(1, 0.4, { trunk: solid(), needles: soft }), stem: trunk(4.2, 0.52, 0.37, 0.08) },
  alpineHemlock: { ...feature(1, 0.4, { trunk: solid(), needles: soft }), stem: trunk(3.5, 0.58, 0.4, 0.18) },
  alpineKrum: { ...feature(1, 0.4, { trunk: solid(), needles: soft }), stem: trunk(2.4, 0.35, 0.2, 0.65) },
  broadleaf: { ...feature(1, 0.4, { trunk: solid(), leaves: soft }), stem: trunk(3.4, 0.45, 0.3, 0) },
  palm: { ...feature(1, 0.4, { trunk: solid(), fronds: soft }), stem: trunk(8.6, 0.36, 0.2, 2.1) },
  snag: { ...feature(1, 0.4, { trunk: solid() }), stem: trunk(6.2, 0.5, 0.12, 0) },
  bush: feature(1, 0.2, { branches: brush, leaves: soft }),
  cactus: { ...feature(1, 0.4, { stalk: solid() }), stem: trunk(4.8, 0.42, 0.36, 0) },
  crystal: feature(1, 0.4, { crystal: solid() }),
  road: feature(1, 0, { surface: solid() }),
  pad: feature(1, 0, { surface: solid() }),
  architecture: feature(1, 0, { foundation: solid(), deck: solid() }),
  monument: feature(1, 4, { stone: solid() }),
  arch: feature(1, 2, { stone: solid() }),
  wreck: feature(1, 2, { hull: solid() }),
  cobble: feature(1, 0, { stone: solid() }),
  grass: feature(0.25, 0, { blades: soft }),
  fern: feature(0.4, 0, { fronds: soft }),
  wildflower: feature(0.2, 0, { flowers: soft }),
  seagrass: feature(0.3, 0, { blades: soft }),
  seaweed: feature(1, 0.1, { blades: brush }),
  lantern: feature(1, 0.1, { plume: brush }),
} as const

export const reefCatalog = Object.fromEntries(Object.entries(REEF_KIND).map(([name, id]) =>
  [id, SceneryCatalog[name as keyof typeof REEF_KIND]])) as Record<number, ReturnType<typeof feature>>
