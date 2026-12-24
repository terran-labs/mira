/**
 * Every plant kind that has a room (plantSpace.ts, issue 1016) and the function that grows it at
 * its closest level, for the tool that writes plantProfiles.generated.ts and the test that holds
 * that file to the geometry. Imported by those two only: the game reads the stored bands and never
 * loads every generator at once.
 *
 * The ids and the seeds are the ones each layout hands to `kindProfile`; a kind added to a layout
 * is added here in the same change.
 */
import type { BufferGeometry } from 'three/webgpu'
import { grow as growDesert, species as desertSpecies } from './biomeFlora/desertSpecies'
import { grow as growFire, species as fireSpecies } from './fireFlora/plants'
import { grow as growGlacial, species as glacialSpecies } from './glacialFlora/glacialSpecies'
import { grow as growMire } from './mireFlora/flora'
import { bloomGeometry } from './starBloom/bloomGeometry'
import { grow as growTropic, species as tropicSpecies } from './tropicFlora/tropicSpecies'

export const PLANT_PROFILE_SOURCES: readonly { id: string; grow: () => BufferGeometry }[] = [
  { id: 'tropic:' + tropicSpecies[0], grow: () => growTropic(0, 0) },
  { id: 'tropic:' + tropicSpecies[1], grow: () => growTropic(1, 0) },
  ...desertSpecies.map(kind => ({ id: 'desert:' + kind, grow: () => growDesert(kind, 0, 802) })),
  ...fireSpecies.map(kind => ({ id: 'fire:' + kind, grow: () => growFire(kind, 0, 802) })),
  ...glacialSpecies.map(kind => ({ id: 'glacial:' + kind, grow: () => growGlacial(kind, 0, 802) })),
  ...(['spire', 'crown', 'lantern'] as const).map(kind => ({ id: 'mire:' + kind, grow: () => growMire(kind, 0, 802) })),
  { id: 'mire:star-bloom', grow: () => bloomGeometry('hero') },
]
