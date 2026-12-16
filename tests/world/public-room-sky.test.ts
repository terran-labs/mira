import { expect, it } from 'vitest'
import { params } from '../../shared/params'
import { skyNeighbourWorlds } from '../../shared/previewParams'
import { publicRoomId } from '../../shared/publicRooms'
import { Galaxy, type GalaxyWorld } from '../../src/ui/galaxy/Galaxy'
import { lobbyOrbitPlanets } from '../../src/world/planets'
import { surfaceSky } from '../../src/world/sky/ephemeris'

it('keeps public overflow rooms out of the surface sky and its target IDs', () => {
  const worlds: GalaxyWorld[] = lobbyOrbitPlanets().map(recipe => ({
    id: recipe.id, recipe: recipe.id, label: recipe.label,
    land: recipe.swatch[0], sea: recipe.swatch[1], glow: false, seed: 1,
  }))
  const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
    options: { worlds },
    lookOf: (world: GalaxyWorld) => ({ land: world.land }),
  })
  const skyFrom = (recipe: string) => {
    galaxy.setSurfaceWorld(recipe)
    return surfaceSky(recipe, 1000, 12, 10, 0, [0, 0, 0])
  }

  const previous = skyNeighbourWorlds.value
  params.set(skyNeighbourWorlds.def.id, 1)
  try {
    const canonicalAlpineSky = skyFrom('alpine')
    const canonicalMoonSky = skyFrom('moon')
    expect(canonicalAlpineSky).toContainEqual(expect.objectContaining({ id: 'moon', kind: 'moon' }))
    expect(canonicalAlpineSky).toContainEqual(expect.objectContaining({ kind: 'neighbour' }))
    expect(canonicalMoonSky.filter(body => body.id === 'alpine')).toEqual([
      expect.objectContaining({ kind: 'parent' }),
    ])

    const alpine = worlds.find(world => world.id === 'alpine')!
    worlds.push(
      { ...alpine, id: publicRoomId('public-alpine', 2), roomPhase: 72 },
      { ...alpine, id: publicRoomId('public-alpine', 3), roomPhase: -72 },
    )

    // The Moon still sees one Alpine disk. Every Alpine room uses the recipe
    // as its observer, and none sees Alpine's canonical disk or its room copies.
    expect(skyFrom('moon')).toEqual(canonicalMoonSky)
    const alpineRoomSky = skyFrom('alpine')
    expect(alpineRoomSky).toEqual(canonicalAlpineSky)
    expect(alpineRoomSky.map(body => body.id)).not.toContain('alpine')
  } finally {
    params.set(skyNeighbourWorlds.def.id, previous)
  }
})
