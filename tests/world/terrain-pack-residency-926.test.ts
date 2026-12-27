/**
 * One biome ground pack in graphics memory at a time (#926).
 *
 * The bug this catches: a player who visits several worlds in one session keeps every world's
 * ground textures in graphics memory (about 10.7 MB each on desktop), or a slow download for a
 * world they already left lands on the next world's ground. Or the lobby fetches a megabyte for the
 * world built behind it, before the player has chosen one.
 */
import { describe, expect, it } from 'vitest'
import { createPackResidency } from '../../src/world/terrain/pbrPackResidency'
import { TERRAIN_PBR_PACKS, terrainPbrPackFor } from '../../src/world/terrain/pbrTerrainPackRegistry'
import { PLANETS } from '../../src/world/planetRecipes'
import { KIND_ALPINE } from '../../src/world/terrain/settings'

type Id = keyof typeof TERRAIN_PBR_PACKS
interface Tex { name: string }

function rig() {
  const discarded: string[] = []
  const released: Id[] = []
  const residency = createPackResidency<Id, Tex>({
    discard: tex => { discarded.push(tex.name) },
    released: id => { released.push(id) },
  })
  return { residency, discarded, released }
}

describe('ground pack residency (#926)', () => {
  it('entering another world disposes the previous pack exactly once', () => {
    const { residency, discarded, released } = rig()
    residency.enter('alpine')
    expect(residency.settle(residency.begin('alpine')!, { name: 'alpine-1k' })).toBe(true)
    expect(residency.held()).toEqual(['alpine'])

    residency.enter('tropic')
    expect(discarded).toEqual(['alpine-1k'])
    expect(released).toEqual(['alpine'])
    expect(residency.held()).toEqual([])

    expect(residency.settle(residency.begin('tropic')!, { name: 'tropic-1k' })).toBe(true)
    expect(residency.held()).toEqual(['tropic'])
    expect(discarded).toEqual(['alpine-1k'])
  })

  it('a download that arrives after the player left is discarded, not installed', () => {
    const { residency, discarded, released } = rig()
    residency.enter('alpine')
    const late = residency.begin('alpine')!
    residency.enter('tropic')
    expect(released).toEqual(['alpine'])
    expect(residency.settle(late, { name: 'alpine-late' })).toBe(false)
    expect(discarded).toEqual(['alpine-late'])
    expect(residency.held()).toEqual([])
  })

  it('a stale download is discarded even after returning to the same world', () => {
    const { residency, discarded } = rig()
    residency.enter('alpine')
    const first = residency.begin('alpine')!
    residency.enter('tropic')
    residency.enter('alpine')
    const second = residency.begin('alpine')!
    expect(residency.settle(first, { name: 'alpine-first' })).toBe(false)
    expect(residency.settle(second, { name: 'alpine-second' })).toBe(true)
    expect(discarded).toEqual(['alpine-first'])
    expect(residency.held()).toEqual(['alpine'])
  })

  it('refuses a load for a pack that is not the entered world\'s', () => {
    const { residency } = rig()
    residency.enter('tropic')
    expect(residency.admits('alpine')).toBe(false)
    expect(residency.begin('alpine')).toBeNull()
    residency.enter(null)
    expect(residency.begin('tropic')).toBeNull()
  })

  it('a world without a pack releases everything', () => {
    const { residency, discarded } = rig()
    residency.enter('tropic')
    residency.settle(residency.begin('tropic')!, { name: 'tropic-512' })
    residency.enter(null)
    expect(discarded).toEqual(['tropic-512'])
    expect(residency.held()).toEqual([])
    expect(residency.resident()).toBeNull()
  })

  it('re-entering the same world keeps its pack, and a new tier replaces the old one', () => {
    const { residency, discarded, released } = rig()
    residency.enter('alpine')
    residency.settle(residency.begin('alpine')!, { name: 'alpine-512' })
    residency.enter('alpine')
    expect(discarded).toEqual([])
    expect(released).toEqual([])
    residency.settle(residency.begin('alpine')!, { name: 'alpine-1k' })
    expect(discarded).toEqual(['alpine-512'])
    expect(residency.held()).toEqual(['alpine'])
  })

  it('loads nothing for the world built behind the lobby until a player enters it', () => {
    const { residency } = rig()
    residency.hold()
    residency.enter('volcanic')
    expect(residency.admits('volcanic')).toBe(false)
    expect(residency.begin('volcanic')).toBeNull()

    expect(residency.open()).toBe('volcanic')
    expect(residency.admits('volcanic')).toBe(true)
    expect(residency.begin('volcanic')).not.toBeNull()
  })

  it('a pack too late for the entry never lands in play, and the next entry may ask again', () => {
    const { residency, discarded } = rig()
    residency.enter('volcanic')
    const slow = residency.begin('volcanic')!
    residency.hold()
    expect(residency.settle(slow, { name: 'volcanic-late' })).toBe(false)
    expect(discarded).toEqual(['volcanic-late'])

    expect(residency.open()).toBe('volcanic')
    expect(residency.settle(residency.begin('volcanic')!, { name: 'volcanic-1k' })).toBe(true)
  })

  it('a player who picks another world never waits for, or fetches, the one behind the lobby', () => {
    const { residency } = rig()
    residency.hold()
    residency.enter('volcanic')
    residency.enter('tropic')
    expect(residency.open()).toBe('tropic')
    expect(residency.admits('volcanic')).toBe(false)
  })

  it('before any world entry the first pack asked for becomes the resident', () => {
    const { residency, discarded } = rig()
    residency.settle(residency.begin('alpine')!, { name: 'alpine-1k' })
    residency.settle(residency.begin('tropic')!, { name: 'tropic-1k' })
    expect(discarded).toEqual(['alpine-1k'])
    expect(residency.held()).toEqual(['tropic'])
  })
})

describe('ground pack registry (#926)', () => {
  it('picks a world\'s pack from data', () => {
    // Alpine's pack follows the granite landform, whatever the look, as it did before #926.
    expect(terrainPbrPackFor({ look: 2, ascent: true, relief: 4 })).toBe('alpine')
    expect(terrainPbrPackFor({ look: 2, ascent: true, relief: 3 })).toBeNull()
    expect(terrainPbrPackFor({ look: 2, ascent: false, relief: 4 })).toBeNull()
    expect(terrainPbrPackFor({ look: 3, ascent: false, relief: 0 })).toBe('tropic')
    expect(terrainPbrPackFor({ look: 8, ascent: false, relief: 0 })).toBe('mire')
    expect(terrainPbrPackFor({ look: 9, ascent: false, relief: 0 })).toBe('mars')
    expect(terrainPbrPackFor({ look: 0, ascent: false, relief: 0 })).toBe('volcanic')
    expect(terrainPbrPackFor({ look: 1, ascent: false, relief: 0 })).toBe('desert')
    expect(terrainPbrPackFor({ look: 6, ascent: false, relief: 0 })).toBeNull()
  })

  it('no planet recipe can be claimed by two packs', () => {
    // The ground material is told `ascent` only on an Alpine-kind world (alpineLandscapeEnabled:
    // terrain.kind === KIND_ALPINE with the ascent on), so a matcher that asks for ascent can
    // only ever match a recipe of that kind. For each recipe, count the packs that could claim
    // it under any ascent and relief a player's settings allow.
    expect(PLANETS.length).toBeGreaterThanOrEqual(10)
    for (const planet of PLANETS) {
      const look = Number(planet.values['terrain.look'])
      const alpineKind = planet.values['terrain.kind'] === KIND_ALPINE
      const claims = new Set<string>()
      for (const ascent of alpineKind ? [false, true] : [false]) {
        for (let relief = 0; relief <= 4; relief++) {
          for (const id of Object.keys(TERRAIN_PBR_PACKS)) {
            const m = TERRAIN_PBR_PACKS[id as Id].world
            if ((m.look === undefined || m.look === look) && (m.ascent === undefined || m.ascent === ascent)
              && (m.relief === undefined || m.relief === relief)) claims.add(id)
          }
        }
      }
      expect([...claims].length, `${planet.id} is claimed by ${[...claims].join(' and ')}`).toBeLessThanOrEqual(1)
    }
    // Tropic's recipe is not Alpine-kind, so Alpine's granite matcher cannot reach it.
    const tropic = PLANETS.find(planet => Number(planet.values['terrain.look']) === 3)!
    expect(tropic.id).toBe('archipelago')
    expect(tropic.values['terrain.kind']).not.toBe(KIND_ALPINE)
  })

  it('every pack names four layers, and the first matching pack in registry order wins', () => {
    for (const id of Object.keys(TERRAIN_PBR_PACKS)) expect(TERRAIN_PBR_PACKS[id as Id].layers).toHaveLength(4)
    // A granite landform under the Tropic look is still Alpine's pack: one world, one pack.
    expect(terrainPbrPackFor({ look: 3, ascent: true, relief: 4 })).toBe('alpine')
  })
})
