import { expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { standsLevel, laneDrives } from '../../src/world/architecture/siteFootprint'
import { planetById, lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { riftLandings } from '../../src/world/terrain/riftLanding'
import { plantMarsButtes } from '../../src/world/terrain/marsButtes'
import { hasMarsOceans } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'

it('keeps the existing landing on every other recipe, including the Badlands', () => {
  for (const planet of [...lobbyOrbitPlanets(), planetById('badlands')!]) {
    expect(hasMarsOceans(settingsForRecipe(planet)), planet.id).toBe(false)
  }
})

it('finds a level, unobstructed way into the cut without moving the shared pad or the base', () => {
  const planet = planetById('ares')!
  const data = generateTerrain(5, settingsForRecipe(planet))
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const pad = { ...materializationPointOf(sampler) }, bases = structuredClone(data.spaceBases)
  const floor = (x: number, z: number) => sampler.heightAt(x, z)
  const sea = Number(planet.values['world.lavaAltitude'])
  const choices = riftLandings(data, sea)
  expect(choices.length).toBeGreaterThan(0)
  const buttes = plantMarsButtes(data, sampler)
  for (const p of choices) {
    expect(standsLevel(floor, p, floor(p.x, p.z))).toBe(true)
    expect(laneDrives(floor, p, Math.sin(p.heading), Math.cos(p.heading), 45)).toBe(true)
    for (const b of buttes) {
      const d = Math.hypot(wrapDelta(p.x, b.x, data.size), wrapDelta(p.z, b.z, data.size))
      expect(d).toBeGreaterThan(b.radius + 6)
    }
  }
  expect(materializationPointOf(sampler)).toEqual(pad)
  expect(data.spaceBases).toEqual(bases)
  expect(riftLandings({ ...data, shaped: true }, sea)).toEqual([])
})
