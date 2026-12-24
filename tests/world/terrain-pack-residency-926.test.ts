/**
 * One biome ground pack in graphics memory at a time (#926).
 *
 * The bug this catches: a player who visits several worlds in one session keeps every world's
 * ground textures in graphics memory (about 10.7 MB each on desktop), or a slow download for a
 * world they already left lands on the next world's ground.
 */
import { describe, expect, it } from 'vitest'
import { createPackResidency } from '../../src/world/terrain/pbrPackResidency'
import { TERRAIN_PBR_PACKS, terrainPbrPackFor } from '../../src/world/terrain/pbrTerrainPackRegistry'

type Id = 'alpine' | 'tropic'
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
    expect(terrainPbrPackFor({ look: 1, ascent: false, relief: 0 })).toBeNull()
  })

  it('every pack names four layers, and the first matching pack in registry order wins', () => {
    for (const id of Object.keys(TERRAIN_PBR_PACKS)) expect(TERRAIN_PBR_PACKS[id as Id].layers).toHaveLength(4)
    // A granite landform under the Tropic look is still Alpine's pack: one world, one pack.
    expect(terrainPbrPackFor({ look: 3, ascent: true, relief: 4 })).toBe('alpine')
  })
})
