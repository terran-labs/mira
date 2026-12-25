import { afterEach, beforeEach, expect, it } from 'vitest'
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { FirstVisit } from '../../src/core/firstVisit'
import { canonicalNameSeed, canonicalSeed } from '../../src/core/publicWorlds'
import { applyStartWorld } from '../../src/core/startWorld'
import { applyPlanet, currentPlanet } from '../../src/world/planets'

// The first world is built before anyone enters (#866). If it is not the one Play enters, the
// player waits for a second world; if a room of their own gets the public one, it is not theirs.
const reset = () => { for (const p of params.all()) params.set(p.def.id, p.def.default) }
beforeEach(reset)
afterEach(reset)
const open = () => { applyStartWorld(new URLSearchParams(), null, () => 4242); return new FirstVisit(new URLSearchParams()) }
const world = () => ({ planet: currentPlanet().id, seed: worldSeed.value, name: worldNameSeed.value, bases: worldSpaceBases.value })
const publicVolcanic = { planet: 'volcanic', seed: canonicalSeed('volcanic'), name: canonicalNameSeed('volcanic'), bases: 2 }

it('opens with the public world Play enters, and entering it changes nothing', () => {
  const visit = open()
  expect(world()).toEqual(publicVolcanic)
  const changed: string[] = []
  const stop = params.onChange(id => { changed.push(id) })
  visit.enter('')
  stop()
  expect(changed).toEqual([])
})

it('a room of the player\'s own gets the world drawn for it, and clearing the room gives the public one back', () => {
  const visit = open()
  visit.nameRoom('ridge-friends')
  expect(world()).toEqual({ planet: 'volcanic', seed: 4242, name: 4242, bases: worldSpaceBases.def.default })
  visit.enter('ridge-friends')
  expect(worldSeed.value).toBe(4242)
  visit.nameRoom('')
  expect(world()).toEqual(publicVolcanic)
})

it('leaves a world the player picked alone', () => {
  const visit = open()
  applyPlanet('ice', 77, { source: 'preset' })
  visit.nameRoom('ridge-friends')
  visit.enter('ridge-friends')
  expect(world()).toMatchObject({ planet: 'ice', seed: 77 })
})

it('a seed typed in the lobby keeps no space bases of the public world in a room of the player\'s own', () => {
  const visit = open()
  params.set(worldSeed.def.id, 555)
  visit.nameRoom('ridge-friends')
  visit.enter('ridge-friends')
  expect(world()).toMatchObject({ planet: 'volcanic', seed: 555, bases: worldSpaceBases.def.default })
})
