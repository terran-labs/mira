import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BIOME_NAMES } from '../../shared/recipes'
import { LOBBY_ORBIT_HIDDEN, PLANETS, lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { applyStartWorld } from '../../src/core/startWorld'
import { currentPlanet } from '../../src/world/planets'
import { joinRoom, namesItsOwnWorld } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM, roomFromQuery } from '../../src/core/roomAddress'
import { worldSeed } from '../../shared/params'
import { bodyOf, orbitLayout } from '../../src/ui/galaxy/Galaxy'

describe('#698 Mars graduation from Solar Laboratory to primary orbiting planet (supersedes #485)', () => {
  it('graduates Mars into the primary 9-world orbiting lobby while keeping legacy Obsidian hidden for #690 links', () => {
    const orbit = lobbyOrbitPlanets()
    expect(LOBBY_ORBIT_HIDDEN.has('ares')).toBe(false)
    expect(LOBBY_ORBIT_HIDDEN.has('obsidian')).toBe(true)
    expect(orbit.some(p => p.id === 'ares')).toBe(true)
    expect(orbit.some(p => p.id === 'obsidian')).toBe(false)
    expect(orbit).toHaveLength(PLANETS.length - 1)
    expect(orbit.map(p => p.id)).toEqual(['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'badlands', 'moon', 'swamp', 'ares'])

    // Orbit layout places 8 orbiting planet lanes in physical heat order (with Mars between Alpine and Ice) + Alpine's Moon.
    const bodies = orbit.map(p => bodyOf({ id: p.id, recipe: p.id, label: p.label, land: p.swatch[0], sea: p.swatch[1], glow: false, seed: 1 }))
    const places = orbitLayout(bodies, 0)
    const lanes = orbit
      .map((p, i) => ({ id: p.id, place: places[i] }))
      .filter(entry => entry.place.parent === undefined)
      .sort((a, b) => a.place.orbit - b.place.orbit)
      .map(entry => entry.id)
    expect(lanes).toEqual(['volcanic', 'desert', 'badlands', 'swamp', 'archipelago', 'alpine', 'ares', 'ice'])
    expect(places[orbit.findIndex(p => p.id === 'moon')].parent).toBe(orbit.findIndex(p => p.id === 'alpine'))

    const mars = orbit.find(p => p.id === 'ares')!
    expect(mars.label).toBe('Mars')
    expect(mars.body?.moonlets).toBe(2)
    expect(mars.values['world.gravity']).toBe(3.72)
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
