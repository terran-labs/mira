import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { makesRoom, pieceMissed } from '../../src/world/terrain/madeGround'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('keeps room builds clear of Fire glass without moving the rest of the world', () => {
  const seed = 504515
  applyPlanet('volcanic', seed, { fresh: true, resetWorld: true, source: 'preset', nameSeed: 0 })
  const settings = currentTerrainSettings()
  const plain = generateTerrain(seed, settings)
  const cluster = plain.bladeClusters![0], slab = plain.fireShelves![0]
  const pieces = [
    { x: cluster.x, z: cluster.z, x2: cluster.x, z2: cluster.z, r: 2 },
    { x: slab.x - 35, z: slab.z, x2: slab.x + 35, z2: slab.z, r: 1 },
  ]
  for (const piece of pieces) expect(makesRoom(plain, piece)).toBe(true)
  const built = generateTerrain(seed, settings, { scatterKeepOut: pieces, made: true })
  expect(built.bladeClusters).not.toContainEqual(cluster)
  expect(built.fireShelves).not.toContainEqual(slab)
  expect(built.bladeClusters?.length).toBeGreaterThan(0)
  for (const remaining of built.bladeClusters!) expect(plain.bladeClusters).toContainEqual(remaining)
  expect(built.heights.every((h, i) => h === plain.heights[i])).toBe(true)
  expect(pieceMissed(built, pieces)).toBe(false)
  expect(pieceMissed(built, [])).toBe(true)
  const restored = generateTerrain(seed, settings)
  expect(restored.bladeClusters).toEqual(plain.bladeClusters)
  expect(restored.fireShelves).toEqual(plain.fireShelves)
})

