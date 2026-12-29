import { expect, it } from 'vitest'
import { MAX_WORLD_VEHICLES } from '../../shared/params'
import { EntryWorld } from '../../src/core/entryWorld'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { standsLevel, laneDrives } from '../../src/world/architecture/siteFootprint'
import { planetById, lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { riftLanding } from '../../src/world/terrain/riftLanding'
import { plantMarsButtes } from '../../src/world/terrain/marsButtes'
import { hasMarsOceans } from '../../src/world/terrain/settings'
import { flatDistXZ, HUMAN_CLEAR_RADIUS, materializationPointOf, resolveMaterializationSpot, type MaterializationOccupant } from '../../src/world/terrain/spawn'

it('keeps the existing landing on every other recipe, including the Badlands', () => {
  for (const planet of [...lobbyOrbitPlanets(), planetById('badlands')!]) {
    expect(hasMarsOceans(settingsForRecipe(planet)), planet.id).toBe(false)
  }
})

it('includes fresh public and named rooms and keeps the destinations of invites, saves and world codes', () => {
  const fresh = (link: string, room = '', saved = false, enteringSavedWorld = false) => new EntryWorld({
    query: new URLSearchParams(link), saved, freshAlpineSelection: false, previews: new PublicPreviews(),
    shell: { room, enteringSavedWorld },
  }).freshLanding()
  expect(fresh('')).toBe(true)
  expect(fresh('', 'crew')).toBe(true)
  expect(fresh('planet=ares&seed=5')).toBe(true)
  for (const invite of ['planet=ares', 'room=crew', 'world=ares.5', 'forge=1']) expect(fresh(invite)).toBe(false)
  expect(fresh('', '', true)).toBe(false)
  expect(fresh('', '', false, true)).toBe(false)
})

it('finds a level, unobstructed way into the cut without moving the shared pad or the base', () => {
  const planet = planetById('ares')!
  const data = generateTerrain(5, settingsForRecipe(planet))
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const pad = { ...materializationPointOf(sampler) }, bases = structuredClone(data.spaceBases)
  const floor = (x: number, z: number) => sampler.heightAt(x, z)
  const sea = Number(planet.values['world.lavaAltitude'])
  const start = riftLanding(data, sea)!
  expect(start).toBeDefined()
  expect(laneDrives(floor, start, Math.sin(start.heading), Math.cos(start.heading), 45)).toBe(true)
  const buttes = plantMarsButtes(data, sampler)
  const occupants: MaterializationOccupant[] = []
  const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => flatDistXZ(a.x, a.z, b.x, b.z, data.size)
  for (let slot = 0; slot < MAX_WORLD_VEHICLES; slot++) {
    const p = resolveMaterializationSpot({
      pad: start, places: start.beside, occupants, slot, wrapSize: data.size, allowStackAboveBots: false,
      probe: (x, z) => ({ surfaceY: floor(x, z), baseY: floor(x, z) + 1 }),
    })!
    expect(p).toBeDefined()
    expect(p.stacked).toBe(false)
    expect(standsLevel(floor, p, floor(start.x, start.z))).toBe(true)
    for (const b of buttes) expect(dist(p, b)).toBeGreaterThan(b.radius + 6)
    for (const other of occupants) expect(dist(p, other)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS - 0.01)
    occupants.push({ ...p, human: true })
  }
  expect(materializationPointOf(sampler)).toEqual(pad)
  expect(data.spaceBases).toEqual(bases)
  expect(riftLanding({ ...data, shaped: true }, sea)).toBeUndefined()
})
