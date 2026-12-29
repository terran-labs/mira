import { describe, expect, it } from 'vitest'
import { PUBLIC_PLANET_NAME_MAX_SLOT, extraPlanetName, publicPlanetIdentity } from '../../shared/publicPlanetNames'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { BIOME_NAMES, RECIPE_IDS } from '../../shared/recipes'
import { worldName } from '../../src/world/worldName'

describe('public overflow planet identity', () => {
  it('gives every addressable overflow room a searchable, distinct name and code', () => {
    expect(PUBLIC_PLANET_NAME_MAX_SLOT).toBeGreaterThanOrEqual(1024)
    const names = new Set(BIOME_NAMES.map(name => name.toLowerCase()))
    for (const recipe of RECIPE_IDS) {
      names.add(worldName(canonicalNameSeed(recipe), canonicalSeed(recipe)).toLowerCase())
    }
    const anchors = names.size
    const codes = new Set<string>()
    const objectionable = /anal|anus|arse|ass|barf|cunt|damn|dick|dildo|dorsal|dyke|fag|fuck|nazi|piss|poop|porn|rape|scum|sex|shit|slut|turd|twat/i
    const badIdentities: string[] = []

    for (const recipe of RECIPE_IDS) {
      for (let slot = 2; slot <= PUBLIC_PLANET_NAME_MAX_SLOT; slot++) {
        const display = publicPlanetIdentity(recipe, slot)
        if (!display) {
          badIdentities.push(`${recipe}#${slot} has no name`)
          continue
        }
        const { name, code } = display
        const key = name.toLowerCase()
        if (names.has(key) || codes.has(code) || !/^[BDFGHKLMNPRSTVWZ][aeio][nrlm][bdfkstvz][aeou](?:[tksrnldmz]|th)$/.test(name)
          || !/^[A-Z]{2}[0-9A-Z]{1,3}$/.test(code) || objectionable.test(name)) {
          badIdentities.push(`${recipe}#${slot}: ${name} (${code})`)
        }
        names.add(key)
        codes.add(code)
      }
    }
    const capacity = RECIPE_IDS.length * (PUBLIC_PLANET_NAME_MAX_SLOT - 1)
    expect(badIdentities).toEqual([])
    expect(names.size - anchors).toBe(capacity)
    expect(codes.size).toBe(capacity)
  })

  it('keeps existing room labels stable regardless of lookup order', () => {
    expect(publicPlanetIdentity('ares', 4096)).toEqual({ name: 'Fordez', code: 'AR35S' })
    expect(publicPlanetIdentity('volcanic', 2)).toEqual({ name: 'Vertak', code: 'VO2' })
    expect(publicPlanetIdentity('ares', 261)).toEqual({ name: 'Vamsez', code: 'AR79' })
    expect(publicPlanetIdentity('ares', 4096)).toEqual({ name: 'Fordez', code: 'AR35S' })
  })

  it('leaves anchor names and invalid identities to the caller', () => {
    for (const recipe of RECIPE_IDS) expect(publicPlanetIdentity(recipe, 1)).toBeNull()
    for (const recipe of ['unknown', 'public-ares', 'ARES', '__proto__', 'constructor']) {
      expect(publicPlanetIdentity(recipe, 2)).toBeNull()
    }
    for (const slot of [-1, 0, 2.5, Infinity, NaN, PUBLIC_PLANET_NAME_MAX_SLOT + 1]) {
      expect(publicPlanetIdentity('ares', slot)).toBeNull()
    }
  })

  // Bug caught (#1447): on the second Desert the top of the screen said the first one's name, so two
  // friends comparing names would look for each other on the wrong planet.
  it('names an extra planet in play, and leaves every other world the name it has', () => {
    const seed = canonicalNameSeed('desert')
    expect(extraPlanetName('public-desert#2', 'desert', seed)).toBe(publicPlanetIdentity('desert', 2)!.name)
    const others = ['public-desert', 'public-desert#1', 'lobby', 'party', 'p-r9idvu1fbu3o0tej4xxuiw', '', null, undefined,
      'public-desert#1025~d3a7594c-474f-42ef-a68a-136e4c73317d']
    for (const room of others) expect(extraPlanetName(room, 'desert', seed), String(room)).toBeNull()
    // A world of another kind, or with a name of its own, is not that public planet.
    expect(extraPlanetName('public-desert#2', 'alpine', canonicalNameSeed('alpine'))).toBeNull()
    expect(extraPlanetName('public-desert#2', 'desert', seed + 1)).toBeNull()
  })
})
