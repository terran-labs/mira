/**
 * Signed-off features stay on (#933).
 *
 * Each of these shipped through a beta, the owner previewed it there and it was turned on for
 * everyone. A default flipped back to off by accident takes a feature away from every player
 * who has not touched the setting, and nothing else in the suite would notice: the feature's own
 * tests set the value they need.
 *
 * One table instead of one small test per feature. To retire or pause a feature on purpose,
 * remove its line here in the same change and say so on its issue. The features the owner has
 * paused are held off by their own named tests (space bases and the arrival court in
 * channel-parity-680.test.ts, lens drops in tests/water/wave-b.test.ts).
 * Beta and production resolving alike is channel-parity-680.test.ts.
 */
import { expect, it } from 'vitest'
import {
  aerialScattering, crystalTranslucency, headlampOptics, planktonWake, reactiveFauna, riverSeating,
  skyPlanetaryAtmo, terrainCaves, terrainCavityAO, terrainCliffGeology, terrainMacroNormalsAA,
  terrainSubsurfaceLook, terrainWetShores, thermalVents, underwaterOptics, vegBlend, waterOpticalLook,
  weatherDustDevils, weatherSynoptic,
} from '../../shared/previewParams'
import { tyreMarkPressedSnow } from '../../src/vehicles/effects/markParams'
import { coverWheelPrints } from '../../src/world/flora/wheelPrints'
import { waterPlantKeel } from '../../src/world/seabed/keelBend'
import { airlessFloorOn } from '../../src/world/sky/airlessFloorParams'
import { reefSpring } from '../../src/world/terrain/BenthicReef'

const SIGNED_OFF = [
  aerialScattering, airlessFloorOn, coverWheelPrints, crystalTranslucency, headlampOptics, planktonWake,
  reactiveFauna, reefSpring, riverSeating, skyPlanetaryAtmo, terrainCaves, terrainCavityAO,
  terrainCliffGeology, terrainMacroNormalsAA, terrainSubsurfaceLook, terrainWetShores, thermalVents,
  tyreMarkPressedSnow, underwaterOptics, vegBlend, waterOpticalLook, waterPlantKeel, weatherDustDevils,
  weatherSynoptic,
]

it('signed-off features stay on', () => {
  const off = SIGNED_OFF.filter(p => p.def.default !== 1).map(p => p.def.id)
  expect(off, 'these signed-off features no longer default to on').toEqual([])
})
