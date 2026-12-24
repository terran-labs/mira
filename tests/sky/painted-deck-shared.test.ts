/**
 * The painted deck (issue 954) on the room's clock.
 *
 * The bug this catches: the painted deck's billow churn differs between two players in a shared room. The
 * churn's clock is settled when a graph is built (weatherStateNodes.ts sharedTurn), so if the dome's build
 * flags or the post chain's key did not change with weather.shared, a sky built on the page's own clock
 * would stay in use after the room turned the shared weather on, and each player's billows would turn over
 * to their own page's time. And with sky.paintedDeck at 0 nothing of this may touch the shipped keys.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { paintedDeckBuildId, paintedDeckKey, paintedDeckShared } from '../../src/world/sky/paintedDeck'
import { skyPaintedDeck } from '../../src/world/sky/skyParams'
import { adoptSharedWeather, weatherShared } from '../../src/world/weather/params'

const shared = (on: boolean) => { params.set(weatherShared.def.id, on ? 1 : 0); adoptSharedWeather() }

describe('painted deck on the shared weather clock', () => {
  afterEach(() => {
    params.set(skyPaintedDeck.def.id, skyPaintedDeck.def.default)
    params.set(weatherShared.def.id, weatherShared.def.default)
    adoptSharedWeather()
  })

  it('builds another dome and another sun mask when the room shares its weather, for every look', () => {
    for (const look of [1, 2, 3]) {
      params.set(skyPaintedDeck.def.id, look)
      shared(false)
      const key = paintedDeckKey(), id = paintedDeckBuildId()
      expect(paintedDeckShared()).toBe(false)
      shared(true)
      expect(paintedDeckShared()).toBe(true)
      expect(paintedDeckKey()).not.toBe(key)
      expect(paintedDeckBuildId()).not.toBe(id)
    }
  })

  it('follows the switch only once it is adopted behind the veil, never the setting as it moves', () => {
    params.set(skyPaintedDeck.def.id, 1)
    shared(false)
    const key = paintedDeckKey()
    params.set(weatherShared.def.id, 1)
    expect(paintedDeckKey()).toBe(key)
    expect(paintedDeckShared()).toBe(false)
  })

  it('leaves the shipped keys alone at look 0, shared or not', () => {
    params.set(skyPaintedDeck.def.id, 0)
    for (const on of [false, true]) {
      shared(on)
      expect(paintedDeckKey()).toBe('')
      expect(paintedDeckShared()).toBe(false)
      expect(paintedDeckBuildId()).toBe(0)
    }
  })
})
