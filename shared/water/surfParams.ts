/**
 * Localized surf-break wave sliders shared between the client and the multiplayer room server
 * without renderer dependencies. World-scoped so host and guest share identical break geometry.
 */
import { defineParam } from '../params'

export const waterSurfBreaks = defineParam<number>({
  id: 'water.surfBreaks',
  label: 'Surf breaks on Archipelago (preview)',
  group: 'Water',
  scope: 'world',
  default: 0,
  betaDefault: 1,
  min: 0,
  max: 1,
  step: 1,
})

export const waterSurfHeight = defineParam<number>({
  id: 'water.surfHeight',
  label: 'Surf break wave height (m)',
  group: 'Water',
  scope: 'world',
  default: 6.5,
  min: 0,
  max: 10,
  step: 0.25,
})
