/**
 * Every animal alive in the world, for Search and the guide marker (#1155): the wildlife registry,
 * plus the whale sharks and the deep sea's own animals, which bots must not read as land wildlife.
 */
import { whaleSharksOn } from '../../../shared/whaleSharkParams'
import { wrapCoord } from '../../../shared/wrap'
import { activeAbyssalFauna } from '../water/activeAbyssalFauna'
import { activeWhaleSharks } from '../water/whaleSharks/active'
import { forEachWildlife, type WildlifeSource } from '../wildlifeRegistry'
import type { CreatureTracker } from './waypoint'

const whaleSharks: WildlifeSource = visit => {
  const sharks = activeWhaleSharks
  if (!sharks || !whaleSharksOn.value || !Number.isFinite(sharks.clock.t)) return
  const { families, size } = sharks.currentPlan()
  for (let fi = 0; fi < families.length; fi++) {
    for (const p of sharks.mapPositions(fi)) visit(wrapCoord(p.x, size), p.y, wrapCoord(p.z, size), 6, 0, 'whale-shark', 'Whale shark', undefined, 0)
  }
}
const deepSea: WildlifeSource = visit => activeAbyssalFauna?.visitHomes((kind, x, y, z, radius) =>
  visit(x, y, z, radius, 0, `abyssal-${kind}`, kind === 'manta' ? 'Manta ray' : 'Jellyfish', undefined, 0))

// Bots need to steer clear of Bigfoot. Search and its live marker must
// not give away the tree he rests behind.
const listedWildlife: WildlifeSource = visit => forEachWildlife((x, y, z, radius, buffer, id, label, admirable, notices) => {
  if (id !== 'bigfoot') visit(x, y, z, radius, buffer, id, label, admirable, notices)
})

export const CREATURE_SOURCES: readonly WildlifeSource[] = [listedWildlife, whaleSharks, deepSea]

/** Lay out a little more of the deep sea for Search. True once all of it is known. */
export function surveyDeepSea(cells: number): boolean { return activeAbyssalFauna?.survey(cells) ?? true }

export const trackCreature: CreatureTracker = (kind, visit) => {
  for (const source of CREATURE_SOURCES) source((x, y, z, _radius, _buffer, id, label) => { if ((id ?? label) === kind) visit(x, y, z) })
}
