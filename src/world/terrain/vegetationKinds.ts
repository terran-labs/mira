/**
 * Every plant kind with hard parts, in one list (issue 1011).
 *
 * Built from the generators' own species lists and the scenery catalog's stems, so a species added
 * to a generator, or a stem added to the catalog, is here without an edit, and the one blocking
 * test (tests/world/vegetation-hard-extent-1011.test.ts) drives a vehicle at it the day it is drawn.
 */
import { HardParts, type HardShape } from './hardParts'
import { SceneryCatalog, stemRadiusAt } from './sceneryCatalog'
import { desertHardShape, species as desertSpecies } from './biomeFlora/desertSpecies'
import { fireHardShape, species as fireSpecies } from './fireFlora/plants'
import { glacialHardShape, species as glacialSpecies } from './glacialFlora/glacialSpecies'
import { mireHardShape, species as mireSpecies } from './mireFlora/flora'
import { species as tropicSpecies, tropicHardShape } from './tropicFlora/tropicSpecies'

export interface VegetationKind {
  /** `biome:species`, for a failing test's message. */
  id: string
  /** Its trunks, stems and roots at unit scale, as its generator draws them. */
  hard(): HardShape
}

/** A catalog stem (trees.ts `rooted`) as a recorded shape: its taper, root flare and lean. */
export function stemHardShape(stem: { height: number; radius: number; tip: number; lean: number }): HardShape {
  const parts = new HardParts()
  parts.record('trunk', t => ({ x: stem.lean * t, y: stem.height * t, z: 0 }), t => stemRadiusAt(stem, stem.height * t), 0, 9)
  return parts.shape()
}

const forest: VegetationKind[] = Object.entries(SceneryCatalog)
  .filter((entry): entry is [string, typeof SceneryCatalog.conifer] => 'stem' in entry[1])
  .map(([name, feature]) => ({ id: 'forest:' + name, hard: () => stemHardShape(feature.stem) }))

export const VEGETATION_KINDS: readonly VegetationKind[] = [
  ...forest,
  ...tropicSpecies.map((name, kind) => ({ id: 'tropic:' + name, hard: () => tropicHardShape(kind) })),
  ...mireSpecies.map(kind => ({ id: 'mire:' + kind, hard: () => mireHardShape(kind) })),
  ...desertSpecies.map(kind => ({ id: 'desert:' + kind, hard: () => desertHardShape(kind) })),
  ...fireSpecies.map(kind => ({ id: 'fire:' + kind, hard: () => fireHardShape(kind) })),
  ...glacialSpecies.map(kind => ({ id: 'glacial:' + kind, hard: () => glacialHardShape(kind) })),
]
