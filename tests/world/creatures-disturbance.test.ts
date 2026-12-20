import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { DISTURBANCE_LASER, disturbanceListeners, emitDisturbance, onDisturbance } from '../../src/world/disturbance'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'

afterEach(() => setDayClock(() => Date.now() / 1000))

function world() {
  const terrain = generateTerrain(373048, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = 1_800_000_000
  setDayClock(() => now)
  const animals = createAlpineFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
  let seconds = 0
  const run = (span: number) => { for (let t = 0; t < span; t += .1) { seconds += .1; now += .1; animals.update(seconds) } }
  return { scene, animals, run, hold: () => animals.update(seconds) }
}

// A shot beside the swimming beaver makes it sink out of sight, calmly, and it stays gone while
// the shots keep coming. Nothing on land takes any notice of a shot at all.
it('sends the swimming beaver under when a shot lands beside it, and brings it back when they stop', () => {
  const { scene, animals, run } = world()
  try {
    run(1)
    const beaver = scene.getObjectByName('Swimming beaver')!, body = scene.getObjectByName('Swimming pose')!
    expect(body.visible, 'swimming before any shot').toBe(true)
    emitDisturbance(beaver.position.x + 1, 0, beaver.position.z, 1.5, 7, DISTURBANCE_LASER)
    run(.5)
    expect(body.visible, 'no sudden vanishing: it takes seconds to go under').toBe(true)
    run(4)
    expect(body.visible, 'under after a calm dive').toBe(false)
    // Shots keep landing: it does not come up between them.
    for (let i = 0; i < 6; i++) { emitDisturbance(beaver.position.x, 0, beaver.position.z + 1, 1.5, 7, DISTURBANCE_LASER); run(5); expect(body.visible).toBe(false) }
    run(40)
    expect(body.visible, 'back once the shots have stopped').toBe(true)
  } finally { animals.dispose() }
})

it('changes nothing about a deer when a shot lands beside it', () => {
  const { scene, animals, run, hold } = world()
  try {
    run(2)
    const doe = scene.getObjectByName('Mule deer doe')!
    const snapshot = () => { doe.updateMatrixWorld(true); const all: number[] = []; doe.traverse(o => all.push(...o.matrixWorld.elements)); return all }
    const before = snapshot()
    emitDisturbance(doe.position.x + .5, doe.position.y, doe.position.z, 1.5, 7, DISTURBANCE_LASER)
    hold()
    expect(snapshot()).toEqual(before)
  } finally { animals.dispose() }
})

it('does nothing with nobody listening, and stops telling a listener that has left', () => {
  expect(disturbanceListeners()).toBe(0)
  expect(() => emitDisturbance(0, 0, 0, 1, 1, DISTURBANCE_LASER)).not.toThrow()
  let heard = 0
  const leave = onDisturbance(() => { heard++ })
  emitDisturbance(0, 0, 0, 1, 1, DISTURBANCE_LASER)
  leave()
  emitDisturbance(0, 0, 0, 1, 1, DISTURBANCE_LASER)
  expect(heard).toBe(1)
  expect(disturbanceListeners()).toBe(0)
})
