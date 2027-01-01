/** Used by the generator and its geometry check. Normal play reads the measured bands. */
import type { BufferGeometry } from 'three/webgpu'
import { grow as growDesert } from './biomeFlora/desertSpecies'
import { grow as growFire } from './fireFlora/plants'
import { grow as growIce } from './glacialFlora/glacialSpecies'
import { grow as growMire } from './mireFlora/flora'
import { bloomGeometry } from './starBloom/bloomGeometry'
import { landKinds } from './plantSpace'
import { HardParts } from './hardParts'
import { grow as growTropic, species as tropicSpecies } from './tropicFlora/tropicSpecies'

function source(id: string, grow: (measure: HardParts) => BufferGeometry) {
  return { id, grow() {
    const measure = new HardParts()
    const geometry = grow(measure)
    return { geometry, hard: measure.shape() }
  } }
}

export const PLANT_PROFILE_SOURCES = [
  ...landKinds.desert.map(kind => source('desert:' + kind, parts => growDesert(kind, 0, 802, parts))),
  ...landKinds.fire.map(kind => source('fire:' + kind, parts => growFire(kind, 0, 802, parts))),
  ...landKinds.glacial.map(kind => source('glacial:' + kind, parts => growIce(kind, 0, 802, parts))),
  ...landKinds.mire.map(kind => source('mire:' + kind, parts => growMire(kind, 0, 802, parts))),
  source('mire:star-bloom', () => bloomGeometry('hero')),
  ...landKinds.tropic.map(kind => {
    const i = kind === 'cathedral-fig' ? 1 : 0
    return source('tropic:' + tropicSpecies[i], parts => growTropic(i, 0, undefined, parts))
  }),
]
