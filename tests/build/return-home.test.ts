import { PerspectiveCamera } from 'three/webgpu'
import { expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { rankedHome } from '../../src/world/creatures/returnHome'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { setWorldVehicles } from '../../src/world/people'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { sharedTerrain } from '../world/sharedTerrain'

it('keeps the same spare while a parked car and then a camera delay its return across the seam', () => {
  const data = sharedTerrain(558900, settingsForRecipe(PLANETS.find(p => p.id === 'desert')!), { sealed: true })
  const camera = new PerspectiveCamera(65, 1, .1, 200), sampler = new HeightSampler(data)
  const game = { camera, worldInView: true } as Game
  const room = { game, sampler, data, liquidHeightAt: () => -Infinity, asMade: { clear: () => true } }
  const first = 50, spare = data.size / 2 - 1, x = spare - data.size, y = sampler.heightAt(spare, 0)
  const home = rankedHome(room as WorldFaunaContext, [first, spare], at => [[at, 0, 3]])
  expect(home.here).toBe(first)
  const blocked = { ...room, clear: (u: number) => Math.abs(u - first) > 6 }
  home.check(blocked)
  expect(home.here).toBeUndefined()
  expect(home.reserved).toBe(spare)
  camera.position.set(x, y, 30)
  camera.lookAt(x, y, 60)
  camera.updateMatrixWorld()
  setWorldVehicles(() => [{ id: 2, x: x + 2, y, z: 0 }])
  try {
    expect(home.arrive()).toBe(false)
  } finally { setWorldVehicles(() => []) }
  camera.lookAt(x, y, 0)
  camera.updateMatrixWorld()
  expect(home.arrive()).toBe(false)
  camera.lookAt(x, y, 60)
  camera.updateMatrixWorld()
  expect(home.arrive()).toBe(true)
  expect(home.here).toBe(spare)
  home.check(room)
  expect(home.reserved).toBe(first)
  expect(home.here).toBeUndefined()
})
