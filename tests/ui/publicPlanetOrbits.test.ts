import { expect, it } from 'vitest'
import { bodyOf, orbitLayout } from '../../src/ui/galaxy/Galaxy'
import { lobbyOrbitPlanets } from '../../src/world/planets'
import { samplePublicOrbits } from '../../src/ui/galaxy/publicDirectory'
import { publicRoomId, type PublicRoomRow } from '../../shared/publicRooms'

it('adds a room to its biome orbit without moving the existing planets or moons', () => {
  const anchors = lobbyOrbitPlanets().map(recipe => ({
    id: recipe.id, recipe: recipe.id, label: recipe.label, land: 0, sea: 0, glow: false, seed: 1,
  }))
  for (const anchor of anchors) {
    const index = anchors.indexOf(anchor)
    const instance = bodyOf({ ...anchor, id: `public-${anchor.id}#8`, roomPhase: 72 })
    const bodies = anchors.map(bodyOf)
    for (const time of [0, 17, 128]) {
      const baseline = orbitLayout(bodies, time)
      const withRoom = orbitLayout([...bodies, instance], time)
      expect(withRoom.slice(0, -1)).toEqual(baseline)
      const exact = withRoom.at(-1)!
      expect(exact.orbit).toBe(baseline[index].orbit)
      expect(exact.parent).toBe(baseline[index].parent)
      expect(exact.position).not.toEqual(baseline[index].position)
    }
  }
})

function rooms(...groups: { recipeId: PublicRoomRow['recipeId']; count: number }[]) {
  const result = new Map<string, PublicRoomRow>()
  for (const { recipeId, count } of groups) {
    for (let slot = 1; slot <= count; slot++) {
      const room = publicRoomId(`public-${recipeId}`, slot)
      result.set(room, { room, recipeId, slot, players: 10, active: 10, held: 0, capacity: 12, joinable: true })
    }
  }
  return result
}

it('shows at most two extras when one biome has enough rooms for 10,000 players', () => {
  const directory = rooms({ recipeId: 'alpine', count: 834 })
  const sample = samplePublicOrbits(directory, [], 3)
  expect(sample.map(item => item.room.slot)).toEqual([2, 3])
  expect(new Set(sample.map(item => item.phase)).size).toBe(2)
  expect(directory.size).toBe(834)
})

it('gives each biome a globe before giving a second to any biome, and retains surviving phases', () => {
  const directory = rooms({ recipeId: 'alpine', count: 4 }, { recipeId: 'desert', count: 4 }, { recipeId: 'ares', count: 4 })
  const sample = samplePublicOrbits(directory, [], 3)
  expect(sample.map(item => item.room.recipeId)).toEqual(['alpine', 'desert', 'ares'])
  const previous = sample.map(item => ({ id: item.room.room, roomPhase: item.phase }))
  directory.delete(previous[1].id)
  const next = samplePublicOrbits(directory, previous, 3)
  expect(next.slice(0, 2)).toEqual([sample[0], sample[2]])
  expect(next[2].room.recipeId).toBe('desert')
})
