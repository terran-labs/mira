import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BIOME_NAMES, recipeIdForLook } from '../../shared/recipes'
import { lobbyOrbitPlanets, planetById } from '../../src/world/planetRecipes'
import { applyStartWorld } from '../../src/core/startWorld'
import { currentPlanet, currentWorldName } from '../../src/world/planets'
import { canonicalNameSeed, canonicalSeed, joinRoom, namesItsOwnWorld } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM, roomFromQuery } from '../../src/core/roomAddress'
import { worldGravity, worldNameSeed, worldSeed } from '../../shared/params'
import { worldName } from '../../src/world/worldName'

describe('#698 Mars graduation from Solar Laboratory to primary orbiting planet (supersedes #485)', () => {
  it('hides the independent Mars globe while keeping the original recipe', () => {
    expect(lobbyOrbitPlanets().some(p => p.id === 'ares')).toBe(false)
    const mars = planetById('ares')!
    expect(mars.label).toBe('Mars')
    expect(mars.body?.moonlets).toBe(2)
    const gravityKey = worldGravity.def.id
    expect(mars.values[gravityKey]).toBe(planetById('badlands')!.values[gravityKey] ?? worldGravity.def.default)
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

  it('keeps canonical ?planet=ares links routing cleanly into the public Mars world', () => {
    const url = new URL('https://beta.mira.cc/?planet=ares&autoplay=1')
    expect(applyStartWorld(url.searchParams, null).source).toBe('link')
    expect(currentPlanet().id).toBe('ares')
    expect(currentPlanet().label).toBe('Mars')
    expect(BIOME_NAMES[9]).toBe('Mars')
    expect(namesItsOwnWorld(url.searchParams, worldSeed.value)).toBe(false)
    expect(roomFromQuery(url.searchParams)).toBe(DEFAULT_ROOM)
    expect(joinRoom(roomFromQuery(url.searchParams), 'ares')).toEqual({ room: 'public-ares', recipe: 'ares' })
  })

  it('retires the hidden experimental Mars staging card from the Solar Laboratory showcase', () => {
    const showcase = readFileSync(resolve(process.cwd(), 'src/dev/theLab/showcaseView.ts'), 'utf8')
    expect(showcase).not.toContain('marsCard')
    expect(showcase).not.toContain('renderMarsFeaturedCard')
  })
})
