import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BIOME_NAMES, cleanRecipeId, recipeIdForLook, worldIdOf } from '../../shared/recipes'
import { RoomRegistry } from '../../server/registry'
import { foldPublicSearch } from '../../shared/publicSearch'
import { prepareResume, RESUME_KEY } from '../../src/core/resume'
import { rankSpotlightResults } from '../../src/ui/galaxy/LobbySpotlight'
import { lobbyOrbitPlanets, planetById } from '../../src/world/planetRecipes'
import { planetCardById } from '../../src/world/planetFacts'
import { applyStartWorld } from '../../src/core/startWorld'
import { currentPlanet, currentWorldName } from '../../src/world/planets'
import { canonicalNameSeed, canonicalSeed, dailyPublicPlanetFor, joinRoom, namesItsOwnWorld } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM, roomFromQuery } from '../../src/core/roomAddress'
import { worldGravity, worldNameSeed, worldSeed } from '../../shared/params'
import { worldName } from '../../src/world/worldName'
import { planetLabelText } from '../../src/ui/Shell'
import { glowColour } from '../../src/ui/galaxy/hoverGlow'

describe('#698 / #1097 Rift (formerly Mars) as primary orbiting planet in the lobby', () => {
  it('shows Rift on the third orbit with warm terracotta accent, invented name, and accurate orbit copy', () => {
    const orbit = lobbyOrbitPlanets()
    expect(orbit.some(p => p.id === 'ares')).toBe(true)
    const primaries = orbit.filter(p => !p.body?.parent).sort((a, b) => (b.body?.heat ?? 0.5) - (a.body?.heat ?? 0.5))
    expect(primaries.findIndex(p => p.id === 'ares')).toBe(2)

    const rift = planetById('ares')!
    expect(rift.label).toBe('Rift')
    expect(rift.body?.moonlets).toBe(2)
    const gravityKey = worldGravity.def.id
    expect(rift.values[gravityKey]).toBe(planetById('badlands')!.values[gravityKey] ?? worldGravity.def.default)

    // Deliberate warm terracotta/ochre accent instead of falling back to dark brown sea colour.
    expect(rift.accent).toBeDefined()
    expect(rift.accent).not.toBe(rift.swatch[1])
    const card = planetCardById('ares')!
    expect(card.name).toBe('Rift')
    expect(card.accent).toBe(rift.accent)
    expect(card.history).toMatch(/third world out/i)
    expect(card.history).not.toMatch(/fourth world out/i)

    // Lobby glow reads warm terracotta/ochre (red > green > blue, brightly lifted).
    const [gr, gg, gb] = glowColour(rift.swatch[0], rift.swatch[1], { glow: false })
    expect(gr).toBeGreaterThan(gg)
    expect(gg).toBeGreaterThan(gb)
    expect(gr).toBeGreaterThan(0.9)

    // Invented proper name with Rift as the kind-of-world subtitle, matching the other six planets.
    const properName = worldName(canonicalNameSeed('ares'), canonicalSeed('ares'))
    expect(properName).not.toBe('Rift')
    expect(properName).not.toBe('Mars')
    expect(planetLabelText({ id: 'ares', recipe: 'ares', label: rift.label, seed: canonicalSeed('ares'), nameSeed: canonicalNameSeed('ares') }))
      .toEqual({ name: properName, biome: 'rift' })
  })

  it('loads retired Badlands links and public rooms with their original identities', () => {
    const link = new URLSearchParams('world=badlands.42~world.nameSeed=77')
    expect(applyStartWorld(link, null).source).toBe('link')
    expect(currentPlanet().id).toBe('badlands')
    expect(recipeIdForLook(6)).toBe('badlands')
    expect(worldSeed.value).toBe(42)
    expect(worldNameSeed.value).toBe(77)
    expect(namesItsOwnWorld(link, worldSeed.value)).toBe(true)
    const roomLink = new URLSearchParams('room=public-badlands')
    expect(applyStartWorld(roomLink, null).source).toBe('link')
    expect(currentPlanet().id).toBe('badlands')
    expect(worldSeed.value).toBe(canonicalSeed('badlands'))
    expect(worldNameSeed.value).toBe(canonicalNameSeed('badlands'))
    expect(currentWorldName()).toBe(worldName(canonicalNameSeed('badlands'), canonicalSeed('badlands')))
    expect(joinRoom(roomFromQuery(roomLink), currentPlanet().id)).toEqual({ room: 'public-badlands', recipe: 'badlands' })
  })

  it('keeps ?planet=ares, ?planet=mars, and ?planet=rift links routing cleanly into the public Rift world', () => {
    for (const alias of ['ares', 'mars', 'Mars', 'rift', 'Rift']) {
      expect(cleanRecipeId(alias), alias).toBe('ares')
      expect(planetById(alias)?.id, alias).toBe('ares')
      const url = new URL(`https://beta.mira.cc/?planet=${alias}&autoplay=1`)
      expect(applyStartWorld(url.searchParams, null).source, alias).toBe('link')
      expect(currentPlanet().id, alias).toBe('ares')
      expect(currentPlanet().label, alias).toBe('Rift')
      expect(BIOME_NAMES[9], alias).toBe('Rift')
      expect(namesItsOwnWorld(url.searchParams, worldSeed.value), alias).toBe(false)
      expect(roomFromQuery(url.searchParams), alias).toBe(DEFAULT_ROOM)
      expect(joinRoom(roomFromQuery(url.searchParams), currentPlanet().id), alias).toEqual({ room: 'public-ares', recipe: 'ares' })
    }
  })

  it('keeps Mars search, saved Mars/Badlands worlds, and ?planet=mars reload compatibility intact', () => {
    const registry = new RoomRegistry()
    const dailyAres = dailyPublicPlanetFor('ares', 1000, 1)
    const properName = worldName(dailyAres.nameSeed, dailyAres.seed)
    for (const query of ['mars', 'rift', properName]) {
      const hits = registry.searchPublicWorlds(foldPublicSearch(query), 1000, 12)
      const riftHit = hits.find(hit => hit.room.room === 'public-ares')
      expect(riftHit, `search "${query}" finds public-ares`).toBeDefined()
      expect(riftHit!.room.recipeId).toBe('ares')
      expect(riftHit!.label).toBe(properName)
    }

    // Saved Mars and Badlands worlds stay searchable under both "Mars" and "Rift" and anchor to Rift.
    expect(worldIdOf('ares')).toBe('ares')
    expect(worldIdOf('badlands')).toBe('ares')
    const savedItems = [
      { label: 'Old Red World', detail: planetById('ares')!.label, keywords: 'mars' },
      { label: 'Old Butte Run', detail: planetById('badlands')!.label, keywords: 'mars' },
    ]
    expect(rankSpotlightResults(savedItems, 'mars')).toHaveLength(2)
    expect(rankSpotlightResults(savedItems, 'rift')).toHaveLength(2)

    // Reloading ?planet=mars resumes an active public-ares session instead of dropping it.
    const snapshot = JSON.stringify({
      version: 1, savedAt: Date.now(), room: 'public-ares', seed: canonicalSeed('ares'), wasHost: true,
      world: { 'terrain.look': 9 }, kind: 'buggy', colors: { body: '#c77a44', accent: '#e07b42' },
      p: [0, 20, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 14,
    })
    const storage = { getItem: (key: string) => key === RESUME_KEY ? snapshot : null }
    const resumed = prepareResume(new URLSearchParams('planet=mars'), storage)
    expect(resumed?.room).toBe('public-ares')
    expect(prepareResume(new URLSearchParams('planet=rift'), storage)?.room).toBe('public-ares')
    expect(prepareResume(new URLSearchParams('planet=ares'), storage)?.room).toBe('public-ares')
    expect(prepareResume(new URLSearchParams('planet=alpine'), storage)).toBeNull()
  })

  it('retires the hidden experimental Mars staging card from the Solar Laboratory showcase', () => {
    const showcase = readFileSync(resolve(process.cwd(), 'src/dev/theLab/showcaseView.ts'), 'utf8')
    expect(showcase).not.toContain('marsCard')
    expect(showcase).not.toContain('renderMarsFeaturedCard')
  })
})
