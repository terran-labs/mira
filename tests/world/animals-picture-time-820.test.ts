/** The time the animals have in each picture that is drawn: the game's own goes in physics steps, fifty a second (#820). */
import { afterEach, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { FIXED_DT } from '../../src/core/physics'
import { laserSpeed } from '../../src/gear/params'
import { absorbCreatureShieldShot, createCreatureShieldState } from '../../src/world/creatures/shield'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'

afterEach(() => { setDayClock(() => Date.now() / 1000); setWorldPeople(() => []); setWorldVehicles(() => []) })

/** The game's loop round the real terrain's afterCamera: `late` seconds into a step at first. `update` gets what the animals get. */
function playing(update: (seconds: number) => void, late = 0) {
  const game = { time: 100, camera: new THREE.PerspectiveCamera() }
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
    game, share: 0, animalsAt: -Infinity, followCamera: vi.fn(), volcanics: { afterCamera: vi.fn() }, caverns: { afterCamera: vi.fn() }, goatTrails: { update: vi.fn() }, fauna: { update },
  }) as ProceduralTerrain
  let left = late
  return {
    clock: game, again: () => terrain.afterCamera(),
    picture(dt: number) {
      for (left += dt; left >= FIXED_DT; left -= FIXED_DT) game.time += FIXED_DT
      terrain.afterCamera(left / FIXED_DT)
    },
    /** What a pause that ends and a long stall do to the rest of a step. */
    drop() { left = 0 },
  }
}

it.each([30, 60, 90, 120, 144])('goes on by the same in every picture at %i a second', rate => {
  const seen: number[] = [], play = playing(seconds => seen.push(seconds))
  for (let i = 0; i < 2 * rate; i++) play.picture(1 / rate)
  for (let i = 1; i < seen.length; i++) expect(seen[i] - seen[i - 1], `picture ${i}`).toBeCloseTo(1 / rate, 6)
})

it('never goes back, and stands still in a picture that is drawn again', () => {
  const seen: number[] = [], play = playing(seconds => seen.push(seconds))
  for (let i = 0; i < 200; i++) {
    play.picture(1 / 60)
    if (i % 7 === 3) { play.again(); expect(seen.at(-1), 'drawn again').toBe(seen.at(-2)) }
    if (i % 11 === 5) play.drop()
  }
  for (let i = 1; i < seen.length; i++) expect(seen[i], `picture ${i}`).toBeGreaterThanOrEqual(seen[i - 1])
  // A capture starts the game's clock again.
  play.clock.time = 3; play.picture(1 / 60)
  expect(seen.at(-1)).toBeLessThan(3.05)
})

it.each([30, 45, 60, 120, 144])('finds a bolt on its way through a cottontail at %i pictures a second', rate => {
  // Bolts go on with the physics, wherever in a step a picture falls: nearly 7 m at once at their fastest, and she is small.
  const speed = laserSpeed.def.max!, rabbit = { x: 0, y: .2, z: 0, radius: .25, naturalEscape: false }
  for (let k = 0; k < 24; k++) {
    const state = createCreatureShieldState(), from = -9 - .3 * k
    let last = NaN, found = false
    const play: ReturnType<typeof playing> = playing(seconds => {
      const x = from + speed * (play.clock.time - 100)
      if (seconds > last) found ||= absorbCreatureShieldShot(state, rabbit, x, .2, 0, speed, 0, 0, seconds - last, seconds)
      last = seconds
    }, .0007 * k)
    for (let i = 0; i < rate / 4; i++) play.picture(1 / rate)
    expect(found, `from ${from.toFixed(1)} m`).toBe(true)
  }
})

it('shows two players the same animals at the same time, one at 60 pictures a second and one at 120, and moves none in a pause', () => {
  const data = generateTerrain(373048, { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4 }), sampler = new HeightSampler(data)
  let now = 1_800_014_600
  setDayClock(() => now)
  // Somebody is always in the world. Far away, they are nobody to these animals, and neither player's camera is company.
  const nobody = { id: 1, x: 1e4, y: 0, z: 1e4, vx: 0, vy: 0, vz: 0, radius: 2 }
  setWorldPeople(() => [nobody]); setWorldVehicles(() => [nobody])
  const player = (late: number) => {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), game = { scene, camera, isPaused: false }
    const animals = createAlpineFauna(game as unknown as Game, (x, z) => sampler.heightAt(x, z), () => .04, true)
    return { scene, camera, game, animals, ...playing(seconds => animals.update(seconds), late) }
  }
  const ann = player(0), ben = player(.013), names = ['Mule deer doe', 'Mule deer buck', 'Cottontail', 'River otter']
  const places = ({ scene }: typeof ann) => names.map(name => scene.getObjectByName(name)!.position.toArray())
  try {
    ann.picture(1 / 60); ben.picture(1 / 60)
    const at = ann.scene.getObjectByName(names[0])!.getWorldPosition(new THREE.Vector3())
    for (const { camera } of [ann, ben]) camera.position.set(at.x + 15, at.y + 6, at.z)
    let went = 0, before = places(ann)
    for (let i = 0; i < 90 * 60; i++) {
      now += 1 / 120; ben.picture(1 / 120)
      now += 1 / 120; ben.picture(1 / 120); ann.picture(1 / 60)
      if (i % 30) continue
      const [a, b] = [places(ann), places(ben)]
      a.forEach((p, n) => { expect(Math.hypot(...p.map((v, k) => v - b[n][k])), `${names[n]} after ${(i / 60).toFixed(1)} s`).toBeLessThan(.002) })
      went += Math.max(...a.map((p, n) => Math.hypot(...p.map((v, k) => v - before[n][k])))); before = a
    }
    expect(went, 'metres the quickest of them went').toBeGreaterThan(5)
    const held = places(ann)
    ann.game.isPaused = true
    for (let i = 0; i < 60; i++) { now += 1 / 60; ann.again() }
    expect(places(ann)).toEqual(held)
  } finally { ann.animals.dispose(); ben.animals.dispose() }
}, 30_000)
