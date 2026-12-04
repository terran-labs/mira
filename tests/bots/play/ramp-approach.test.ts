import { expect, it } from 'vitest'
import type { BotBrain, BotTerrain } from '../../../src/bots/BotBrain'
import { canStageMarkedRamp, markedRampPace } from '../../../src/bots/play/rampApproach'
import { StructurePlay } from '../../../src/bots/play/StructurePlay'
import { emptyInput } from '../../../src/core/Input'
import type { ArchitecturePlacement } from '../../../src/world/terrain/architectureLayout'
import type { Vehicle } from '../../../src/vehicles/Vehicle'

const ramp: ArchitecturePlacement = {
  kind: 'launch-ramp', x: 1000, y: 20, z: 0, radius: 20, dirX: 1, dirZ: 0,
  scale: 1, look: 2, seed: 2733451997,
}

function terrain(strips: readonly [from: number, to: number, lateral: number][]): BotTerrain {
  return {
    wrapSize: 2048,
    heightAt: () => ramp.y,
    roadPaths: () => strips.map(([from, to, lateral]) => ({
      kind: 'ramp',
      points: [from, to].map(along => ({
        x: ramp.x + along > 1024 ? ramp.x + along - 2048 : ramp.x + along,
        y: ramp.y,
        z: -lateral,
      })),
    })),
  } as unknown as BotTerrain
}

it('only changes the pace for a marked strip ahead of the lip', () => {
  expect(markedRampPace(terrain([[-12, -60, 0], [32, 44, 20]]), ramp)).toBeUndefined()
})

it('aims a shorter marked strip with a slower launch, including across the world seam', () => {
  const near = markedRampPace(terrain([[32, 40, 0]]), ramp)
  const far = markedRampPace(terrain([[50, 100, 0]]), ramp)
  expect(near).toBeGreaterThan(0)
  expect(far).toBeGreaterThan(near!)
})

it('lets a bot facing up a short approach launch without turning back onto the grading seam', () => {
  const road = terrain([[-12, -52, 0], [32, 40, 0]])
  road.data = { architectures: [ramp] }
  const bot = {
    directive: null,
    vehicle: {
      kind: 'buggy', wheelsGrounded: 4, zorb: { active: false },
      body: {
        isValid: () => true,
        translation: () => ({ x: ramp.x - 44, y: ramp.y, z: ramp.z }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
        rotation: () => ({ x: 0, y: -Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }),
      },
    },
  } as unknown as BotBrain
  const play = new StructurePlay()
  play.update(0, road, [bot], [], true, () => {})
  if (bot.directive?.kind !== 'control') throw new Error('Bot did not begin the marked ramp run')
  const input = emptyInput()
  expect(bot.directive.step(0.02, input)).toBe(true)
  expect(input.x).toBe(0)
  expect(input.y).toBeGreaterThan(0)
})

it('leaves an unsupported climb to normal driving while admitting a gentle approach', () => {
  const road = terrain([[-12, -52, 0], [32, 40, 0]])
  const vehicle = {
    wheelsGrounded: 1,
    body: { translation: () => ({ x: ramp.x - 57, y: ramp.y, z: ramp.z }) },
  } as unknown as Vehicle
  const stage = { x: ramp.x - 42, z: ramp.z }
  road.normalAt = (_x, _z, out) => out.set(-1.3, 1, 0).normalize()
  expect(canStageMarkedRamp(road, vehicle, stage)).toBe(false)
  expect(canStageMarkedRamp(road, vehicle, { x: ramp.x - 70, z: ramp.z })).toBe(true)
  road.normalAt = (_x, _z, out) => out.set(-0.2, 1, 0).normalize()
  expect(canStageMarkedRamp(road, vehicle, stage)).toBe(true)
})
