import { expect, it } from 'vitest'
import type { BotTerrain } from '../../../src/bots/BotBrain'
import { markedRampPace } from '../../../src/bots/play/rampApproach'
import type { ArchitecturePlacement } from '../../../src/world/terrain/architectureLayout'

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
