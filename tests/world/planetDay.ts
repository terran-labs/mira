import { afterAll, beforeAll } from 'vitest'
import { params } from '../../shared/params'
import { planetDayLength } from '../../src/world/sky/dayCycle'
import { sunDayLength } from '../../src/world/sky/skyParams'

/** Every test of a file on one planet's own length of day, as the page binds it (`bindDayClock`) before anything is planned by it. */
export function onPlanetDay(planet: string): void {
  let before = 0
  beforeAll(() => { before = sunDayLength.value; params.set(sunDayLength.def.id, planetDayLength(planet), 'preset') })
  afterAll(() => { params.set(sunDayLength.def.id, before, 'preset') })
}
