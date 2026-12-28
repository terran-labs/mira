/**
 * light.landShadowSkyDay (#1080): how much of the sky's light a hill's shadow takes with the sun high.
 *
 * The bugs this catches: a default that moves any picture, a sunset or a night that changes with the setting, a jump
 * in the shade as the sun climbs, and two players in one place seeing one hill's shade differently.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { landShadow, landShadowAmount, landShadowSky, landShadowSkyDay, landShadowStrength, landSkyShare, createTerrainShade } from '../../src/world/weather/terrainShade'
import { shaftLook } from '../../src/world/weather/shaftLooks'

const SAME = landShadowSkyDay.def.max as number, rad = Math.PI / 180, SETTINGS = [0, 0.1, 0.24, 0.4]
afterEach(() => { vi.restoreAllMocks(); applyChannelDefaults('production'); applyPlanet('volcanic', 1) })

/** The number the shader is sent for a light at each height, in degrees. */
function sent(heights: number[], day: number): number[] {
  params.set(landShadow.def.id, 1); params.set(landShadowSkyDay.def.id, day)
  vi.spyOn(performance, 'now').mockReturnValue(1000)
  const shade = createTerrainShade({ size: 512, heightAt: () => 0, onRegenerate: () => () => {} } as never)
  try { return heights.map(h => { shade.cast({ x: Math.cos(h * rad), y: Math.sin(h * rad), z: 0 }); return shade.state.sky }) } finally { shade.dispose() }
}
const heights = Array.from({ length: 401 }, (_, i) => -10 + i * 0.25)

it('sends exactly the old number at its most, whatever the other two shadow settings are', () => {
  for (const low of [0, 0.2, 0.48, 0.85]) for (const strength of [0, 0.4, 0.86, 1]) {
    params.set(landShadowSky.def.id, low); params.set(landShadowStrength.def.id, strength)
    const old = heights.map(h => landShadowAmount(1, strength, Math.sin(h * rad) / Math.hypot(Math.cos(h * rad), Math.sin(h * rad), 0), shaftLook().land) * Math.min(1, Math.max(0, low) / Math.max(0.05, strength)))
    expect(sent(heights, SAME)).toEqual(old)
  }
})

it('leaves a sun under 22 degrees alone, then eases to the day without a jump', () => {
  const old = sent(heights, SAME)
  for (const day of SETTINGS) {
    const now = sent(heights, day)
    heights.forEach((h, i) => {
      if (h <= 22) expect(now[i], `${h} degrees at ${day}`).toBe(old[i])
      if (h >= 32) expect(now[i], `${h} degrees at ${day}`).toBeCloseTo(day * shaftLook().land, 9)
      // A quarter of a degree is a minute of an hour long day. The whole change takes ten degrees.
      if (h > 22) expect(Math.abs(now[i] - now[i - 1]), `${h} degrees at ${day}`).toBeLessThan((SAME - day) / 20)
    })
  }
  for (const broken of [NaN, Infinity, -Infinity]) expect(Number.isFinite(landSkyShare(0.48, 0, broken))).toBe(true)
})

it('never moves dusk or night, under starlight or a high moon', () => {
  // One brightness for everybody in a room: a player's own setting would light the same hill two ways.
  expect(landShadowSkyDay.def.scope).toBe('world')
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 27))
  for (const starlight of [0, 1]) {
    applyPlanet('volcanic', 894493, { timeOfDay: 12 })
    for (const [id, v] of [['sun.dayLength', 0], ['sun.spatialScale', 0], ['weather.storminess', 0], ['sky.starlightNight', starlight], [landShadow.def.id, 1]] as const) {
      expect(params.get(id), id).toBeDefined(); params.set(id, v)
    }
    const env = createEnvironment(
      { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false } as unknown as Game,
      { size: 512, heightAt: () => 0, onRegenerate: () => () => {} } as unknown as Terrain,
    )
    const day = (setting: number) => [17.4, 17.9, 18.5, 20, 22, 0, 3, 5, 12].map(hour => {
      params.set(landShadowSkyDay.def.id, setting); params.set('sun.timeOfDay', hour)
      for (let f = 0; f < 6; f++) env.update!(1, 0)
      return env.terrainShade.state.sky
    })
    try {
      const old = day(SAME), now = day(0)
      expect(now.slice(0, -1)).toEqual(old.slice(0, -1))
      expect(now.at(-1)).toBe(0)
      expect(old.at(-1)).toBeGreaterThan(0.1)
      // With starlight off the moon lights the land, from high up, and hills shade it.
      if (!starlight) expect(Math.max(...old.slice(3, 7))).toBeGreaterThan(0.1)
    } finally { env.dispose?.() }
  }
}, 30_000)
