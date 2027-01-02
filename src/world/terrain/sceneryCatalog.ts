import { REEF_KIND } from './reefConstants'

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
  // Kinds of forest (#1044). A giant or old redwood is a tall stem with a foot round its flare: a
  // cylinder 3 m tall, both scaled with the tree's girth. The drawn flare may pass the foot by half a
  // metre below 1 m. A young redwood is slim and has no foot.
  redwood: { ...feature(1, 0.4, { trunk: solid(), needles: soft }), stem: trunk(30, 2.0, 1.35, 0), foot: { height: 3, radius: 2.6 } },
  redwoodYoung: { ...feature(1, 0.4, { trunk: solid(), needles: soft }), stem: trunk(24, 1.05, 0.7, 0) },
  // A fallen redwood: solid along its whole length, 15.4 m from behind its root plate to its broken
  // end (forestKinds.ts REDWOOD_LOG), so its footprint is a circle that holds all of it. An old ring
  // stump: a solid upright cylinder, at most 3 m out with its root folds (REDWOOD_STUMP).
  redwoodLog: feature(8.3, 0.4, { trunk: solid(), roots: solid() }),
  redwoodStump: feature(3, 0.4, { wood: solid() }),
  // The Sierra pine grows on the fir's stem. The bank broadleaves' drawn trunks (riparianTree.ts)
  // cover a straight stem of the fir's girth; the willow leans out only above its collider.
  alpinePine: { ...feature(1, 0.4, { trunk: solid(), needles: soft }), stem: trunk(4.2, 0.52, 0.37, 0.08) },
  aspen: { ...feature(1, 0.4, { trunk: solid(), leaves: soft }), stem: trunk(4.2, 0.52, 0.37, 0) },
  cottonwood: { ...feature(1, 0.4, { trunk: solid(), leaves: soft }), stem: trunk(4.2, 0.52, 0.37, 0) },
  willow: { ...feature(1, 0.4, { trunk: solid(), leaves: soft }), stem: trunk(3.9, 0.52, 0.4, 0) },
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
