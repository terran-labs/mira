import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { DISTURBANCE_LASER, disturbanceListeners, emitDisturbance, onDisturbance } from '../../src/world/disturbance'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { deerWorld, valleyAnimals } from './deerWorld'

afterEach(() => setDayClock(() => Date.now() / 1000))

async function world() {
  const valley = await deerWorld(373048)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = 1_800_000_000
  setDayClock(() => now)
  const animals = valleyAnimals({ scene, camera } as Game, valley)
  let seconds = 0
  const run = (span: number) => { for (let t = 0; t < span; t += .1) { seconds += .1; now += .1; animals.update(seconds) } }
  /** Whoever shoots at an animal is near it, and only near ones are posed. */
  const beside = ({ position: at }: THREE.Object3D) => { camera.position.set(at.x + 12, at.y + 4, at.z); run(1) }
  return { scene, animals, run, beside, water: valley.water, hold: () => animals.update(seconds) }
}

// A shot beside the swimming beaver makes it sink out of sight, calmly, and it stays gone while
// the shots keep coming. Nothing on land takes any notice of a shot at all.
it('sends the swimming beaver under when a shot lands beside it, and brings it back when they stop', async () => {
  const { scene, animals, run, beside, water } = await world()
  try {
    run(1)
    const beaver = scene.getObjectByName('Swimming beaver')!, body = scene.getObjectByName('Swimming pose')!
    beside(beaver)
    expect(body.visible, 'swimming before any shot').toBe(true)
    emitDisturbance(beaver.position.x + 1, water, beaver.position.z, 1.5, 7, DISTURBANCE_LASER)
    run(.5)
    expect(body.visible, 'no sudden vanishing: it takes seconds to go under').toBe(true)
    run(4)
    expect(body.visible, 'under after a calm dive').toBe(false)
    // Shots keep landing: it does not come up between them.
    for (let i = 0; i < 6; i++) { emitDisturbance(beaver.position.x, water, beaver.position.z + 1, 1.5, 7, DISTURBANCE_LASER); run(5); expect(body.visible).toBe(false) }
    run(40)
    expect(body.visible, 'back once the shots have stopped').toBe(true)
  } finally { animals.dispose() }
})

it('changes nothing about a deer when a shot lands beside it', async () => {
  const { scene, animals, run, beside, hold } = await world()
  try {
    run(2)
    const doe = scene.getObjectByName('Mule deer doe')!
    beside(doe)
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
