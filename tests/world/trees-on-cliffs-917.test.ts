// #917: no tree stands on a cliff face. The bug it catches: a conifer growing out of a sheer
// granite wall in mid-air (Alpine seed 4242), because placement checked only the root's normal
// and a rock face has small flat patches a tree's root can land on.
import { describe, expect, it } from 'vitest'
import { applyWorldLink } from '../../src/world/planets'
import { onCliffFace, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

// Census worlds: the 4242 face that showed the fault, plus Alpine worlds with big granite faces.
const WORLDS = ['alpine.4242~terrain.alpineRevision=2', 'alpine.42~terrain.alpineRevision=2', 'alpine.2024~terrain.alpineRevision=2']

describe('trees on cliffs (#917)', () => {
  it('refuses a root above a drop and allows one at the foot of a wall', () => {
    // A wall 30 m high along x = 0: high ground for x < 0, low for x > 0.
    const wall = (x: number) => (x < 0 ? 30 : 0)
    expect(onCliffFace(wall, -2, 30, 0)).toBe(true)
    expect(onCliffFace(wall, 2, 0, 0)).toBe(false)
    expect(onCliffFace(wall, -20, 30, 0)).toBe(false)
    // An ordinary 30 degree slope is no cliff.
    expect(onCliffFace(x => -0.58 * x, 0, 0, 0)).toBe(false)
  })

  for (const link of WORLDS) {
    it(`${link}: every tree stands clear of a cliff drop`, () => {
      expect(applyWorldLink(link)).toBeTruthy()
      const data = generateTerrain(Number(/\.(\d+)/.exec(link)![1]), currentTerrainSettings())
      const s = new HeightSampler(data)
      const at = (x: number, z: number) => s.heightAt(x, z)
      expect(data.trees.length).toBeGreaterThan(0)
      const perched: string[] = []
      for (let k = 0; k < data.trees.length; k += TREE_STRIDE) {
        const x = data.trees[k], y = data.trees[k + 1], z = data.trees[k + 2]
        if (onCliffFace(at, x, y, z)) perched.push(`${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)}`)
      }
      expect(perched, 'trees on cliff faces').toEqual([])
      // The cull keeps each survivor's slot, so no other tree changes its look or stem (#917).
      const slots = data.treeOriginalSlots
      if (slots) {
        expect(slots.length).toBe(data.trees.length / TREE_STRIDE)
        for (let i = 1; i < slots.length; i++) expect(slots[i]).toBeGreaterThan(slots[i - 1])
      }
    }, 60_000)
  }
})
