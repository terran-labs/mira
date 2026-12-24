/**
 * The painted deck (issue 954) on the room's clock.
 *
 * The bug this catches: the painted deck's billow churn differs between two players in a shared room. The
 * churn's clock is settled when a graph is built (weatherStateNodes.ts sharedTurn), so if the dome's build
 * flags or the post chain's key did not change with weather.shared, a sky built on the page's own clock
 * would stay in use after the room turned the shared weather on, and each player's billows would turn over
 * to their own page's time. Nor may the deck, which is made once with the sky, keep the clock it was made
 * under (#871). And with sky.paintedDeck at 0 nothing of this may touch the shipped keys.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionLocal, vec3, vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import { createPaintedDeck, deckChurn, paintedDeckBuildId, paintedDeckKey, paintedDeckShared } from '../../src/world/sky/paintedDeck'
import { skyPaintedDeck } from '../../src/world/sky/skyParams'
import { adoptSharedWeather, weatherShared } from '../../src/world/weather/params'
import { cloudTurnAt } from '../../src/world/weather/weatherState'
import { buildStages } from '../lib/shaderScope'

const shared = (on: boolean) => { params.set(weatherShared.def.id, on ? 1 : 0); adoptSharedWeather() }

/** The deck's opacity as a shader built now. Three's running numbers in names are counted from the first. */
function shader(deck: ReturnType<typeof createPaintedDeck>): string {
  const material = new THREE.MeshBasicNodeMaterial(), plane = new THREE.PlaneGeometry(2, 2), seen = new Map<string, string>()
  material.fragmentNode = vec4(deck.opacity(positionLocal.normalize(), vec3(0, 100, 0), 1))
  try {
    return buildStages(new THREE.Mesh(plane, material), THREE.WGSLNodeBuilder).fragment
      .replace(/\b([A-Za-z]\w*?_?)(\d+)\b/g, (whole, stem) => { if (!seen.has(whole)) seen.set(whole, `${stem}#${seen.size}`); return seen.get(whole)! })
  } finally { material.dispose(); plane.dispose() }
}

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

  it('takes the new clock when the room switches in play, though the deck was made before', () => {
    params.set(skyPaintedDeck.def.id, 1)
    shared(false)
    const deck = createPaintedDeck(), page = shader(deck)
    shared(true)
    const room = shader(deck)
    expect(room).not.toBe(page)
    // The very shader of a player who came to the room afterwards.
    expect(room).toBe(shader(createPaintedDeck()))
    shared(false)
    expect(shader(deck)).toBe(page)
  })

  it('follows the switch only once it is adopted behind the veil, never the setting as it moves', () => {
    params.set(skyPaintedDeck.def.id, 1)
    shared(false)
    const key = paintedDeckKey()
    params.set(weatherShared.def.id, 1)
    expect(paintedDeckKey()).toBe(key)
    expect(paintedDeckShared()).toBe(false)
  })

  it('reads the same texel across the wrap of the room\'s turn', () => {
    for (const speed of [0.002, 0.01, 0.05]) {
      // Walk across at least one wrap of the turn. What the wrap takes off the churn must be a whole number of
      // tiles, or every painted cloud would change shape at once each time the room's turn came round.
      let wraps = 0
      const dt = 0.5 / (speed * 300)
      for (let i = 0; i < 1200; i++) {
        const before = cloudTurnAt(speed, i * dt), after = cloudTurnAt(speed, (i + 1) * dt)
        const taken = deckChurn(before) + deckChurn(speed * 300 * dt) - deckChurn(after)
        expect(Math.abs(taken - Math.round(taken))).toBeLessThan(1e-9)
        if (Math.round(taken) !== 0) wraps++
      }
      expect(wraps).toBeGreaterThan(0)
    }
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
