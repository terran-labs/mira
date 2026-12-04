import { expect, it } from 'vitest'
import { emptyInput } from '../../../src/core/Input'
import type { BotBrain, BotTerrain } from '../../../src/bots/BotBrain'
import { StructurePlay } from '../../../src/bots/play/StructurePlay'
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
