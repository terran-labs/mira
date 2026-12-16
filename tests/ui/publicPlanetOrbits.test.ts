import { expect, it } from 'vitest'
import { bodyOf, orbitLayout } from '../../src/ui/galaxy/Galaxy'
import { lobbyOrbitPlanets } from '../../src/world/planets'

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
