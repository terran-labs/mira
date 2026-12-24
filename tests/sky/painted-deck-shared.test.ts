/**
 * The painted deck (issue 954) on the room's clock.
 *
 * The bug this catches: the painted deck's billow churn differs between two players in a shared room. The
 * churn's clock is settled when a graph is built (weatherStateNodes.ts sharedTurn), so if the dome's build
 * flags or the post chain's key did not change with weather.shared, a sky built on the page's own clock
 * would stay in use after the room turned the shared weather on, and each player's billows would turn over
 * to their own page's time. The same happens if the keys change and the rebuilt shader still holds the clock
 * the sky was made with, as it did until 24 December 2026. And with sky.paintedDeck at 0 nothing of this may
 * touch the shipped keys.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Fn, vec3, vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import { createPaintedDeck, deckChurn, paintedDeckBuildId, paintedDeckKey, paintedDeckShared } from '../../src/world/sky/paintedDeck'
import { skyPaintedDeck } from '../../src/world/sky/skyParams'
import { adoptSharedWeather, weatherShared } from '../../src/world/weather/params'
import { cloudTurnAt } from '../../src/world/weather/weatherState'
import { buildStages } from '../lib/shaderScope'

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

  it('puts a sky made before the room shared its weather on the room\'s clock when its shader is built again', () => {
    // three puts running object ids in some names, which differ between any two builds: number them by first use.
    const steady = (source: string): string => {
      const seen = new Map<string, string>()
      return source.replace(/\b([A-Za-z]\w*?_)(\d+)\b/g, (whole, stem) => { if (!seen.has(whole)) seen.set(whole, `${stem}#${seen.size}`); return seen.get(whole)! })
    }
    shared(false)
    const deck = createPaintedDeck()
    deck.prepare = () => {} // The shape noise is not what is asked about here.
    const built = (): string => {
      const material = new THREE.NodeMaterial()
      ;(material as unknown as { fragmentNode: THREE.Node }).fragmentNode = Fn(() => vec4(deck.opacity(vec3(0.2, 0.8, 0.5).normalize(), vec3(900, 40, -700), 1)))() as unknown as THREE.Node
      return steady(buildStages(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material), THREE.WGSLNodeBuilder).fragment)
    }
    const own = built()
    expect(built()).toBe(own)
    shared(true)
    expect(built()).not.toBe(own)
  })

  it('follows the switch only once it is adopted behind the veil, never the setting as it moves', () => {
    params.set(skyPaintedDeck.def.id, 1)
    shared(false)
    const key = paintedDeckKey()
    params.set(weatherShared.def.id, 1)
    expect(paintedDeckKey()).toBe(key)
    expect(paintedDeckShared()).toBe(false)
  })

  it('gives two pages the same churn at the same room second, and reads the same texel across the turn\'s wrap', () => {
    // The page's own time plays no part: the churn is the room's turn alone (deckChurn is what the shader's term is built from).
    for (const speed of [0.002, 0.01, 0.05]) {
      for (const t of [0, 17.25, 419.9, 5000.5, 86400]) expect(deckChurn(cloudTurnAt(speed, t))).toBe(deckChurn(cloudTurnAt(speed, t)))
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
