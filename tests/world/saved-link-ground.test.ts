/**
 * A world link or save made before a change to the terrain still opens (#827).
 *
 * The owner, 24 December 2026 (#819): "saving a world should take you to that world with the improved
 * terrain. If you want to play things exactly as they were, that's what the previous version system is
 * for." So an old link opens on today's ground. Bugs this catches: an old link that no longer opens,
 * opens another world or another recipe, comes up with holes in its ground, or changes when shared on.
 */
import { afterAll, beforeEach, expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { ALPINE_RIVER_BANKS_VERSION } from '../../shared/worldLinkVersion'
import { applyPlanet, applyWorldLink, currentPlanet, encodeWorld } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** Links as players shared them on v26.12.2307. */
const SHARED = [
  'alpine.894493~terrain.alpineRevision=2',
  'alpine.42~terrain.alpineRevision=2',
  'alpine.8526~terrain.alpineRevision=2',
  'archipelago.8526',
  'ice.1',
]

const defaults = params.snapshot('world')
beforeEach(() => params.applySnapshot(defaults, 'preset'))
afterAll(() => params.applySnapshot(defaults, 'preset'))

it.each(SHARED)('%s still opens its own world, on whole ground', link => {
  const [planet, seed] = link.split('~')[0].split('.')
  expect(applyWorldLink(link)).not.toBeNull()
  expect(currentPlanet().id).toBe(planet)
  expect(worldSeed.value).toBe(Number(seed))
  const data = generateTerrain(Number(seed), currentTerrainSettings())
  sealSeam(data)
  expect(data.heights.every(Number.isFinite)).toBe(true)
  expect(data.layout.spawns.length).toBeGreaterThan(0)
  expect(encodeWorld()).toBe(link)
})

it('gives the river banks setting to a fresh Alpine world and its link, and never to an older link (#816)', () => {
  applyPlanet('alpine', 894493, { fresh: true, nameSeed: 0, source: 'preset' })
  expect(currentTerrainSettings().alpineRiverBanks).toBe(1)
  const fresh = encodeWorld()
  expect(fresh).toContain(`v=${ALPINE_RIVER_BANKS_VERSION}`)
  // Opened straight after the fresh world, the older link still turns the banks off, and stays unmarked when shared on.
  applyWorldLink(SHARED[0])
  expect(currentTerrainSettings().alpineRiverBanks).toBe(0)
  expect(encodeWorld()).toBe(SHARED[0])
  applyWorldLink(fresh)
  expect(currentTerrainSettings().alpineRiverBanks).toBe(1)
})

it('keeps the old Glacial ground after visiting and sharing a new cave village', () => {
  applyPlanet('ice', 526290, { fresh: true, nameSeed: 0, source: 'preset' })
  expect(currentTerrainSettings().yetiCavern).toBe(1)
  const fresh = encodeWorld()
  for (const old of ['ice.526290', 'ice.526290~v=1']) {
    applyWorldLink(old)
    const settings = currentTerrainSettings()
    expect(settings.yetiCavern).toBe(0)
    // A vehicle parked by the old fire and a vehicle inside the original
    // tunnel must still have the same ground under their wheels (#827).
    const terrain = generateTerrain(worldSeed.value, settings)
    const ground = new HeightSampler(terrain)
    expect(ground.heightAt(668.7820474281351, 701.6026154869882)).toBeCloseTo(18.16467163, 5)
    expect(ground.heightAt(-534, -198)).toBeCloseTo(8.57996702, 5)
    expect(ground.heightAt(-502, -200)).toBeCloseTo(11.67053986, 5)
    expect(terrain.caverns?.some(c => c.yetiSanctuary)).toBe(false)
    expect(encodeWorld()).toBe('ice.526290')
    applyWorldLink(fresh)
    expect(currentTerrainSettings().yetiCavern).toBe(1)
  }
})
