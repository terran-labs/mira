import { beforeAll, expect, it, vi } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createGroundPilot } from '../../src/bots/pilot/ground'
import { WildlifeWatchDirector } from '../../src/bots/play/WildlifeWatch'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

// A parked player lies across the path to a capybara. A second bot waits alongside.
function watch(startZ: number, perched: boolean, onBot = false, blockedExit = false) {
  const { game, world, terrain, free } = testWorld(() => 0, 100, 4)
  const ground = terrain as BotTerrain
  const player = new MiraBuggy(game, terrain, new Vector3(onBot ? 6 : 0, 1, 0), Math.PI / 2)
  const watcher = new MiraBuggy(game, terrain, new Vector3(0, perched ? 2.5 : 1, startZ), 0)
  const beside = blockedExit ? new Vector3(0, 1, 11) : new Vector3(onBot ? 0 : 6, 1, 0)
  const neighbour = new MiraBuggy(game, terrain, beside, onBot ? Math.PI / 2 : 0)
  const parked = onBot ? neighbour : player
  const cars = [player, watcher, neighbour]
  player.isLocal = true
  const bots = [watcher, neighbour].map((vehicle, i) => {
    vehicle.botDriven = true
    vehicle.isLocal = false
    const brain = new BotBrain(game, ground, vehicle, player, i)
    brain.mind = new Mind(vehicle, ground, createGroundPilot(vehicle, ground), { seed: 'roof' + i, others: () => cars })
    brain.setTargets([player])
    brain.setPeers([watcher, neighbour])
    return { id: 100 + i, vehicle, brain }
  })
  bots[1].brain.directive = { kind: 'stay', until: 20 }
  const animalZ = -7 * Math.sign(startZ)
  const remove = registerWildlifeSource(visit => visit(0, 0, animalZ, 0.7, 5.4, 'capybara', 'capybara', true, 0))
  const director = new WildlifeWatchDirector({
    now: () => 10 + bots[0].brain.clock, explore: () => true, terrain: ground,
    bots: () => bots, rescuing: () => false, say: () => true,
  }, 'mire')
  function step() {
    for (const car of cars) car.fixedUpdate(FIXED_DT)
    world.step()
    for (const car of cars) car.postPhysics(FIXED_DT)
  }
  try {
    for (let i = 0; i < 60; i++) step()
    const from = parked.body.translation()
    const initial = watcher.body.translation()
    const jumps = cars.map(car => vi.spyOn(car, 'teleport'))
    director.update()
    expect(director.watchingBotId).toBe(100)
    let closest = Infinity, powered = false, minAnimal = Infinity
    let droveBack = false
    for (let i = 0; i < 5 / FIXED_DT; i++) {
      for (const { brain } of bots) brain.fixedUpdate(FIXED_DT)
      if (watcher.input.y * startZ < 0 && !watcher.input.brakes) powered = true
      if (blockedExit && watcher.body.translation().z > 4.5 && watcher.input.y > 0 && !watcher.input.brakes) droveBack = true
      step()
      const p = parked.body.translation(), w = watcher.body.translation()
      closest = Math.min(closest, Math.hypot(w.x - p.x, w.z - p.z))
      minAnimal = Math.min(minAnimal, Math.hypot(w.x, w.z - animalZ))
    }
    const p = parked.body.translation(), w = watcher.body.translation()
    for (const jump of jumps) expect(jump).not.toHaveBeenCalled()
    for (const car of cars) expect(car.teleportSeq).toBe(0)
    expect(minAnimal).toBeGreaterThan(5.4)
    expect(droveBack).toBe(false)
    return { closest, powered, rise: initial.y - from.y, gap: Math.hypot(w.x - p.x, w.z - p.z),
      shoved: Math.hypot(p.x - from.x, p.z - from.z), height: w.y - p.y }
  } finally {
    director.dispose()
    remove()
    free()
  }
}

it('leaves a parked player room to pull out on the way to watch wildlife', () => {
  const result = watch(10, false)
  expect(result.closest, JSON.stringify(result)).toBeGreaterThan(4.5)
  expect(result.shoved).toBeLessThan(0.1)
})

it.each([[-1.2, false], [1.2, false], [1.2, true]] as const)('drives off a parked roof from z=%s (on a bot: %s)', (z, onBot) => {
  const result = watch(z, true, onBot)
  expect(result.rise, JSON.stringify(result)).toBeGreaterThan(0.45)
  expect(result.powered, JSON.stringify(result)).toBe(true)
  expect(result.gap).toBeGreaterThan(4.5)
  expect(Math.abs(result.height)).toBeLessThan(0.2)
})

it('stops between the two cars when the other bot blocks the end of the exit', () => {
  const result = watch(1.2, true, false, true)
  expect(result.gap).toBeGreaterThan(4.5)
  expect(result.gap).toBeLessThan(7)
})
