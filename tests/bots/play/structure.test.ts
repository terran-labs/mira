import { expect, it } from 'vitest'
import { emptyInput } from '../../../src/core/Input'
import type { BotBrain, BotTerrain } from '../../../src/bots/BotBrain'
import { StructurePlay } from '../../../src/bots/play/StructurePlay'
import * as tuning from '../../../src/bots/params'
import type { Vehicle } from '../../../src/vehicles/Vehicle'

function buggy(x: number, isLocal = false): Vehicle {
  return { isLocal, kind: 'buggy', wheelsGrounded: 4, zorb: { active: false }, body: {
    isValid: () => true, translation: () => ({ x, y: 1, z: 0 }),
    linvel: () => ({ x: 0, y: 0, z: 0 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
  } } as unknown as Vehicle
}

it('yields to a newly arrived driver, never takes their controls and releases a stuck bot', () => {
  const play = new StructurePlay()
  const terrain = { data: { monument: { x: 0, z: 0, radius: 16 } } } as BotTerrain
  const bot = { vehicle: buggy(21), directive: null } as BotBrain
  const person = { vehicle: buggy(21, true), directive: null } as BotBrain
  play.update(0, terrain, [bot, person], [], true, () => {})
  const control = bot.directive
  if (control?.kind !== 'control') throw new Error('Bot did not begin its visit')
  play.update(1, terrain, [bot, person], [person.vehicle], true, () => {})
  const input = emptyInput()
  expect(control.step(1/60, input)).toBe(true)
  expect(input.brakes).toBe(true)
  expect(input.y).toBe(0)
  expect(person.directive).toBeNull()
  play.update(2, terrain, [bot], [], true, () => {})
  let active = true
  for (let i=0; i<6000 && active; i++) {
    active = control.step(1/60,input)
    expect(Number.isFinite(input.x) && Number.isFinite(input.y)).toBe(true)
  }
  expect(active).toBe(false)
})

it('brakes before an approaching driver reaches the ramp lane', () => {
  const play = new StructurePlay()
  const ramp = { kind: 'launch-ramp', x: 0, z: 0, dirX: 0, dirZ: -1, radius: 20, scale: 1 }
  const terrain = { size: 2048, data: { architectures: [ramp] }, heightAt: () => 1 } as unknown as BotTerrain
  const bot = { vehicle: buggy(0), directive: null } as BotBrain
  const position = { x: 0, y: 1, z: tuning.rampRunUp.value }
  bot.vehicle.body.translation = () => position
  play.update(0, terrain, [bot], [], true, () => {})
  const control = bot.directive
  if (control?.kind !== 'control') throw new Error('Bot did not begin the ramp run')
  control.step(0.02, emptyInput())

  position.z -= 20
  bot.vehicle.body.linvel = () => ({ x: 0, y: 0, z: -13 })
  const driver = buggy(0, true)
  driver.body.translation = () => ({ x: tuning.structureClearance.value + 6, y: 1, z: position.z - 20 })
  driver.body.linvel = () => ({ x: -12, y: 0, z: 0 })
  play.update(1, terrain, [bot], [driver], true, () => {})
  const input = emptyInput()
  control.step(0.02, input)
  expect(input.brakes).toBe(true)
  expect(input.y).toBe(0)
})

it('stops short of a crossing and stays stopped when the driver pauses and resumes', () => {
  const play = new StructurePlay()
  const ramp = { kind: 'launch-ramp', x: 0, z: 0, dirX: 0, dirZ: -1, radius: 20, scale: 1 }
  const terrain = { size: 2048, data: { architectures: [ramp] }, heightAt: () => 1 } as unknown as BotTerrain
  const bot = { vehicle: buggy(0), directive: null } as BotBrain
  const position = { x: 0, y: 1, z: tuning.rampRunUp.value }
  const botVelocity = { x: 0, y: 0, z: 0 }
  bot.vehicle.body.translation = () => position
  bot.vehicle.body.linvel = () => botVelocity
  play.update(0, terrain, [bot], [], true, () => {})
  const control = bot.directive
  if (control?.kind !== 'control') throw new Error('Bot did not begin the ramp run')
  const dt = .02
  control.step(dt, emptyInput())

  position.z -= 20
  const speed = 13
  botVelocity.z = -speed
  // Use the controller's nominal reaction time and brake rate to place a reachable yield.
  const stoppingDistance = .5 * speed + speed * speed / (2 * 6)
  const clearance = tuning.structureClearance.value
  const guestPosition = { x: clearance + 6, y: 1, z: position.z - stoppingDistance - clearance - speed * dt / 2 }
  const guestVelocity = { x: -2, y: 0, z: 0 }
  const guest = buggy(0, true)
  guest.body.translation = () => guestPosition
  guest.body.linvel = () => guestVelocity
  guest.body.rotation = () => ({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 })
  play.update(1, terrain, [bot], [guest], true, () => {})
  const next = () => {
    const input = emptyInput()
    expect(control.step(dt, input)).toBe(true)
    return input
  }
  const expectYield = () => {
    const { brakes, y } = next()
    expect(brakes).toBe(true)
    expect(y).toBe(0)
  }
  expectYield()

  position.z -= stoppingDistance
  botVelocity.z = 0
  expect(position.z - guestPosition.z).toBeGreaterThan(clearance)
  guestVelocity.x = 0
  for (let i = 0; i < 2 / dt; i++) expectYield()
  guestVelocity.x = -2
  guestPosition.x = 0
  expectYield()
  guestPosition.x = -2 * clearance
  expect(next().brakes).toBe(false)
})

it('keeps approaching the staging point when the crossing is beyond its braking path', () => {
  const play = new StructurePlay()
  const ramp = { kind: 'launch-ramp', x: 0, z: 0, dirX: 0, dirZ: -1, radius: 20, scale: 1 }
  const terrain = { size: 2048, data: { architectures: [ramp] }, heightAt: () => 1 } as unknown as BotTerrain
  const bot = { vehicle: buggy(0), directive: null } as BotBrain
  const stage = tuning.rampRunUp.value
  const clearance = tuning.structureClearance.value
  bot.vehicle.body.translation = () => ({ x: 0, y: 1, z: stage + clearance + 20 })
  bot.vehicle.body.linvel = () => ({ x: 0, y: 0, z: -3 })
  const guest = buggy(0, true)
  guest.body.translation = () => ({ x: clearance + 3, y: 1, z: stage + 5 })
  const guestVelocity = { x: -2, y: 0, z: 0 }
  guest.body.linvel = () => guestVelocity
  guest.body.rotation = () => ({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 })
  play.update(0, terrain, [bot], [guest], true, () => {})
  const control = bot.directive
  if (control?.kind !== 'control') throw new Error('Bot did not begin the ramp run')

  const moving = emptyInput()
  expect(control.step(.02, moving)).toBe(true)
  expect(moving.brakes).toBe(false)

  guestVelocity.x = 0
  const paused = emptyInput()
  expect(control.step(.02, paused)).toBe(true)
  expect(paused.brakes).toBe(false)
})

it('ignores a parked replica’s brief backward drift and yields to sustained slow reversing', () => {
  const play = new StructurePlay()
  const ramp = { kind: 'launch-ramp', x: 0, z: 0, dirX: 0, dirZ: -1, radius: 20, scale: 1 }
  const terrain = { size: 2048, data: { architectures: [ramp] }, heightAt: () => 1 } as unknown as BotTerrain
  const bot = { vehicle: buggy(0), directive: null } as BotBrain
  const stage = tuning.rampRunUp.value
  const clearance = tuning.structureClearance.value
  bot.vehicle.body.translation = () => ({ x: 0, y: 1, z: stage + 8 })
  bot.vehicle.body.linvel = () => ({ x: 0, y: 0, z: -6 })
  const guest = buggy(0)
  const guestPosition = { x: -clearance - 4, y: 1, z: stage - 12 }
  const guestVelocity = { x: .3, y: 0, z: 0 }
  guest.body.translation = () => guestPosition
  guest.body.linvel = () => guestVelocity
  guest.body.rotation = () => ({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 })
  play.update(0, terrain, [bot], [guest], true, () => {})
  const control = bot.directive
  if (control?.kind !== 'control') throw new Error('Bot did not begin the ramp run')
  const dt = .02
  const braking = () => {
    const input = emptyInput()
    expect(control.step(dt, input)).toBe(true)
    return input.brakes
  }

  expect(braking()).toBe(false)
  guestPosition.x += guestVelocity.x * dt
  guestVelocity.x = 0
  for (let i = 0; i < 2 / dt; i++) expect(braking()).toBe(false)

  guestVelocity.x = .3
  let yielded = false
  for (let i = 0; i < 3 / dt && !yielded; i++) {
    guestPosition.x += guestVelocity.x * dt
    yielded = braking()
  }
  expect(yielded).toBe(true)
  guestVelocity.x = 0
  expect(braking()).toBe(true)
})
