import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { basePlanets, featuredBase, nextBasePlanet, otherBaseWorlds } from '../../src/dev/theLab/spaceBasePlanets'
import { parseSpaceBasesState, SPACE_BASE_DESIGNS, spaceBaseSpawnPose, spaceBaseWorldPlaytestURL } from '../../src/dev/theLab/spaceBasesState'
import { shareStudyURL } from '../../src/dev/theLab/spaceBaseStudies/links'
import { spaceBaseBiome, spaceBaseSite } from '../../src/dev/theLab/spaceBasesTerrain'
import { standaloneForgeURL } from '../../src/dev/theLab/standaloneRoute'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { BUGGY_CHASSIS, BUGGY_WHEELS } from '../../src/vehicles/MiraBuggy'

describe('Space Bases planet visits', () => {
  it('cycles through the lobby once and keeps the other terrain links selectable', () => {
    let current = basePlanets[0]
    const visited: string[] = []
    for (const planet of lobbyOrbitPlanets()) {
      expect(current.label).toBe(planet.label)
      visited.push(current.biome)
      current = nextBasePlanet(current.biome)
    }
    expect(visited).toEqual(lobbyOrbitPlanets().map(p => p.id))
    expect(current).toEqual(basePlanets[0])
    expect([...visited, ...otherBaseWorlds.map(p => p.biome)].sort()).toEqual([...RECIPE_IDS].sort())
  })

  it('keeps the chosen design, planet and camera in a shareable view without a room', () => {
    const entry = new URL('https://example.test/forge?room=private&webgl=1')
    for (const biome of RECIPE_IDS) {
      for (const design of SPACE_BASE_DESIGNS) {
        const query = new URLSearchParams({ biome, archetype: design.id, seed: '123', lighting: 'dusk' })
        const url = standaloneForgeURL(shareStudyURL(query, 'landing', entry))
        expect(url.searchParams.get('pose')).toBe('landing')
        expect(url.searchParams.has('room')).toBe(false)
        expect(parseSpaceBasesState(url.searchParams)).toMatchObject({
          biome, archetype: design.id, seed: 123, lighting: 'dusk', mode: 'preview',
        })
      }
    }
  })

  it.each(basePlanets)('offers a private $label world with the same seed and the base settings enabled', planet => {
    const entry = new URL('https://example.test/forge?room=other')
    const state = parseSpaceBasesState(new URLSearchParams({ biome: planet.biome, seed: '123', vehicle: 'omega' }))
    const play = spaceBaseWorldPlaytestURL(state, entry)
    expect(play.origin).toBe(entry.origin)
    expect(play.searchParams.get('room')).toBeTruthy()
    expect(play.searchParams.get('room')).not.toBe('other')
    expect(play.searchParams.get('vehicle')).toBe('omega')
    const world = play.searchParams.get('world')!
    expect(world.startsWith(`${planet.biome}.123~`)).toBe(true)
    expect(world).toContain('world.spaceBases=1')
    expect(world).toContain('world.arrivalCourt=1')
  })

  it.each(basePlanets)('finds a district with dry ground beneath the Buggy on $label', ({ biome }) => {
    const { seed, archetype } = featuredBase(biome)
    const terrain = spaceBaseBiome(biome, seed)
    const site = spaceBaseSite(terrain.data, archetype, terrain.sea)
    expect(site, archetype).not.toBeNull()
    if (!site) return
    expect(site.plan.primitives.length).toBeGreaterThan(site.core.primitives.length)
    const pose = spaceBaseSpawnPose(site.core, archetype)
    const x = site.x + pose.x * Math.cos(site.yaw) + pose.z * Math.sin(site.yaw)
    const z = site.z - pose.x * Math.sin(site.yaw) + pose.z * Math.cos(site.yaw)
    const heading = site.yaw + pose.heading
    for (const { side, axle } of BUGGY_WHEELS) {
      const dx = side * BUGGY_CHASSIS.wheel.x, dz = -axle * BUGGY_CHASSIS.wheel.z
      const y = site.sampler.heightAt(
        x + dx * Math.cos(heading) + dz * Math.sin(heading),
        z - dx * Math.sin(heading) + dz * Math.cos(heading),
      )
      expect(y, `${archetype} wheel ${side}, ${axle}`).toBeGreaterThan(terrain.sea)
    }
  }, 30_000)
})
